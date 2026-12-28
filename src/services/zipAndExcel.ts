// Zero-dependency PKZIP (.zip) encoder & decoder + genuine Office Open XML (.xlsx) multi-sheet Excel generator
// + Full Backup & Selective Restore with Mandatory Pre-Restore Automatic Safety Backup!

import { appendAuditLog, db, type StoreName } from '../db/database';
import type { BackupSnapshot, User } from '../types';
import { getTodayDualDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';

// --- Standard IEEE 802.3 CRC-32 ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
}

// Build a 100% spec-compliant PKZIP archive (Store method 0 — opens in Windows Explorer, macOS, Android, Excel, Python zipfile)
export function createZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = typeof entry.content === 'string' ? enc.encode(entry.content) : entry.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true); // local header signature
    lhv.setUint16(4, 20, true); // version needed
    lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhv.setUint16(8, 0, true); // compression method: 0 (store)
    lhv.setUint16(10, 0, true); // mod time
    lhv.setUint16(12, 0x5421, true); // mod date
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const chv = new DataView(ch.buffer);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, 0, true);
    chv.setUint16(12, 0, true);
    chv.setUint16(14, 0x5421, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, size, true);
    chv.setUint32(24, size, true);
    chv.setUint16(28, nameBytes.length, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + 22;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

// Parse PKZIP archive (supports stored method 0 and browser DecompressionStream for deflate method 8)
export async function extractZipArchive(bytes: Uint8Array): Promise<Record<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8');
  const files: Record<string, string> = {};

  // Locate EOCD signature from end
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) throw new Error('Invalid ZIP file: End of Central Directory not found');

  const totalEntries = view.getUint16(eocdPos + 10, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      files[name] = dec.decode(rawSlice);
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(rawSlice);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      files[name] = dec.decode(new Uint8Array(buf));
    }

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return files;
}

// --- Genuine Office Open XML (.xlsx) Multi-Sheet Workbook Builder ---
function xmlEscape(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export interface ExcelSheetData {
  name: string;
  headers: string[];
  rows: (string | number | boolean | null | undefined)[][];
}

export function buildXlsxBytes(sheets: ExcelSheetData[]): Uint8Array {
  const safeSheets = sheets.map((s, i) => ({
    ...s,
    safeName: s.name.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || `Sheet${i + 1}`,
  }));

  const entries: ZipEntryInput[] = [];

  const sheetOverrides = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  entries.push({
    name: '[Content_Types].xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`,
  });

  entries.push({
    name: '_rels/.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  });

  const wbSheetsXml = safeSheets
    .map((s, i) => `<sheet name="${xmlEscape(s.safeName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  entries.push({
    name: 'xl/workbook.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${wbSheetsXml}</sheets>
</workbook>`,
  });

  const wbRelsXml = safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsXml}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  });

  entries.push({
    name: 'xl/styles.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFCE7F3"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`,
  });

  safeSheets.forEach((sheet, idx) => {
    const allRows: Array<{ cells: (string | number | boolean | null | undefined)[]; header?: boolean }> = [
      { cells: sheet.headers, header: true },
      ...sheet.rows.map((r) => ({ cells: r })),
    ];

    const rowsXml = allRows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cellsXml = row.cells
          .map((val, cIdx) => {
            const ref = `${colLetter(cIdx)}${rNum}`;
            const styleAttr = row.header ? ' s="1"' : '';
            if (typeof val === 'number' && Number.isFinite(val)) {
              return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${xmlEscape(val ?? '')}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cellsXml}</row>`;
      })
      .join('');

    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`,
    });
  });

  return createZipArchive(entries);
}

// --- Full Pharmacy Backup & Selective Restore ---
export type BackupDatasetKey =
  | 'medicines'
  | 'batches'
  | 'purchases'
  | 'invoices'
  | 'customers'
  | 'customerPayments'
  | 'suppliers'
  | 'supplierPayments'
  | 'stockAdjustments'
  | 'shopSettings'
  | 'users'
  | 'loginHistory'
  | 'auditLogs';

export interface FullBackupPayload {
  schemaVersion: number;
  appName: string;
  exportedAt: string;
  dateBs: string;
  dateAd: string;
  datasets: Record<BackupDatasetKey, unknown[]>;
}

