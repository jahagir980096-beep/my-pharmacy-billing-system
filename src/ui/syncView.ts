import { db, getOrCreateDeviceId } from '../db/database';
import { generateQrSvg } from '../services/pdfAndQr';
import { escHtml } from '../services/receiptRenderer';
import {
  fetchServerNetworkInfo,
  getDeviceName,
  getSavedServerUrl,
  pairWithServer,
  performFullBidirectionalSync,
  resolveSyncConflict,
  saveServerUrl,
  setDeviceName,
  type NetworkInfoResponse,
} from '../services/syncService';
import { showToast, type AppContext } from './helpers';

const AUTO_SYNC_KEY = 'my_pharmacy_auto_sync';

export function isAutoSyncEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) === '1';
  } catch {
    return false;
  }
}

export async function renderSyncView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang } = ctx;
  let serverInfo: NetworkInfoResponse | null = null;
  let serverReachable = false;

  const paint = async () => {
    const serverUrl = getSavedServerUrl();
    try {
      serverInfo = await fetchServerNetworkInfo(serverUrl);
      serverReachable = true;
    } catch {
      serverInfo = null;
      serverReachable = false;
    }

    const [devices, history, conflicts, queue] = await Promise.all([
      db.getAll('syncDevices'),
      db.getAll('syncHistory'),
      db.getAll('syncConflicts'),
      db.getAll('syncQueue'),
    ]);
    history.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const unresolved = conflicts.filter((c) => !c.resolved);
    const pendingCount = queue.filter((q) => q.synced === 0).length;
    const autoSync = isAutoSyncEnabled();
    const myDeviceId = getOrCreateDeviceId();
    const myDeviceName = getDeviceName();

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <!-- Connection Status Banner -->
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;">
              <h3 class="section-title">📶 ${lang === 'ne' ? 'Wi-Fi लोकल नेटवर्क डाटा ट्रान्सफर तथा सिङ्क' : 'Wi-Fi Local Network Data Transfer & Sync'}</h3>
              <span class="status-pill ${serverReachable ? 'online' : 'offline'}">
                ${serverReachable ? '● LAN Server Online' : '● Working Offline'}
              </span>
            </div>
            <div style="font-size:12px;color:#64748b;margin-top:3px;">
              This Device: <strong class="mono">${escHtml(myDeviceId)}</strong> (${escHtml(myDeviceName)}) • Pending Offline Queue: <strong>${pendingCount}</strong>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;">
              <input type="checkbox" id="sync-auto" ${autoSync ? 'checked' : ''} style="accent-color:#db2777;" />
              Auto Sync (30s)
            </label>
            <button type="button" id="btn-manual-sync" class="btn btn-primary">🔄 ${lang === 'ne' ? 'अहिले सिङ्क गर्नुहोस् (Manual Sync)' : 'Sync Now (Bi-directional)'}</button>
          </div>
        </div>

        <div class="grid grid-2">
          <!-- Main Server QR & Local IP Card -->
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">🖥 ${lang === 'ne' ? 'Main Server (कम्प्युटर) — QR Pairing' : 'Main Server (PC) — QR Code Pairing'}</h3>
            ${
              serverInfo
                ? `
                <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
                  <div style="border:2px solid #fbcfe8;border-radius:14px;padding:8px;background:#fff;">
                    ${generateQrSvg(serverInfo.qrPayload, 175)}
                  </div>
                  <div style="flex:1;min-width:190px;display:flex;flex-direction:column;gap:7px;font-size:12.5px;">
                    <div><strong>Server URL:</strong> <div class="mono" style="color:#be185d;font-weight:800;">${escHtml(serverInfo.serverUrl)}</div></div>
                    <div><strong>Pairing Code:</strong> <span class="badge badge-solid-pink mono" style="font-size:14px;padding:4px 10px;">${escHtml(serverInfo.pairingCode)}</span></div>
                    <div><strong>Host / ID:</strong> <span class="mono">${escHtml(serverInfo.hostname)} (${escHtml(serverInfo.serverDeviceId)})</span></div>
                    <div style="font-size:11px;color:#64748b;">
                      ${lang === 'ne' ? 'एउटै Wi-Fi मा जोडिएको मोबाइल वा ट्याब्लेटमा यो URL खोलेर Pairing Code राख्नुहोस् वा QR स्क्यान गर्नुहोस्।' : 'Open the Server URL on any Mobile/Tablet connected to the same Wi-Fi and enter the Pairing Code or scan QR.'}
                    </div>
                    <div>
                      <button type="button" id="btn-rotate-code" class="btn btn-soft btn-sm">Rotate Pairing Code</button>
                    </div>
                  </div>
                </div>`
                : `
                <div class="card-pink" style="font-size:12.5px;color:#831843;">
                  <strong>Offline Mode Active</strong> — Main LAN Server at <span class="mono">${escHtml(serverUrl)}</span> is not currently reachable.
                  All billing, stock, and reports continue working 100% offline in IndexedDB and will sync automatically when Wi-Fi reconnects without duplicate invoices!
                </div>`
            }
          </div>

          <!-- Client Device Pairing Form -->
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">📱 ${lang === 'ne' ? 'डिभाइस दर्ता तथा Pairing (Client / Mobile)' : 'Device Registration & Pairing'}</h3>
            <form id="pair-form" class="grid" style="gap:9px;">
              <div class="field"><label>This Device Name</label><input id="pf-dname" class="input" value="${escHtml(myDeviceName)}" /></div>
              <div class="field"><label>Main Server Local IP URL</label><input id="pf-url" type="url" class="input mono" value="${escHtml(serverUrl)}" placeholder="http://192.168.1.50:8080" required /></div>
              <div class="field"><label>6-Digit Pairing Code (or paste QR JSON)</label><input id="pf-code" class="input mono" placeholder="123456" required /></div>
              <button type="submit" class="btn btn-primary">🔗 Pair Device & Sync Database</button>
            </form>
          </div>
        </div>

        <!-- Conflicts (if any) -->
        ${
          unresolved.length > 0
            ? `
            <div class="card" style="border-color:#fda4af;background:#fff1f2;">
              <h3 class="section-title" style="color:#be123c;margin-bottom:8px;">⚠ Sync Conflicts Detected (${unresolved.length})</h3>
              <div class="grid">
                ${unresolved
                  .map(
                    (c) => `<div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                      <div style="font-size:12px;">
                        <strong>${escHtml(c.entityType)}</strong> / <span class="mono">${escHtml(c.entityId)}</span>
                        <div style="font-size:11px;color:#64748b;">Detected: ${escHtml(new Date(c.detectedAt).toLocaleString())}</div>
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-outline btn-sm" data-res="${c.id}" data-choice="keep_local">Keep Local</button>
                        <button type="button" class="btn btn-primary btn-sm" data-res="${c.id}" data-choice="keep_remote">Keep Server</button>
                      </div>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>`
            : ''
        }

        <!-- Connected / Paired Devices -->
        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">Connected & Paired Wi-Fi Devices</h3>
          <table class="data-table">
            <thead><tr><th>Device Name</th><th>Device ID</th><th>Role</th><th>IP / URL</th><th>Last Seen</th><th>Status</th></tr></thead>
            <tbody>
              ${
                (serverInfo?.pairedDevices?.length || devices.length) === 0
                  ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:20px;">No paired devices yet</td></tr>`
                  : [
                      ...(serverInfo?.pairedDevices || []).map(
                        (d) => `<tr>
                          <td><strong>${escHtml(d.device_name)}</strong></td>
                          <td class="mono">${escHtml(d.device_id)}</td>
                          <td style="text-transform:uppercase;">${escHtml(d.role)}</td>
                          <td class="mono">${escHtml(d.ip_address)}</td>
                          <td class="tabular-nums">${escHtml(new Date(d.last_seen_at).toLocaleString())}</td>
                          <td><span class="badge badge-green">${escHtml(d.status)}</span></td>
                        </tr>`
                      ),
                      ...devices.map(
                        (d) => `<tr>
                          <td><strong>${escHtml(d.deviceName)}</strong></td>
                          <td class="mono">${escHtml(d.deviceId)}</td>
                          <td style="text-transform:uppercase;">${escHtml(d.role)}</td>
                          <td class="mono">${escHtml(d.serverUrl)}</td>
                          <td class="tabular-nums">${d.lastSyncAt ? escHtml(new Date(d.lastSyncAt).toLocaleString()) : '—'}</td>
                          <td><span class="badge badge-pink">${escHtml(d.status)}</span></td>
                        </tr>`
                      ),
                    ].join('')
              }
            </tbody>
          </table>
        </div>

        <!-- Sync History -->
        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">Sync History & Duplicate Prevention Log</h3>
          <table class="data-table">
            <thead><tr><th>Time</th><th>Server</th><th>Pushed</th><th>Pulled</th><th>Duplicates Prevented</th><th>Conflicts</th><th>Status / Message</th></tr></thead>
            <tbody>
              ${
                history.length === 0
                  ? `<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:20px;">No sync events yet</td></tr>`
                  : history
                      .slice(0, 25)
                      .map(
                        (h) => `<tr>
                          <td class="tabular-nums">${escHtml(new Date(h.timestamp).toLocaleString())}</td>
                          <td class="mono" style="font-size:11px;">${escHtml(h.serverUrl)}</td>
                          <td>${h.pushedCount}</td>
                          <td>${h.pulledCount}</td>
                          <td><span class="badge badge-pink">${h.duplicateSkipped}</span></td>
                          <td>${h.conflictCount}</td>
                          <td><span class="badge ${h.status === 'success' ? 'badge-green' : h.status === 'partial' ? 'badge-amber' : 'badge-red'}">${escHtml(h.status.toUpperCase())}</span> ${escHtml(h.message)}</td>
                        </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>`;

    container.querySelector('#sync-auto')?.addEventListener('change', (e) => {
      try {
        localStorage.setItem(AUTO_SYNC_KEY, (e.target as HTMLInputElement).checked ? '1' : '0');
      } catch {}
      showToast('Auto-sync preference saved', 'ok');
    });

    container.querySelector('#btn-manual-sync')?.addEventListener('click', async () => {
      try {
        const res = await performFullBidirectionalSync(getSavedServerUrl());
        showToast(`Sync complete! ${res.message}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Sync failed (Offline mode active)', 'err');
        await paint();
      }
    });

    container.querySelector('#btn-rotate-code')?.addEventListener('click', async () => {
      try {
        await fetch(`${getSavedServerUrl()}/api/network/rotate-code`, { method: 'POST' });
        showToast('New 6-digit pairing code generated!', 'ok');
        await paint();
      } catch {
        showToast('Could not rotate pairing code', 'err');
      }
    });

    container.querySelector('#pair-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const dname = (container.querySelector('#pf-dname') as HTMLInputElement).value.trim();
      let url = (container.querySelector('#pf-url') as HTMLInputElement).value.trim();
      let code = (container.querySelector('#pf-code') as HTMLInputElement).value.trim();
      setDeviceName(dname);
      // Support pasting full QR JSON directly into code field
      if (code.startsWith('{')) {
        try {
          const parsed = JSON.parse(code);
          if (parsed.serverUrl) url = parsed.serverUrl;
          if (parsed.pairingCode) code = parsed.pairingCode;
        } catch {}
      }
      saveServerUrl(url);
      try {
        await pairWithServer({ serverUrl: url, pairingCode: code, deviceName: dname });
        const syncRes = await performFullBidirectionalSync(url);
        showToast(`Paired & synced! ${syncRes.message}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Pairing failed', 'err');
      }
    });

    container.querySelectorAll<HTMLButtonElement>('[data-res]').forEach((b) => {
      b.addEventListener('click', async () => {
        await resolveSyncConflict(b.dataset.res!, b.dataset.choice as 'keep_local' | 'keep_remote');
        showToast('Conflict resolved!', 'ok');
        await paint();
      });
    });
  };

  await paint();
}
