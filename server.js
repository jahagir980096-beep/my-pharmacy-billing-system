import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
let APP_VERSION = '1.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
    APP_VERSION = pkg.version.trim();
  }
} catch {
  // fallback to default
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const ALLOWED_ENTITY_TYPES = new Set([
  'shopSettings',
  'users',
  'loginHistory',
  'medicines',
  'batches',
  'customers',
  'customerPayments',
  'suppliers',
  'supplierPayments',
  'invoices',
  'purchases',
  'stockAdjustments',
  'auditLogs',
]);

function getLocalIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push({ interface: name, address: iface.address });
      }
    }
  }
  return addresses;
}

function initDatabase(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS server_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_records (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      transaction_id TEXT,
      invoice_number TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      device_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_invoice_tx
      ON sync_records(entity_type, transaction_id)
      WHERE entity_type = 'invoices' AND transaction_id IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_invoice_num
      ON sync_records(entity_type, invoice_number)
      WHERE entity_type = 'invoices' AND invoice_number IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_sync_updated_at
      ON sync_records(updated_at);

    CREATE TABLE IF NOT EXISTS paired_devices (
      device_id TEXT PRIMARY KEY,
      device_name TEXT NOT NULL,
      role TEXT NOT NULL,
      ip_address TEXT,
      paired_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'connected'
    );

    CREATE TABLE IF NOT EXISTS sync_audit (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      direction TEXT NOT NULL,
      pushed_count INTEGER NOT NULL DEFAULT 0,
      pulled_count INTEGER NOT NULL DEFAULT 0,
      duplicate_skipped INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      message TEXT,
      created_at TEXT NOT NULL
    );
  `);
  // Safe migration for existing databases: add server_updated_at to eliminate clock-skew missed syncs
  try {
    db.exec('ALTER TABLE sync_records ADD COLUMN server_updated_at TEXT');
  } catch {
    // column already exists
  }
  db.exec(`
    UPDATE sync_records SET server_updated_at = updated_at WHERE server_updated_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_sync_server_updated_at ON sync_records(server_updated_at);
  `);
  return db;
}

function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createPharmacyServer(options = {}) {
  const dataDir = options.dataDir || process.env.PHARMACY_DATA_DIR || path.join(__dirname, 'data');
  const dbPath = options.dbPath || path.join(dataDir, 'pharmacy.sqlite');
  const distDir = options.distDir || path.join(__dirname, 'dist');
  const db = initDatabase(dbPath);

  function getOrCreateMeta(key, generator) {
    const row = db.prepare('SELECT value FROM server_meta WHERE key = ?').get(key);
    if (row) return row.value;
    const val = generator();
    db.prepare('INSERT INTO server_meta (key, value) VALUES (?, ?)').run(key, val);
    return val;
  }

  const serverDeviceId = getOrCreateMeta(
    'server_device_id',
    () => `SRV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
  );
  getOrCreateMeta('pairing_code', () => String(crypto.randomInt(100000, 999999)));

  const getActivePairingCode = () =>
    db.prepare("SELECT value FROM server_meta WHERE key = 'pairing_code'").get()?.value || '123456';

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      return res.end();
    }

    try {
      // 1. Health Check
      if (req.method === 'GET' && pathname === '/api/health') {
        const countRow = db.prepare('SELECT COUNT(*) as total FROM sync_records').get();
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          service: 'MY PHARMACY BILLING SYSTEM - Local Network Main Server',
          serverDeviceId,
          recordsStored: countRow.total,
          timestamp: new Date().toISOString(),
        });
      }

      // 1a. Setup Status (privacy-safe: only reports whether any user record already exists)
      if (req.method === 'GET' && pathname === '/api/auth/setup-status') {
        const userRow = db.prepare("SELECT COUNT(*) as total FROM sync_records WHERE entity_type = 'users'").get();
        return sendJson(res, 200, {
          ok: true,
          hasUsers: Number(userRow?.total || 0) > 0,
        });
      }

      // 1b. Latest Release Check (matches electron-builder.json GitHub publish repo)
      if (req.method === 'GET' && pathname === '/api/update/latest') {
        let latestVersion = APP_VERSION;
        let releaseUrl = '';
        let checkedOnline = false;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3500);
          try {
            const ghRes = await fetch(
              'https://api.github.com/repos/jahagir980096-beep/my-pharmacy-billing-system/releases/latest',
              {
                headers: {
                  Accept: 'application/vnd.github+json',
                  'User-Agent': 'my-pharmacy-billing-system',
                },
                signal: controller.signal,
              }
            );
            if (ghRes.ok) {
              const data = await ghRes.json();
              const tag = typeof data?.tag_name === 'string' ? data.tag_name.trim().replace(/^v/i, '') : '';
              if (/^\d+\.\d+\.\d+/.test(tag)) {
                latestVersion = tag;
                releaseUrl = typeof data?.html_url === 'string' ? data.html_url : '';
                checkedOnline = true;
              }
            }
          } finally {
            clearTimeout(timer);
          }
        } catch {
          // Offline or rate-limited — return local APP_VERSION gracefully
        }
        return sendJson(res, 200, {
          ok: true,
          currentVersion: APP_VERSION,
          latestVersion,
          releaseUrl,
          checkedOnline,
        });
      }

      // 2. Network Info & QR Pairing Payload
      if (req.method === 'GET' && pathname === '/api/network/info') {
        const port = Number(server.address()?.port || process.env.PORT || 8080);
        const ips = getLocalIPv4Addresses();
        const requestedIp = reqUrl.searchParams.get('ip') || '';
        const chosenIp = ips.some((i) => i.address === requestedIp) ? requestedIp : ips[0]?.address || '127.0.0.1';
        const hostHeader = req.headers.host || `localhost:${port}`;
        const serverUrl = ips.length > 0 ? `http://${chosenIp}:${port}` : `http://${hostHeader}`;
        const pairingCode = getActivePairingCode();
        const pairingUrl = `${serverUrl}/?syncUrl=${encodeURIComponent(serverUrl)}&pair=${encodeURIComponent(pairingCode)}`;
        const countRow = db.prepare('SELECT COUNT(*) as total FROM sync_records').get();

        const shopRow = db
          .prepare("SELECT payload FROM sync_records WHERE entity_type = 'shopSettings' AND entity_id = 'default'")
          .get();
        let shopName = 'MY PHARMACY BILLING SYSTEM';
        if (shopRow) {
          try {
            const parsed = JSON.parse(shopRow.payload);
            if (parsed.pharmacyName) shopName = parsed.pharmacyName;
          } catch {
            // ignore
          }
        }

        const pairedDevices = db.prepare('SELECT * FROM paired_devices ORDER BY last_seen_at DESC').all();
        return sendJson(res, 200, {
          ok: true,
          serverDeviceId,
          hostname: os.hostname(),
          port,
          ips,
          primaryIp: chosenIp,
          serverUrl,
          pairingCode,
          pairingUrl,
          recordsStored: countRow.total,
          shopName,
          qrPayload: JSON.stringify({
            type: 'MY_PHARMACY_LAN_SYNC',
            serverUrl,
            pairingCode,
            serverDeviceId,
            shopName,
          }),
          pairedDevices,
        });
      }

      // 3. Rotate Pairing Code
      if (req.method === 'POST' && pathname === '/api/network/rotate-code') {
        const newCode = String(crypto.randomInt(100000, 999999));
        db.prepare('INSERT OR REPLACE INTO server_meta (key, value) VALUES (?, ?)').run('pairing_code', newCode);
        return sendJson(res, 200, { ok: true, pairingCode: newCode });
      }

      // 4. Pair Device
      if (req.method === 'POST' && pathname === '/api/devices/pair') {
        const body = await readJsonBody(req);
        const { deviceId, deviceName, role = 'client', pairingCode } = body;
        if (!deviceId || !deviceName) {
          return sendJson(res, 400, { ok: false, error: 'deviceId and deviceName are required' });
        }
        if (String(pairingCode || '').trim() !== String(getActivePairingCode())) {
          return sendJson(res, 403, { ok: false, error: 'Invalid pairing code' });
        }
        const now = new Date().toISOString();
        const clientIp = req.socket?.remoteAddress || 'unknown';
        db.prepare(`
          INSERT INTO paired_devices (device_id, device_name, role, ip_address, paired_at, last_seen_at, status)
          VALUES (?, ?, ?, ?, ?, ?, 'connected')
          ON CONFLICT(device_id) DO UPDATE SET
            device_name = excluded.device_name,
            ip_address = excluded.ip_address,
            last_seen_at = excluded.last_seen_at,
            status = 'connected'
        `).run(deviceId, deviceName, role, clientIp, now, now);

        return sendJson(res, 200, { ok: true, serverDeviceId, pairedAt: now });
      }

      if (req.method === 'GET' && pathname === '/api/devices') {
        const devices = db.prepare('SELECT * FROM paired_devices ORDER BY last_seen_at DESC').all();
        return sendJson(res, 200, { ok: true, devices });
      }

      if (req.method === 'POST' && pathname === '/api/devices/unpair') {
        const body = await readJsonBody(req);
        const { deviceId } = body || {};
        if (!deviceId) return sendJson(res, 400, { ok: false, error: 'deviceId required' });
        db.prepare('DELETE FROM paired_devices WHERE device_id = ?').run(String(deviceId));
        return sendJson(res, 200, { ok: true });
      }

      // 5. Bi-directional Sync PUSH with Duplicate Invoice Prevention & Conflict Detection
      if (req.method === 'POST' && pathname === '/api/sync/push') {
        const body = await readJsonBody(req);
        const { deviceId, deviceName = 'Client Device', records = [] } = body;
        if (!deviceId || !Array.isArray(records)) {
          return sendJson(res, 400, { ok: false, error: 'deviceId and records[] required' });
        }

        const now = new Date().toISOString();
        const clientIp = req.socket?.remoteAddress || 'unknown';

        db.prepare(`
          INSERT INTO paired_devices (device_id, device_name, role, ip_address, paired_at, last_seen_at, status)
          VALUES (?, ?, 'client', ?, ?, ?, 'connected')
          ON CONFLICT(device_id) DO UPDATE SET
            device_name = excluded.device_name,
            ip_address = excluded.ip_address,
            last_seen_at = excluded.last_seen_at,
            status = 'connected'
        `).run(deviceId, deviceName, clientIp, now, now);

        let accepted = 0;
        let duplicateSkipped = 0;
        const conflicts = [];

        const findExisting = db.prepare(
          'SELECT version, updated_at, payload, device_id FROM sync_records WHERE entity_type = ? AND entity_id = ?'
        );
        const findInvoiceByTx = db.prepare(
          "SELECT entity_id, payload FROM sync_records WHERE entity_type = 'invoices' AND transaction_id = ?"
        );
        const findInvoiceByNum = db.prepare(
          "SELECT entity_id, payload FROM sync_records WHERE entity_type = 'invoices' AND invoice_number = ?"
        );
        const upsertStmt = db.prepare(`
          INSERT INTO sync_records (entity_type, entity_id, transaction_id, invoice_number, version, updated_at, server_updated_at, device_id, payload)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(entity_type, entity_id) DO UPDATE SET
            transaction_id = excluded.transaction_id,
            invoice_number = excluded.invoice_number,
            version = excluded.version,
            updated_at = excluded.updated_at,
            server_updated_at = excluded.server_updated_at,
            device_id = excluded.device_id,
            payload = excluded.payload
        `);

        db.exec('BEGIN IMMEDIATE');
        try {
          for (const rec of records) {
            const { entityType, entityId, payload } = rec || {};
            if (!ALLOWED_ENTITY_TYPES.has(entityType) || !entityId || !payload) continue;

            const payloadObj = typeof payload === 'string' ? JSON.parse(payload) : payload;
            const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
            const version = Number(payloadObj.version || 1);
            const updatedAt = payloadObj.updatedAt || payloadObj.createdAt || now;
            const transactionId = payloadObj.transactionId || null;
            const invoiceNumber = payloadObj.invoiceNumber || null;

            if (entityType === 'invoices') {
              if (transactionId) {
                const dupTx = findInvoiceByTx.get(transactionId);
                if (dupTx && dupTx.entity_id !== entityId) {
                  duplicateSkipped++;
                  continue;
                }
              }
              if (invoiceNumber) {
                const dupNum = findInvoiceByNum.get(invoiceNumber);
                if (dupNum && dupNum.entity_id !== entityId) {
                  duplicateSkipped++;
                  conflicts.push({
                    entityType,
                    entityId,
                    reason: `Duplicate invoice number ${invoiceNumber}`,
                    localData: payloadObj,
                    remoteData: JSON.parse(dupNum.payload),
                  });
                  continue;
                }
              }
            }

            const existing = findExisting.get(entityType, entityId);
            if (existing) {
              if (entityType === 'auditLogs') {
                duplicateSkipped++;
                continue;
              }
              if (existing.payload === payloadStr) {
                duplicateSkipped++;
                continue;
              }
              if (
                existing.version > version ||
                (existing.version === version && existing.updated_at > updatedAt && existing.device_id !== deviceId)
              ) {
                conflicts.push({
                  entityType,
                  entityId,
                  reason: `Version conflict (server v${existing.version} vs client v${version})`,
                  localData: payloadObj,
                  remoteData: JSON.parse(existing.payload),
                });
                continue;
              }
            }

            upsertStmt.run(entityType, entityId, transactionId, invoiceNumber, version, updatedAt, now, deviceId, payloadStr);
            accepted++;
          }

          db.prepare(`
            INSERT INTO sync_audit (id, device_id, direction, pushed_count, pulled_count, duplicate_skipped, conflict_count, status, message, created_at)
            VALUES (?, ?, 'push', ?, 0, ?, ?, ?, ?, ?)
          `).run(
            crypto.randomUUID(),
            deviceId,
            accepted,
            duplicateSkipped,
            conflicts.length,
            conflicts.length > 0 ? 'partial' : 'success',
            `Accepted ${accepted}, skipped ${duplicateSkipped}, conflicts ${conflicts.length}`,
            now
          );
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }

        return sendJson(res, 200, {
          ok: true,
          accepted,
          duplicateSkipped,
          conflicts,
          serverTimestamp: now,
        });
      }

      // 6. Sync PULL (uses server_updated_at >= since to eliminate clock-skew missed records)
      if (req.method === 'GET' && pathname === '/api/sync/pull') {
        const since = reqUrl.searchParams.get('since') || '';
        const deviceId = reqUrl.searchParams.get('deviceId') || 'unknown';
        const now = new Date().toISOString();

        if (deviceId && deviceId !== 'unknown') {
          db.prepare('UPDATE paired_devices SET last_seen_at = ?, status = ? WHERE device_id = ?').run(
            now,
            'connected',
            deviceId
          );
        }

        const rows = since
          ? db
              .prepare(
                'SELECT entity_type, entity_id, version, updated_at, payload FROM sync_records WHERE COALESCE(server_updated_at, updated_at) >= ? ORDER BY COALESCE(server_updated_at, updated_at) ASC'
              )
              .all(since)
          : db
              .prepare(
                'SELECT entity_type, entity_id, version, updated_at, payload FROM sync_records ORDER BY COALESCE(server_updated_at, updated_at) ASC'
              )
              .all();

        const records = rows.map((r) => ({
          entityType: r.entity_type,
          entityId: r.entity_id,
          version: r.version,
          updatedAt: r.updated_at,
          payload: JSON.parse(r.payload),
        }));

        const totalRow = db.prepare('SELECT COUNT(*) as total FROM sync_records').get();

        db.prepare(`
          INSERT INTO sync_audit (id, device_id, direction, pushed_count, pulled_count, duplicate_skipped, conflict_count, status, message, created_at)
          VALUES (?, ?, 'pull', 0, ?, 0, 0, 'success', ?, ?)
        `).run(crypto.randomUUID(), deviceId, records.length, `Pulled ${records.length} records`, now);

        return sendJson(res, 200, {
          ok: true,
          records,
          recordsStored: totalRow.total,
          serverTimestamp: now,
        });
      }

      if (req.method === 'GET' && pathname === '/api/sync/history') {
        const history = db.prepare('SELECT * FROM sync_audit ORDER BY created_at DESC LIMIT 100').all();
        return sendJson(res, 200, { ok: true, history });
      }

      // 7. LAN / Wi-Fi ESC/POS Raw TCP Printer Bridge (Port 9100)
      if (req.method === 'POST' && pathname === '/api/printer/lan-print') {
        const body = await readJsonBody(req);
        const { ip, port = 9100, dataBase64 } = body;
        if (!ip || !dataBase64) {
          return sendJson(res, 400, { ok: false, error: 'Printer IP and base64 ESC/POS data required' });
        }
        const targetPort = Number(port) || 9100;
        const buffer = Buffer.from(dataBase64, 'base64');
        try {
          await new Promise((resolve, reject) => {
            const socket = new net.Socket();
            socket.setTimeout(5000);
            socket.connect(targetPort, ip, () => {
              socket.write(buffer, () => {
                socket.end();
                resolve();
              });
            });
            socket.on('timeout', () => {
              socket.destroy();
              reject(new Error(`Connection timed out to ${ip}:${targetPort}`));
            });
            socket.on('error', (err) => {
              socket.destroy();
              reject(err);
            });
          });
          return sendJson(res, 200, { ok: true, bytesSent: buffer.length });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: `LAN Printer error: ${err.message}` });
        }
      }

      // 7b. Real-Time Auto Backup & Custom Backup Folder (Power-Fail-Safe Atomic JSON + Excel writes on disk)
      const backupsDir = path.join(dataDir, 'backups');
      const latestJsonPath = path.join(backupsDir, 'latest-backup.json');
      const prevJsonPath = path.join(backupsDir, 'previous-backup.json');
      const latestXlsxPath = path.join(backupsDir, 'latest-backup.xlsx');

      const writeFileAtomic = (targetPath, content) => {
        const tmpPath = `${targetPath}.tmp`;
        const fd = fs.openSync(tmpPath, 'w');
        try {
          fs.writeFileSync(fd, content);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmpPath, targetPath);
      };

      const getCustomBackupDir = () => {
        try {
          const row = db.prepare("SELECT value FROM server_meta WHERE key = 'custom_backup_dir'").get();
          const val = typeof row?.value === 'string' ? row.value.trim() : '';
          return val || '';
        } catch {
          return '';
        }
      };

      const getActiveBackupDir = () => getCustomBackupDir() || backupsDir;

      const listBackupFilesInDir = (dirPath) => {
        try {
          if (!dirPath || !fs.existsSync(dirPath)) return [];
          const entries = fs.readdirSync(dirPath, { withFileTypes: true });
          const out = [];
          for (const ent of entries) {
            if (!ent.isFile()) continue;
            const ext = path.extname(ent.name).toLowerCase();
            if (ext !== '.json' && ext !== '.xlsx' && ext !== '.zip') continue;
            try {
              const st = fs.statSync(path.join(dirPath, ent.name));
              out.push({
                name: ent.name,
                ext: ext.slice(1),
                sizeBytes: st.size,
                modifiedAt: st.mtime.toISOString(),
              });
            } catch {
              // skip unreadable file
            }
          }
          return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 40);
        } catch {
          return [];
        }
      };

      const mirrorToCustomFolder = (customDir, jsonText, xlsxBuf) => {
        if (!customDir) return false;
        try {
          if (!fs.existsSync(customDir)) fs.mkdirSync(customDir, { recursive: true });
          const customLatestJson = path.join(customDir, 'MyPharmacy_AutoBackup_Latest.json');
          const customPrevJson = path.join(customDir, 'MyPharmacy_AutoBackup_Previous.json');
          const customLatestXlsx = path.join(customDir, 'MyPharmacy_AutoBackup_Latest.xlsx');
          if (fs.existsSync(customLatestJson)) {
            try {
              const existingRaw = fs.readFileSync(customLatestJson, 'utf8');
              JSON.parse(existingRaw);
              writeFileAtomic(customPrevJson, Buffer.from(existingRaw, 'utf8'));
            } catch {
              // keep previous good backup
            }
          }
          writeFileAtomic(customLatestJson, Buffer.from(jsonText, 'utf8'));
          if (xlsxBuf && xlsxBuf.length > 0) {
            writeFileAtomic(customLatestXlsx, xlsxBuf);
          }
          return true;
        } catch {
          return false;
        }
      };

      if (req.method === 'GET' && pathname === '/api/backup/folder') {
        if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
        const customDir = getCustomBackupDir();
        const activeDir = customDir || backupsDir;
        return sendJson(res, 200, {
          ok: true,
          defaultDir: backupsDir,
          customDir,
          activeDir,
          files: listBackupFilesInDir(activeDir),
        });
      }

      if (req.method === 'POST' && pathname === '/api/backup/folder') {
        const body = await readJsonBody(req, 64 * 1024);
        const rawFolder = typeof body?.folderPath === 'string' ? body.folderPath.trim() : '';
        if (!rawFolder) {
          db.prepare("DELETE FROM server_meta WHERE key = 'custom_backup_dir'").run();
          return sendJson(res, 200, {
            ok: true,
            defaultDir: backupsDir,
            customDir: '',
            activeDir: backupsDir,
            files: listBackupFilesInDir(backupsDir),
          });
        }
        const resolved = path.resolve(rawFolder);
        try {
          fs.mkdirSync(resolved, { recursive: true });
          const probeFile = path.join(resolved, '.pharmacy_write_test');
          fs.writeFileSync(probeFile, 'ok');
          fs.unlinkSync(probeFile);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: `Cannot write to folder "${resolved}": ${err.message}`,
          });
        }
        db.prepare('INSERT OR REPLACE INTO server_meta (key, value) VALUES (?, ?)').run(
          'custom_backup_dir',
          resolved
        );
        // Immediately copy any existing latest auto-backup into the newly selected folder!
        if (fs.existsSync(latestJsonPath)) {
          try {
            const jsonText = fs.readFileSync(latestJsonPath, 'utf8');
            const xlsxBuf = fs.existsSync(latestXlsxPath) ? fs.readFileSync(latestXlsxPath) : null;
            mirrorToCustomFolder(resolved, jsonText, xlsxBuf);
          } catch {
            // ignore mirror error
          }
        }
        return sendJson(res, 200, {
          ok: true,
          defaultDir: backupsDir,
          customDir: resolved,
          activeDir: resolved,
          files: listBackupFilesInDir(resolved),
        });
      }

      if (req.method === 'POST' && pathname === '/api/backup/save-to-folder') {
        const body = await readJsonBody(req, 35 * 1024 * 1024);
        const rawName = typeof body?.fileName === 'string' ? body.fileName.trim() : '';
        const base64Data = typeof body?.base64Data === 'string' ? body.base64Data : '';
        const safeName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        if (!safeName || !base64Data) {
          return sendJson(res, 400, { ok: false, error: 'fileName and base64Data are required' });
        }
        const ext = path.extname(safeName).toLowerCase();
        if (ext !== '.json' && ext !== '.xlsx' && ext !== '.zip') {
          return sendJson(res, 400, { ok: false, error: 'Only .json, .xlsx, and .zip backup files are allowed' });
        }
        const targetDir = getActiveBackupDir();
        if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
        const fullPath = path.join(targetDir, safeName);
        const buf = Buffer.from(base64Data, 'base64');
        writeFileAtomic(fullPath, buf);
        return sendJson(res, 200, {
          ok: true,
          fileName: safeName,
          folderPath: targetDir,
          fullPath,
          sizeBytes: buf.length,
        });
      }

      if (req.method === 'GET' && pathname === '/api/backup/folder/file') {
        const rawName = reqUrl.searchParams.get('name') || '';
        const safeName = path.basename(rawName);
        const ext = path.extname(safeName).toLowerCase();
        if (!safeName || (ext !== '.json' && ext !== '.xlsx' && ext !== '.zip')) {
          return sendJson(res, 400, { ok: false, error: 'Invalid backup filename' });
        }
        const activeDir = getActiveBackupDir();
        const targetPath = path.join(activeDir, safeName);
        if (!fs.existsSync(targetPath)) {
          return sendJson(res, 404, { ok: false, error: 'Backup file not found in folder' });
        }
        const contentType =
          ext === '.xlsx'
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : ext === '.zip'
            ? 'application/zip'
            : 'application/json; charset=utf-8';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(targetPath).pipe(res);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/backup/realtime') {
        const body = await readJsonBody(req, 25 * 1024 * 1024);
        const { payload, excelBase64, label } = body || {};
        if (!payload || typeof payload !== 'object' || !payload.datasets) {
          return sendJson(res, 400, { ok: false, error: 'Valid backup payload required' });
        }
        if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
        const jsonText = JSON.stringify(payload);
        // Rotate previous good backup before replacing latest (power-cut protection)
        if (fs.existsSync(latestJsonPath)) {
          try {
            const existingRaw = fs.readFileSync(latestJsonPath, 'utf8');
            JSON.parse(existingRaw);
            writeFileAtomic(prevJsonPath, Buffer.from(existingRaw, 'utf8'));
          } catch {
            // keep existing previous-backup.json if latest was corrupt
          }
        }
        writeFileAtomic(latestJsonPath, Buffer.from(jsonText, 'utf8'));
        let xlsxBytes = 0;
        let xlsxBuf = null;
        if (typeof excelBase64 === 'string' && excelBase64.length > 0) {
          xlsxBuf = Buffer.from(excelBase64, 'base64');
          writeFileAtomic(latestXlsxPath, xlsxBuf);
          xlsxBytes = xlsxBuf.length;
        }
        const customDir = getCustomBackupDir();
        const savedToCustomDir = mirrorToCustomFolder(customDir, jsonText, xlsxBuf);
        const counts = Object.fromEntries(
          Object.entries(payload.datasets || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])
        );
        const meta = {
          backupName: label || payload.backupName || 'Auto_Realtime_Backup',
          updatedAt: new Date().toISOString(),
          dateBs: payload.dateBs || '',
          dateAd: payload.dateAd || '',
          counts,
          jsonBytes: Buffer.byteLength(jsonText, 'utf8'),
          xlsxBytes,
          hasJson: true,
          hasXlsx: xlsxBytes > 0 || fs.existsSync(latestXlsxPath),
          atomicPowerSafe: true,
          defaultDir: backupsDir,
          customDir,
          activeDir: customDir || backupsDir,
          savedToCustomDir,
        };
        db.prepare('INSERT OR REPLACE INTO server_meta (key, value) VALUES (?, ?)').run(
          'realtime_backup_meta',
          JSON.stringify(meta)
        );
        return sendJson(res, 200, { ok: true, meta });
      }

      if (req.method === 'GET' && pathname === '/api/backup/realtime') {
        const includePayload = reqUrl.searchParams.get('metaOnly') !== '1';
        const customDir = getCustomBackupDir();
        const customCandidates = customDir
          ? [
              path.join(customDir, 'MyPharmacy_AutoBackup_Latest.json'),
              path.join(customDir, 'MyPharmacy_AutoBackup_Previous.json'),
            ]
          : [];
        const candidates = [latestJsonPath, prevJsonPath, ...customCandidates].filter((p) => fs.existsSync(p));
        if (candidates.length === 0) {
          return sendJson(res, 200, {
            ok: true,
            exists: false,
            meta: { defaultDir: backupsDir, customDir, activeDir: customDir || backupsDir },
            payload: null,
          });
        }
        let meta = null;
        try {
          const row = db.prepare("SELECT value FROM server_meta WHERE key = 'realtime_backup_meta'").get();
          if (row?.value) meta = JSON.parse(row.value);
        } catch {
          meta = null;
        }
        let payload = null;
        let recoveredFromPrev = false;
        if (includePayload) {
          for (let i = 0; i < candidates.length; i++) {
            try {
              payload = JSON.parse(fs.readFileSync(candidates[i], 'utf8'));
              recoveredFromPrev = candidates[i] === prevJsonPath || candidates[i].endsWith('Previous.json');
              break;
            } catch {
              // corrupted after sudden power loss — try previous backup
            }
          }
          if (!payload) {
            return sendJson(res, 200, { ok: true, exists: false, meta: null, payload: null });
          }
        }
        return sendJson(res, 200, {
          ok: true,
          exists: true,
          recoveredFromPrev,
          meta: {
            ...(meta || {
              backupName: payload?.backupName || 'Auto_Realtime_Backup',
              updatedAt: payload?.exportedAt || new Date().toISOString(),
              dateBs: payload?.dateBs || '',
              dateAd: payload?.dateAd || '',
              hasJson: true,
              hasXlsx: fs.existsSync(latestXlsxPath),
              atomicPowerSafe: true,
            }),
            defaultDir: backupsDir,
            customDir,
            activeDir: customDir || backupsDir,
          },
          payload,
        });
      }

      if (req.method === 'GET' && pathname === '/api/backup/realtime/download') {
        const kind = reqUrl.searchParams.get('type') === 'xlsx' ? 'xlsx' : 'json';
        const targetPath = kind === 'xlsx' ? latestXlsxPath : latestJsonPath;
        if (!fs.existsSync(targetPath)) {
          return sendJson(res, 404, { ok: false, error: `No realtime ${kind.toUpperCase()} backup saved yet` });
        }
        const contentType =
          kind === 'xlsx'
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'application/json; charset=utf-8';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Disposition': `attachment; filename="MyPharmacy_Realtime_Backup.${kind}"`,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(targetPath).pipe(res);
        return;
      }

      // 8. Static SPA serving from dist/
      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        const safeRel = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.(\/|\\|$))+/, '');
        let filePath = path.join(distDir, safeRel);
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(distDir, 'index.html');
        }
        if (fs.existsSync(filePath)) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          fs.createReadStream(filePath).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      console.error('Server error:', err);
      sendJson(res, 500, { ok: false, error: err.message || 'Internal server error' });
    }
  });

  server.db = db;
  server.serverDeviceId = serverDeviceId;
  server.getActivePairingCode = getActivePairingCode;
  return server;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  const PORT = Number(process.env.PORT || 8080);
  const HOST = process.env.HOST || (process.env.K_SERVICE ? '0.0.0.0' : '0.0.0.0');
  const server = createPharmacyServer();
  server.listen(PORT, HOST, () => {
    const ips = getLocalIPv4Addresses();
    console.log(`MY PHARMACY BILLING SYSTEM Server running at http://localhost:${PORT}`);
    if (ips.length > 0) {
      console.log(`Wi-Fi LAN Sync URL: http://${ips[0].address}:${PORT} (Pairing Code: ${server.getActivePairingCode()})`);
    }
  });
}