export async function collectFullBackupData(): Promise<FullBackupPayload> {
  const today = getTodayDualDate();
  const [
    medicines,
    batches,
    purchases,
    invoices,
    customers,
    customerPayments,
    suppliers,
    supplierPayments,
    stockAdjustments,
    shopSettings,
    users,
    loginHistory,
    auditLogs,
  ] = await Promise.all([
    db.getAll('medicines'),
    db.getAll('batches'),
    db.getAll('purchases'),
    db.getAll('invoices'),
    db.getAll('customers'),
    db.getAll('customerPayments'),
    db.getAll('suppliers'),
    db.getAll('supplierPayments'),
    db.getAll('stockAdjustments'),
    db.getAll('shopSettings'),
    db.getAll('users'),
    db.getAll('loginHistory'),
    db.getAll('auditLogs'),
  ]);

  return {
    schemaVersion: 1,
    appName: 'MY PHARMACY BILLING SYSTEM',
    exportedAt: new Date().toISOString(),
    dateBs: today.bs,
    dateAd: today.ad,
    datasets: {
      medicines,
      batches,
      purchases,
      invoices,
      customers,
      customerPayments,
      suppliers,
      supplierPayments,
      stockAdjustments,
      shopSettings,
      users,
      loginHistory,
      auditLogs,
    },
  };
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function recordsToSheet(name: string, rows: unknown[]): ExcelSheetData {
  if (!rows.length) return { name, headers: ['Info'], rows: [['No records']] };
  const keys = Array.from(
    new Set(
      rows.flatMap((r) =>
        Object.keys(r as Record<string, unknown>).filter(
          (k) => !['passwordHash', 'passwordSalt', 'pinHash', 'pinSalt', 'logoDataUrl'].includes(k)
        )
      )
    )
  );
  const matrix = rows.map((r) => {
    const obj = r as Record<string, unknown>;
    return keys.map((k) => {
      const v = obj[k];
      if (v === null || v === undefined) return '';
      if (typeof v === 'object') return JSON.stringify(v);
      return v as string | number | boolean;
    });
  });
  return { name, headers: keys, rows: matrix };
}

export async function exportBackupJson(user: Pick<User, 'id' | 'fullName' | 'role'>): Promise<string> {
  const data = await collectFullBackupData();
  const filename = `MyPharmacy_Backup_${data.dateAd}.json`;
  triggerFileDownload(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: 'BACKUP_JSON',
    summary: `Exported JSON backup (${filename})`,
    user,
  });
  return filename;
}

export async function exportBackupExcel(user: Pick<User, 'id' | 'fullName' | 'role'>): Promise<string> {
  const data = await collectFullBackupData();
  const bytes = buildXlsxBytes([
    recordsToSheet('Medicines', data.datasets.medicines),
    recordsToSheet('Stock_Batches', data.datasets.batches),
    recordsToSheet('Sales_Invoices', data.datasets.invoices),
    recordsToSheet('Purchases', data.datasets.purchases),
    recordsToSheet('Customers', data.datasets.customers),
    recordsToSheet('Suppliers', data.datasets.suppliers),
    recordsToSheet('Stock_Adjustments', data.datasets.stockAdjustments),
    recordsToSheet('Shop_Settings', data.datasets.shopSettings),
    recordsToSheet('Users', data.datasets.users),
    recordsToSheet('Audit_History', data.datasets.auditLogs),
  ]);
  const filename = `MyPharmacy_Backup_${data.dateAd}.xlsx`;
  triggerFileDownload(
    new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    filename
  );
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: 'BACKUP_EXCEL',
    summary: `Exported Excel (.xlsx) backup (${filename})`,
    user,
  });
  return filename;
}

