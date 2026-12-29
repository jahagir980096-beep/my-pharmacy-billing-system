import { db, enqueueSyncRecord, getOrCreateDeviceId, type StoreName } from '../db/database';
import type { SyncConflict, SyncHistoryItem } from '../types';
import { generateId } from '../utils/crypto';

const SYNC_SERVER_KEY = 'my_pharmacy_sync_server_url';
const LAST_PULL_KEY = 'my_pharmacy_last_pull_at';
const DEVICE_NAME_KEY = 'my_pharmacy_device_name';
const AUTO_SYNC_KEY = 'my_pharmacy_auto_sync';
const PAIRED_FLAG_KEY = 'my_pharmacy_paired_lan';

let localSqliteDetected = false;
let applyingRemoteSync = false;
let inFlightSync: Promise<SyncHistoryItem> | null = null;
let autoSyncTimer: number | null = null;

export function isApplyingRemoteSync(): boolean {
  return applyingRemoteSync;
}

export function getSavedServerUrl(): string {
  try {
    return localStorage.getItem(SYNC_SERVER_KEY) || (typeof window !== 'undefined' ? window.location.origin : '');
  } catch {
    return '';
  }
}

export function saveServerUrl(url: string): void {
  try {
    localStorage.setItem(SYNC_SERVER_KEY, url.trim().replace(/\/+$/, ''));
  } catch {
    // ignore
  }
}

export function isDevicePairedOrLocal(): boolean {
  if (localSqliteDetected) return true;
  try {
    return localStorage.getItem(PAIRED_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function isAutoSyncEnabled(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_SYNC_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
    // Default ON when running with local SQLite server or paired over Wi-Fi
    return isDevicePairedOrLocal();
  } catch {
    return false;
  }
}

export function setAutoSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function resetSyncCursor(): void {
  try {
    localStorage.removeItem(LAST_PULL_KEY);
  } catch {
    // ignore
  }
}

export function getDeviceName(): string {
  try {
    const saved = localStorage.getItem(DEVICE_NAME_KEY);
    if (saved) return saved;
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const defaultName = /Android/i.test(ua)
      ? 'Android Billing Terminal'
      : /iPad|Tablet/i.test(ua)
      ? 'Tablet Billing Terminal'
      : /iPhone|Mobile/i.test(ua)
      ? 'Mobile Billing Terminal'
      : 'Desktop Counter PC';
    localStorage.setItem(DEVICE_NAME_KEY, defaultName);
    return defaultName;
  } catch {
    return 'Pharmacy Terminal';
  }
}

export function setDeviceName(name: string): void {
  try {
    localStorage.setItem(DEVICE_NAME_KEY, name.trim() || 'Pharmacy Terminal');
  } catch {
    // ignore
  }
}

export interface ParsedSyncQr {
  serverUrl?: string;
  pairingCode?: string;
}

export function parseSyncQrData(raw: string): ParsedSyncQr | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. JSON payload (MY_PHARMACY_LAN_SYNC)
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        serverUrl?: string;
        pairingCode?: string;
        url?: string;
        code?: string;
      };
      const serverUrl = (parsed.serverUrl || parsed.url || '').trim().replace(/\/+$/, '');
      const pairingCode = String(parsed.pairingCode || parsed.code || '').trim();
      if (serverUrl || pairingCode) {
        return {
          serverUrl: serverUrl || undefined,
          pairingCode: pairingCode || undefined,
        };
      }
    } catch {
      return null;
    }
  }

  // 2. Direct URL QR (e.g. http://192.168.1.50:8080/?syncUrl=...&pair=123456)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const syncUrlParam = u.searchParams.get('syncUrl') || u.searchParams.get('serverUrl') || '';
      const pairParam =
        u.searchParams.get('pair') || u.searchParams.get('pairingCode') || u.searchParams.get('code') || '';
      const cleanUrl = (syncUrlParam || u.origin).replace(/\/+$/, '');
      return {
        serverUrl: cleanUrl || undefined,
        pairingCode: pairParam.trim() || undefined,
      };
    } catch {
      return null;
    }
  }

  // 3. Plain 6-digit pairing code
  if (/^\d{4,8}$/.test(trimmed)) {
    return { pairingCode: trimmed };
  }

  return null;
}

export interface NetworkInfoResponse {
  ok: boolean;
  serverDeviceId: string;
  hostname: string;
  port: number;
  ips: Array<{ interface: string; address: string }>;
  primaryIp: string;
  serverUrl: string;
  pairingCode: string;
  pairingUrl?: string;
  recordsStored?: number;
  shopName: string;
  qrPayload: string;
  pairedDevices: Array<{
    device_id: string;
    device_name: string;
    role: string;
    ip_address: string;
    paired_at: string;
    last_seen_at: string;
    status: string;
  }>;
}

export async function probeSameOriginSqliteServer(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.location.origin.startsWith('http')) {
    return false;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const resp = await fetch(`${window.location.origin}/api/health`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!resp.ok) return false;
      const data = await resp.json();
      if (data && data.ok === true && String(data.service || '').includes('MY PHARMACY')) {
        localSqliteDetected = true;
        return true;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // offline or static host without SQLite server
  }
  return false;
}

