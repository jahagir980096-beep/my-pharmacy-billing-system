import { db, getOrCreateDeviceId } from '../db/database';
import { openBarcodeScannerModal } from '../services/barcodeScanner';
import { generateQrSvg } from '../services/pdfAndQr';
import { escHtml } from '../services/receiptRenderer';
import {
  fetchServerNetworkInfo,
  getDeviceName,
  getSavedServerUrl,
  isAutoSyncEnabled,
  pairWithServer,
  parseSyncQrData,
  performFullBidirectionalSync,
  resolveSyncConflict,
  saveServerUrl,
  setAutoSyncEnabled,
  setDeviceName,
  unpairDeviceOnServer,
  type NetworkInfoResponse,
} from '../services/syncService';
import { showToast, type AppContext } from './helpers';

export { isAutoSyncEnabled };

export async function renderSyncView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang } = ctx;
  const isNe = lang === 'ne';
  let serverInfo: NetworkInfoResponse | null = null;
  let serverReachable = false;
  let selectedIp = '';
  let qrMode: 'url' | 'json' = 'url';

  const copyText = async (val: string, label: string) => {
    try {
      await navigator.clipboard.writeText(val);
      showToast(`${label} copied!`, 'ok');
    } catch {
      showToast(`Could not copy ${label}`, 'err');
    }
  };

  const paint = async () => {
    const serverUrl = getSavedServerUrl();
    try {
      serverInfo = await fetchServerNetworkInfo(serverUrl, selectedIp || undefined);
      serverReachable = true;
      if (!selectedIp && serverInfo.primaryIp) {
        selectedIp = serverInfo.primaryIp;
      }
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
    const qrContent = serverInfo
      ? qrMode === 'url' && serverInfo.pairingUrl
        ? serverInfo.pairingUrl
        : serverInfo.qrPayload
      : '';

    const seenDeviceIds = new Set<string>();
    const serverDevices = (serverInfo?.pairedDevices || []).filter((d) => {
      if (seenDeviceIds.has(d.device_id)) return false;
      seenDeviceIds.add(d.device_id);
      return true;
    });
    const localOnlyDevices = devices.filter((d) => !seenDeviceIds.has(d.deviceId));

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <!-- Connection Status Banner -->
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
          <div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
              <h3 class="section-title">📶 ${isNe ? 'Wi-Fi SQLite डाटा सिङ्क (QR Pairing)' : 'Wi-Fi SQLite Data Sync (QR Pairing)'}</h3>
              <span class="status-pill ${serverReachable ? 'online' : 'offline'}">
                ${serverReachable ? '● SQLite LAN Online' : '● Offline Mode'}
              </span>
              ${
                serverReachable && typeof serverInfo?.recordsStored === 'number'
                  ? `<span class="badge badge-pink tabular-nums">SQLite: ${serverInfo.recordsStored} records</span>`
                  : ''
              }
            </div>
            <div style="font-size:12px;color:#64748b;margin-top:3px;">
              This Device: <strong class="mono">${escHtml(myDeviceId)}</strong> (${escHtml(myDeviceName)}) • Pending Queue: <strong>${pendingCount}</strong>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;cursor:pointer;">
              <input type="checkbox" id="sync-auto" ${autoSync ? 'checked' : ''} style="accent-color:#db2777;" />
              Auto Sync (Live + 10s)
            </label>
            <button type="button" id="btn-full-resync" class="btn btn-outline btn-sm" title="${isNe ? 'सबै डाटा फेरि मिलाउनुहोस्' : 'Push & Pull all SQLite records'}">
              🔁 Full Re-Sync
            </button>
            <button type="button" id="btn-manual-sync" class="btn btn-primary">
              🔄 ${isNe ? 'अहिले सिङ्क गर्नुहोस्' : 'Sync Now'}
            </button>
          </div>
        </div>

        <div class="grid grid-2">
          <!-- Main Server QR & Local IP Card -->
          <div class="card">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
              <h3 class="section-title">🖥 ${isNe ? 'Main PC (SQLite Server) — QR' : 'Main PC (SQLite Server) — QR Code'}</h3>
              ${
                serverInfo
                  ? `<div style="display:flex;gap:4px;">
                      <button type="button" class="btn btn-sm ${qrMode === 'url' ? 'btn-primary' : 'btn-soft'}" data-qrmode="url">Phone Camera</button>
                      <button type="button" class="btn btn-sm ${qrMode === 'json' ? 'btn-primary' : 'btn-soft'}" data-qrmode="json">App JSON</button>
                    </div>`
                  : ''
              }
            </div>
            ${
              serverInfo
                ? `
                <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
                  <div style="border:2px solid #fbcfe8;border-radius:14px;padding:8px;background:#fff;text-align:center;">
                    ${generateQrSvg(qrContent, 185)}
                    <div style="font-size:10px;color:#831843;font-weight:700;margin-top:4px;">
                      ${qrMode === 'url' ? (isNe ? 'मोबाइल क्यामेराबाट स्क्यान गर्नुहोस्' : 'Scan with Phone Camera or App') : 'JSON Pairing QR'}
                    </div>
                  </div>
                  <div style="flex:1;min-width:190px;display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
                    ${
                      serverInfo.ips.length > 1
                        ? `<div class="field">
                            <label>${isNe ? 'Wi-Fi IP छान्नुहोस्' : 'Select Network IP (Wi-Fi)'}</label>
                            <select id="srv-ip-sel" class="select mono">
                              ${serverInfo.ips
                                .map(
                                  (i) => `<option value="${escHtml(i.address)}" ${i.address === serverInfo!.primaryIp ? 'selected' : ''}>${escHtml(i.address)} (${escHtml(i.interface)})</option>`
                                )
                                .join('')}
                            </select>
                          </div>`
                        : ''
                    }
                    <div>
                      <strong>Server URL:</strong>
                      <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
                        <span class="mono" style="color:#be185d;font-weight:800;word-break:break-all;">${escHtml(serverInfo.serverUrl)}</span>
                        <button type="button" id="btn-copy-url" class="btn btn-soft btn-sm">Copy</button>
                      </div>
                    </div>
                    <div>
                      <strong>Pairing Code:</strong>
                      <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
                        <span class="badge badge-solid-pink mono" style="font-size:15px;padding:4px 10px;">${escHtml(serverInfo.pairingCode)}</span>
                        <button type="button" id="btn-copy-code" class="btn btn-soft btn-sm">Copy</button>
                      </div>
                    </div>
                    <div><strong>Host / ID:</strong> <span class="mono">${escHtml(serverInfo.hostname)} (${escHtml(serverInfo.serverDeviceId)})</span></div>
                    <div style="font-size:11px;color:#64748b;line-height:1.45;">
                      ${
                        isNe
                          ? 'PC र मोबाइल एउटै Wi-Fi मा जोड्नुहोस् → QR स्क्यान गर्नुहोस् → दुवैमा एउटै SQLite डाटा तुरुन्त सिङ्क हुन्छ।'
                          : 'Keep PC & Mobile on the same Wi-Fi → Scan QR with your phone camera (or Scan QR button) → Both share the exact same SQLite database automatically.'
                      }
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:6px;">
                      <button type="button" id="btn-rotate-code" class="btn btn-outline btn-sm">🔄 Rotate Code</button>
                    </div>
                  </div>
                </div>`
                : `
                <div class="card-pink" style="font-size:12.5px;color:#831843;line-height:1.5;">
                  <strong>Offline Mode Active</strong> — Main SQLite LAN Server at <span class="mono">${escHtml(serverUrl)}</span> is not reachable right now.
                  All billing, stock, and reports continue working 100% offline and will sync to SQLite automatically once connected to the same Wi-Fi.
                </div>`
            }
          </div>

          <!-- Client Device Pairing Form -->
          <div class="card">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
              <h3 class="section-title">📱 ${isNe ? 'मोबाइल / दोस्रो डिभाइस जोड्नुहोस्' : 'Pair Mobile / Client Device'}</h3>
              <button type="button" id="btn-scan-qr" class="btn btn-primary btn-sm">📷 ${isNe ? 'QR स्क्यान गर्नुहोस्' : 'Scan QR Code'}</button>
            </div>
            <form id="pair-form" class="grid" style="gap:9px;">
              <div class="field"><label>This Device Name</label><input id="pf-dname" class="input" value="${escHtml(myDeviceName)}" /></div>
              <div class="field"><label>Main PC SQLite Server URL</label><input id="pf-url" type="url" class="input mono" value="${escHtml(serverUrl)}" placeholder="http://192.168.1.50:8080" required /></div>
              <div class="field"><label>6-Digit Pairing Code (or paste QR URL/JSON)</label><input id="pf-code" class="input mono" placeholder="123456" required /></div>
              <button type="submit" class="btn btn-primary">🔗 ${isNe ? 'जोड्नुहोस् र SQLite डाटा सिङ्क गर्नुहोस्' : 'Pair Device & Sync SQLite Data'}</button>
            </form>
            <div style="font-size:11px;color:#64748b;margin-top:8px;line-height:1.45;">
              ${
                isNe
                  ? 'Android APK वा मोबाइल ब्राउजरबाट "Scan QR Code" थिच्नुहोस् — Server URL र Code आफैं भरिएर SQLite डाटा तुरुन्त सिङ्क हुन्छ।'
                  : 'Tap "Scan QR Code" on your Android APK or phone to auto-fill the Server URL and code and immediately sync the SQLite database.'
              }
            </div>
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
            <thead><tr><th>Device Name</th><th>Device ID</th><th>Role</th><th>IP / URL</th><th>Last Seen</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${
                serverDevices.length === 0 && localOnlyDevices.length === 0
                  ? `<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:20px;">No paired devices yet</td></tr>`
                  : [
                      ...serverDevices.map(
                        (d) => `<tr>
                          <td><strong>${escHtml(d.device_name)}</strong></td>
                          <td class="mono">${escHtml(d.device_id)}</td>
                          <td style="text-transform:uppercase;">${escHtml(d.role)}</td>
                          <td class="mono">${escHtml(d.ip_address)}</td>
                          <td class="tabular-nums">${escHtml(new Date(d.last_seen_at).toLocaleString())}</td>
                          <td><span class="badge badge-green">${escHtml(d.status)}</span></td>
                          <td><button type="button" class="btn btn-danger-soft btn-sm" data-unpair="${escHtml(d.device_id)}">Remove</button></td>
                        </tr>`
                      ),
                      ...localOnlyDevices.map(
                        (d) => `<tr>
                          <td><strong>${escHtml(d.deviceName)}</strong></td>
                          <td class="mono">${escHtml(d.deviceId)}</td>
                          <td style="text-transform:uppercase;">${escHtml(d.role)}</td>
                          <td class="mono">${escHtml(d.serverUrl)}</td>
                          <td class="tabular-nums">${d.lastSyncAt ? escHtml(new Date(d.lastSyncAt).toLocaleString()) : '—'}</td>
                          <td><span class="badge badge-pink">${escHtml(d.status)}</span></td>
                          <td>—</td>
                        </tr>`
                      ),
                    ].join('')
              }
            </tbody>
          </table>
        </div>

        <!-- Sync History -->
        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">SQLite Sync History & Duplicate Prevention Log</h3>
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
      const checked = (e.target as HTMLInputElement).checked;
      setAutoSyncEnabled(checked);
      showToast(checked ? 'Auto SQLite sync enabled' : 'Auto SQLite sync paused', 'ok');
    });

    container.querySelector('#btn-manual-sync')?.addEventListener('click', async () => {
      try {
        const res = await performFullBidirectionalSync(getSavedServerUrl());
        showToast(`SQLite sync complete! ${res.message}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Sync failed (Offline mode active)', 'err');
        await paint();
      }
    });

    container.querySelector('#btn-full-resync')?.addEventListener('click', async () => {
      try {
        const res = await performFullBidirectionalSync(getSavedServerUrl(), { fullScan: true });
        showToast(`Full SQLite re-sync complete! ${res.message}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Full re-sync failed', 'err');
        await paint();
      }
    });

    container.querySelectorAll<HTMLButtonElement>('[data-qrmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        qrMode = btn.dataset.qrmode === 'json' ? 'json' : 'url';
        void paint();
      });
    });

    container.querySelector('#srv-ip-sel')?.addEventListener('change', (e) => {
      selectedIp = (e.target as HTMLSelectElement).value;
      void paint();
    });

    container.querySelector('#btn-copy-url')?.addEventListener('click', () => {
      if (serverInfo) void copyText(serverInfo.serverUrl, 'Server URL');
    });
    container.querySelector('#btn-copy-code')?.addEventListener('click', () => {
      if (serverInfo) void copyText(serverInfo.pairingCode, 'Pairing Code');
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

    const pairAndSync = async (urlInput: string, codeInput: string, dname: string) => {
      let url = urlInput.trim();
      let code = codeInput.trim();
      const parsed = parseSyncQrData(code);
      if (parsed?.serverUrl) url = parsed.serverUrl;
      if (parsed?.pairingCode) code = parsed.pairingCode;
      if (!url || !code) {
        showToast(isNe ? 'Server URL र Pairing Code आवश्यक छ।' : 'Server URL and Pairing Code are required.', 'err');
        return;
      }
      setDeviceName(dname || getDeviceName());
      saveServerUrl(url);
      await pairWithServer({ serverUrl: url, pairingCode: code, deviceName: dname || getDeviceName() });
      const syncRes = await performFullBidirectionalSync(url, { fullScan: true });
      showToast(`Paired & synced SQLite! ${syncRes.message}`, 'ok');
      await paint();
    };

    container.querySelector('#btn-scan-qr')?.addEventListener('click', () => {
      openBarcodeScannerModal({
        lang,
        title: isNe ? 'Wi-Fi SQLite QR स्क्यानर' : 'Scan Wi-Fi SQLite QR Code',
        onDetected: async (raw) => {
          const parsed = parseSyncQrData(raw);
          const urlEl = container.querySelector('#pf-url') as HTMLInputElement | null;
          const codeEl = container.querySelector('#pf-code') as HTMLInputElement | null;
          const dnameEl = container.querySelector('#pf-dname') as HTMLInputElement | null;
          if (!parsed?.pairingCode) {
            showToast(
              isNe ? 'यो valid Pharmacy Sync QR होइन।' : 'Not a valid Pharmacy Sync QR code.',
              'err'
            );
            return;
          }
          const finalUrl = parsed.serverUrl || urlEl?.value || getSavedServerUrl();
          if (urlEl && parsed.serverUrl) urlEl.value = parsed.serverUrl;
          if (codeEl) codeEl.value = parsed.pairingCode;
          try {
            await pairAndSync(finalUrl, parsed.pairingCode, dnameEl?.value.trim() || getDeviceName());
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'QR Pairing failed', 'err');
          }
        },
      });
    });

    container.querySelector('#pair-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const dname = (container.querySelector('#pf-dname') as HTMLInputElement).value.trim();
      const url = (container.querySelector('#pf-url') as HTMLInputElement).value.trim();
      const code = (container.querySelector('#pf-code') as HTMLInputElement).value.trim();
      try {
        await pairAndSync(url, code, dname);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Pairing failed', 'err');
      }
    });

    container.querySelectorAll<HTMLButtonElement>('[data-unpair]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await unpairDeviceOnServer(b.dataset.unpair!, getSavedServerUrl());
          showToast('Device removed', 'ok');
          await paint();
        } catch {
          showToast('Could not remove device', 'err');
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-res]').forEach((b) => {
      b.addEventListener('click', async () => {
        await resolveSyncConflict(b.dataset.res!, b.dataset.choice as 'keep_local' | 'keep_remote');
        showToast('Conflict resolved & queued for SQLite sync!', 'ok');
        await paint();
      });
    });
  };

  await paint();
}