export async function buildBackupZipBytes(): Promise<{ bytes: Uint8Array; filename: string; payload: FullBackupPayload }> {
  const payload = await collectFullBackupData();
  const manifest = {
    schemaVersion: payload.schemaVersion,
    appName: payload.appName,
    exportedAt: payload.exportedAt,
    dateBs: payload.dateBs,
    dateAd: payload.dateAd,
    counts: Object.fromEntries(Object.entries(payload.datasets).map(([k, arr]) => [k, arr.length])),
  };

  const bytes = createZipArchive([
    { name: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
    { name: 'medicines.json', content: JSON.stringify(payload.datasets.medicines, null, 2) },
    { name: 'stock_batches.json', content: JSON.stringify(payload.datasets.batches, null, 2) },
    { name: 'purchases.json', content: JSON.stringify(payload.datasets.purchases, null, 2) },
    { name: 'sales_invoices.json', content: JSON.stringify(payload.datasets.invoices, null, 2) },
    { name: 'customers.json', content: JSON.stringify(payload.datasets.customers, null, 2) },
    { name: 'customer_payments.json', content: JSON.stringify(payload.datasets.customerPayments, null, 2) },
    { name: 'suppliers.json', content: JSON.stringify(payload.datasets.suppliers, null, 2) },
    { name: 'supplier_payments.json', content: JSON.stringify(payload.datasets.supplierPayments, null, 2) },
    { name: 'stock_adjustments.json', content: JSON.stringify(payload.datasets.stockAdjustments, null, 2) },
    { name: 'shop_settings.json', content: JSON.stringify(payload.datasets.shopSettings, null, 2) },
    { name: 'users.json', content: JSON.stringify(payload.datasets.users, null, 2) },
    { name: 'login_history.json', content: JSON.stringify(payload.datasets.loginHistory, null, 2) },
    { name: 'audit_history.json', content: JSON.stringify(payload.datasets.auditLogs, null, 2) },
    { name: 'database_backup.json', content: JSON.stringify(payload, null, 2) },
  ]);

  return { bytes, filename: `MyPharmacy_FullBackup_${payload.dateAd}.zip`, payload };
}

export async function exportBackupZip(user: Pick<User, 'id' | 'fullName' | 'role'>): Promise<string> {
  const { bytes, filename, payload } = await buildBackupZipBytes();
  triggerFileDownload(new Blob([bytes], { type: 'application/zip' }), filename);

  const snapshot: BackupSnapshot = {
    id: generateId('snap'),
    label: filename,
    reason: 'manual',
    createdAt: payload.exportedAt,
    dateBs: payload.dateBs,
    sizeBytes: bytes.length,
    dataJson: JSON.stringify(payload),
  };
  await db.put('backupSnapshots', snapshot);
  await appendAuditLog({
    entityType: 'backup',
    entityId: filename,
    action: 'BACKUP_ZIP',
    summary: `Exported complete ZIP backup (${filename}, ${bytes.length} bytes)`,
    user,
  });
  return filename;
}

export async function parseBackupBytes(filename: string, bytes: Uint8Array): Promise<FullBackupPayload> {
  if (filename.toLowerCase().endsWith('.zip')) {
    const files = await extractZipArchive(bytes);
    if (files['database_backup.json']) {
      return JSON.parse(files['database_backup.json']) as FullBackupPayload;
    }
    const read = (k: string) => (files[k] ? JSON.parse(files[k]) : []);
    const today = getTodayDualDate();
    return {
      schemaVersion: 1,
      appName: 'MY PHARMACY BILLING SYSTEM',
      exportedAt: new Date().toISOString(),
      dateBs: today.bs,
      dateAd: today.ad,
      datasets: {
        medicines: read('medicines.json'),
        batches: read('stock_batches.json'),
        purchases: read('purchases.json'),
        invoices: read('sales_invoices.json'),
        customers: read('customers.json'),
        customerPayments: read('customer_payments.json'),
        suppliers: read('suppliers.json'),
        supplierPayments: read('supplier_payments.json'),
        stockAdjustments: read('stock_adjustments.json'),
        shopSettings: read('shop_settings.json'),
        users: read('users.json'),
        loginHistory: read('login_history.json'),
        auditLogs: read('audit_history.json'),
      },
    };
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  const parsed = JSON.parse(text) as FullBackupPayload;
  if (!parsed || !parsed.datasets) throw new Error('Invalid backup JSON format');
  return parsed;
}

export async function restoreSelectedDatasets(params: {
  payload: FullBackupPayload;
  selectedKeys: BackupDatasetKey[];
  user: Pick<User, 'id' | 'fullName' | 'role'>;
}): Promise<{ preRestoreSnapshotId: string; restoredCounts: Record<string, number> }> {
  if (!params.selectedKeys.length) throw new Error('Select at least one dataset to restore');

  // Mandatory automatic pre-restore safety backup
  const preBackup = await collectFullBackupData();
  const preJson = JSON.stringify(preBackup);
  const preSnapshot: BackupSnapshot = {
    id: generateId('pre_restore'),
    label: `Auto Pre-Restore Backup (${preBackup.dateAd})`,
    reason: 'pre_restore',
    createdAt: new Date().toISOString(),
    dateBs: preBackup.dateBs,
    sizeBytes: preJson.length,
    dataJson: preJson,
  };
  await db.put('backupSnapshots', preSnapshot);

  const restoredCounts: Record<string, number> = {};
  for (const key of params.selectedKeys) {
    const records = params.payload.datasets[key];
    if (!Array.isArray(records)) continue;
    const store = key as StoreName;
    if (store === 'auditLogs') {
      await db.bulkPut('auditLogs', records as never[]);
    } else {
      await db.clear(store);
      await db.bulkPut(store, records as never[]);
    }
    restoredCounts[key] = records.length;
  }

  await appendAuditLog({
    entityType: 'backup',
    entityId: preSnapshot.id,
    action: 'RESTORE_BACKUP',
    summary: `Restored [${params.selectedKeys.join(', ')}] (Auto pre-restore backup: ${preSnapshot.id})`,
    afterData: restoredCounts,
    user: params.user,
  });

  return { preRestoreSnapshotId: preSnapshot.id, restoredCounts };
}