export async function fetchServerNetworkInfo(
  baseUrl: string = getSavedServerUrl(),
  preferredIp?: string
): Promise<NetworkInfoResponse> {
  const qs = preferredIp ? `?ip=${encodeURIComponent(preferredIp)}` : '';
  const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/network/info${qs}`, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`Server unreachable (${resp.status})`);
  return resp.json();
}

export async function unpairDeviceOnServer(deviceId: string, baseUrl: string = getSavedServerUrl()): Promise<void> {
  const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/devices/unpair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  });
  if (!resp.ok) throw new Error('Could not unpair device');
}

export async function pairWithServer(params: {
  serverUrl: string;
  pairingCode: string;
  deviceName?: string;
}): Promise<{ ok: boolean; serverDeviceId: string; pairedAt: string }> {
  const cleanUrl = params.serverUrl.trim().replace(/\/+$/, '');
  const deviceId = getOrCreateDeviceId();
  const deviceName = params.deviceName || getDeviceName();

  const resp = await fetch(`${cleanUrl}/api/devices/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId,
      deviceName,
      role: 'client',
      pairingCode: params.pairingCode.trim(),
    }),
  });
  const data = await resp.json();
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || 'Pairing failed');
  }

  saveServerUrl(cleanUrl);
  resetSyncCursor();
  try {
    localStorage.setItem(PAIRED_FLAG_KEY, '1');
    if (localStorage.getItem(AUTO_SYNC_KEY) === null) {
      localStorage.setItem(AUTO_SYNC_KEY, '1');
    }
  } catch {
    // ignore
  }

  await db.put('syncDevices', {
    id: data.serverDeviceId,
    deviceId: data.serverDeviceId,
    deviceName: `Main Server (${cleanUrl})`,
    role: 'server',
    ipAddress: cleanUrl,
    serverUrl: cleanUrl,
    pairingCode: params.pairingCode.trim(),
    lastSyncAt: data.pairedAt,
    status: 'connected',
    pairedAt: data.pairedAt,
  });

  return data;
}

export async function checkAutoPairFromUrl(): Promise<{ paired: boolean; error?: string }> {
  if (typeof window === 'undefined') return { paired: false };
  const params = new URLSearchParams(window.location.search);
  const pairCode = (params.get('pair') || params.get('pairingCode') || '').trim();
  const syncUrl = (params.get('syncUrl') || params.get('serverUrl') || window.location.origin).trim();
  if (!pairCode) return { paired: false };

  // Strip pairing query params cleanly from address bar so refresh doesn't re-run pairing
  try {
    const clean = `${window.location.pathname}${window.location.hash || ''}`;
    window.history.replaceState({}, document.title, clean || '/');
  } catch {
    // ignore
  }

  try {
    await pairWithServer({ serverUrl: syncUrl, pairingCode: pairCode });
    await performFullBidirectionalSync(syncUrl, { fullScan: true });
    return { paired: true };
  } catch (err) {
    return {
      paired: false,
      error: err instanceof Error ? err.message : 'Auto QR pairing failed',
    };
  }
}

const SYNCABLE_TABLES: StoreName[] = [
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
];

