import { db, getOrCreateDeviceId, type StoreName } from '../db/database';
import type { SyncConflict, SyncHistoryItem } from '../types';
import { generateId } from '../utils/crypto';

const SYNC_SERVER_KEY = 'my_pharmacy_sync_server_url';
const LAST_PULL_KEY = 'my_pharmacy_last_pull_at';
const DEVICE_NAME_KEY = 'my_pharmacy_device_name';

export function getSavedServerUrl(): string {
  try {
    return localStorage.getItem(SYNC_SERVER_KEY) || (typeof window !== 'undefined' ? window.location.origin : '');
  } catch {
    return '';
  }
}

export function saveServerUrl(url: string): void {
  try {
    localStorage.setItem(SYNC_SERVER_KEY, url.replace(/\/+$/, ''));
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

export interface NetworkInfoResponse {
  ok: boolean;
  serverDeviceId: string;
  hostname: string;
  port: number;
  ips: Array<{ interface: string; address: string }>;
  primaryIp: string;
  serverUrl: string;
  pairingCode: string;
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

export async function fetchServerNetworkInfo(baseUrl: string = getSavedServerUrl()): Promise<NetworkInfoResponse> {
  const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/network/info`);
  if (!resp.ok) throw new Error(`Server unreachable (${resp.status})`);
  return resp.json();
}

export async function pairWithServer(params: {
  serverUrl: string;
  pairingCode: string;
  deviceName?: string;
}): Promise<{ ok: boolean; serverDeviceId: string; pairedAt: string }> {
  const cleanUrl = params.serverUrl.replace(/\/+$/, '');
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

export async function performFullBidirectionalSync(serverUrl: string = getSavedServerUrl()): Promise<SyncHistoryItem> {
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const deviceId = getOrCreateDeviceId();
  const deviceName = getDeviceName();
  const nowIso = new Date().toISOString();

  try {
    const lastPull = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_PULL_KEY) || '' : '';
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
      `${cleanUrl}/api/sync/pull?since=${encodeURIComponent(lastPull)}&deviceId=${encodeURIComponent(deviceId)}`
    );
    const pullJson = await pullResp.json();
    if (!pullResp.ok || !pullJson.ok) throw new Error(pullJson.error || 'Pull sync failed');

    const remoteRecords: Array<{ entityType: StoreName; entityId: string; payload: Record<string, unknown> }> =
      pullJson.records || [];

    const existingInvoices = await db.getAll('invoices');
    let pulledApplied = 0;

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
    await db.put('syncHistory', historyEntry);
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
    await db.put('syncHistory', historyEntry);
    throw err;
  }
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
  }
  await db.put('syncConflicts', { ...conflict, resolved: true, resolution });
}