export async function performFullBidirectionalSync(
  serverUrl: string = getSavedServerUrl(),
  opts?: { fullScan?: boolean }
): Promise<SyncHistoryItem> {
  if (inFlightSync) return inFlightSync;

  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  if (!cleanUrl) {
    throw new Error('No SQLite LAN Server URL configured');
  }

  const run = async (): Promise<SyncHistoryItem> => {
    const deviceId = getOrCreateDeviceId();
    const deviceName = getDeviceName();
    const nowIso = new Date().toISOString();

    try {
      const lastPull =
        !opts?.fullScan && typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_PULL_KEY) || '' : '';
      const recordsToPush: Array<{ entityType: string; entityId: string; payload: unknown }> = [];

      if (!lastPull) {
        for (const tableName of SYNCABLE_TABLES) {
          const rows = await db.getAll(tableName);
          for (const r of rows) {
            const rec = r as { id: string };
            recordsToPush.push({ entityType: tableName, entityId: rec.id, payload: rec });
          }
        }
      } else {
        const allQueue = await db.getAll('syncQueue');
        const pending = allQueue.filter((q) => q.synced === 0);
        const dedup = new Map<string, { entityType: string; entityId: string; payload: unknown }>();
        for (const item of pending) {
          dedup.set(`${item.entityType}:${item.entityId}`, {
            entityType: item.entityType,
            entityId: item.entityId,
            payload: JSON.parse(item.payload),
          });
        }
        recordsToPush.push(...dedup.values());
      }

      const pushResp = await fetch(`${cleanUrl}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, deviceName, records: recordsToPush }),
      });
      const pushJson = await pushResp.json();
      if (!pushResp.ok || !pushJson.ok) throw new Error(pushJson.error || 'Push sync failed');

      const conflicts: Array<{ entityType: string; entityId: string; localData: unknown; remoteData: unknown }> =
        pushJson.conflicts || [];
      for (const c of conflicts) {
        const row: SyncConflict = {
          id: generateId('conf'),
          entityType: c.entityType,
          entityId: c.entityId,
          localData: JSON.stringify(c.localData),
          remoteData: JSON.stringify(c.remoteData),
          detectedAt: nowIso,
          resolved: false,
        };
        await db.put('syncConflicts', row);
      }

      const allQueue = await db.getAll('syncQueue');
      const syncedUpdates = allQueue.filter((q) => q.synced === 0).map((q) => ({ ...q, synced: 1 }));
      if (syncedUpdates.length > 0) await db.bulkPut('syncQueue', syncedUpdates);

      const pullResp = await fetch(
        `${cleanUrl}/api/sync/pull?since=${encodeURIComponent(lastPull)}&deviceId=${encodeURIComponent(deviceId)}`,
        { cache: 'no-store' }
      );
      const pullJson = await pullResp.json();
      if (!pullResp.ok || !pullJson.ok) throw new Error(pullJson.error || 'Pull sync failed');

      const remoteRecords: Array<{ entityType: StoreName; entityId: string; payload: Record<string, unknown> }> =
        pullJson.records || [];

      const existingInvoices = await db.getAll('invoices');
      let pulledApplied = 0;

      applyingRemoteSync = true;
      try {
        for (const rec of remoteRecords) {
          if (!SYNCABLE_TABLES.includes(rec.entityType)) continue;
          if (rec.entityType === 'invoices') {
            const txId = String(rec.payload.transactionId || '');
            const invNum = String(rec.payload.invoiceNumber || '');
            if (txId && existingInvoices.some((x) => x.transactionId === txId && x.id !== rec.entityId)) continue;
            if (invNum && existingInvoices.some((x) => x.invoiceNumber === invNum && x.id !== rec.entityId)) continue;
          }

          const existing = (await db.get(rec.entityType, rec.entityId)) as
            | { version?: number; updatedAt?: string }
            | undefined;
          const remoteVersion = Number(rec.payload.version || 1);
          const remoteUpdated = String(rec.payload.updatedAt || rec.payload.createdAt || '');

          if (!existing || remoteVersion > (existing.version || 1) || remoteUpdated > (existing.updatedAt || '')) {
            await db.put(rec.entityType, rec.payload as never);
            pulledApplied++;
          }
        }
      } finally {
        applyingRemoteSync = false;
      }

      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LAST_PULL_KEY, pullJson.serverTimestamp || nowIso);
      }

      const historyEntry: SyncHistoryItem = {
        id: generateId('sh'),
        direction: 'bidirectional',
        deviceId,
        serverUrl: cleanUrl,
        pushedCount: pushJson.accepted || 0,
        pulledCount: pulledApplied,
        conflictCount: conflicts.length,
        duplicateSkipped: pushJson.duplicateSkipped || 0,
        status: conflicts.length > 0 ? 'partial' : 'success',
        message: `Pushed ${pushJson.accepted || 0}, Pulled ${pulledApplied}, Duplicates prevented ${pushJson.duplicateSkipped || 0}`,
        timestamp: nowIso,
      };
      applyingRemoteSync = true;
      try {
        await db.put('syncHistory', historyEntry);
      } finally {
        applyingRemoteSync = false;
      }
      return historyEntry;
    } catch (err) {
      const historyEntry: SyncHistoryItem = {
        id: generateId('sh'),
        direction: 'bidirectional',
        deviceId,
        serverUrl: cleanUrl,
        pushedCount: 0,
        pulledCount: 0,
        conflictCount: 0,
        duplicateSkipped: 0,
        status: 'error',
        message: err instanceof Error ? err.message : 'Sync failed (Working Offline)',
        timestamp: nowIso,
      };
      applyingRemoteSync = true;
      try {
        await db.put('syncHistory', historyEntry);
      } finally {
        applyingRemoteSync = false;
      }
      throw err;
    }
  };

  inFlightSync = run().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

export function scheduleAutoWifiSync(delayMs = 1200): void {
  if (typeof window === 'undefined') return;
  if (applyingRemoteSync) return;
  if (!isAutoSyncEnabled()) return;

  if (autoSyncTimer !== null) {
    window.clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = window.setTimeout(() => {
    autoSyncTimer = null;
    if (!isAutoSyncEnabled()) return;
    performFullBidirectionalSync(getSavedServerUrl()).catch(() => {
      // silent background retry on next write or heartbeat
    });
  }, delayMs);
}

export async function resolveSyncConflict(conflictId: string, resolution: 'keep_local' | 'keep_remote'): Promise<void> {
  const conflict = await db.get('syncConflicts', conflictId);
  if (!conflict) return;
  const tableName = conflict.entityType as StoreName;
  if (SYNCABLE_TABLES.includes(tableName)) {
    const chosen = JSON.parse(resolution === 'keep_local' ? conflict.localData : conflict.remoteData);
    chosen.version = Number(chosen.version || 1) + 1;
    chosen.updatedAt = new Date().toISOString();
    await db.put(tableName, chosen);
    await enqueueSyncRecord(tableName, chosen.id, chosen);
  }
  await db.put('syncConflicts', { ...conflict, resolved: true, resolution });
}
