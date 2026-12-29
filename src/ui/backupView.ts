import { db } from '../db/database';
import { escHtml } from '../services/receiptRenderer';
import {
  exportBackupBothExcelAndJson,
  exportBackupExcel,
  exportBackupJson,
  exportBackupZip,
  getRealtimeBackupStatus,
  inspectBackupBytes,
  restoreSelectedDatasets,
  saveRealtimeAutoBackup,
  setRealtimeAutoBackupEnabled,
  triggerFileDownload,
  unlockBackupFile,
  type BackupDatasetKey,
  type FullBackupPayload,
  type InspectedBackupFile,
} from '../services/zipAndExcel';
import { getTodayDualDate } from '../utils/bsCalendar';
import { showToast, type AppContext } from './helpers';

const DATASET_LABELS: Array<{ key: BackupDatasetKey; label: string }> = [
  { key: 'medicines', label: 'Medicine Data (औषधि डाटा)' },
  { key: 'batches', label: 'Stock / Batch Data (स्टक डाटा)' },
  { key: 'purchases', label: 'Purchase Data (खरिद डाटा)' },
  { key: 'invoices', label: 'Sales & Invoice History (बिक्री बिल)' },
  { key: 'customers', label: 'Customer Data (ग्राहक डाटा)' },
  { key: 'customerPayments', label: 'Customer Payments' },
  { key: 'suppliers', label: 'Supplier Data (सप्लायर डाटा)' },
  { key: 'supplierPayments', label: 'Supplier Payments' },
  { key: 'stockAdjustments', label: 'Stock Adjustments / Damages' },
  { key: 'shopSettings', label: 'Shop Settings (पसल सेटिङ)' },
  { key: 'users', label: 'User Accounts & Passwords (प्रयोगकर्ता)' },
  { key: 'loginHistory', label: 'Login History' },
  { key: 'calculatorHistory', label: 'Calculator History' },
  { key: 'syncDevices', label: 'Paired Wi-Fi Devices' },
  { key: 'syncHistory', label: 'Sync History' },
  { key: 'auditLogs', label: 'Audit History (Merge Only — Protected)' },
];

export async function renderBackupView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user, settings } = ctx;
  const today = getTodayDualDate();
  let backupNameInput = `${(settings.pharmacyName || 'Pharmacy').replace(/\s+/g, '_')}_${today.bs.replace(/\//g, '-')}`;
  let backupPasswordInput = '';
  let inspectedBackup: InspectedBackupFile | null = null;
  let parsedRestore: FullBackupPayload | null = null;
  let restoreFilename = '';

  const paint = async () => {
    const [snapshots, rtStatus] = await Promise.all([
      db.getAll('backupSnapshots').then((list) => list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      getRealtimeBackupStatus(),
    ]);

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <!-- Real-Time Auto Backup & Auto-Restore Card -->
        <div class="card-pink" style="border:1.5px solid #f472b6;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;">
            <div>
              <h3 class="section-title" style="color:#831843;">⚡ ${
                lang === 'ne'
                  ? 'रियल-टाइम अटो ब्याकअप (Excel + JSON) र Auto-Restore'
                  : 'Real-Time Auto Backup (Excel + JSON) & Auto-Restore on Open'
              }</h3>
              <div style="font-size:12px;color:#500724;margin-top:2px;">
                ${
                  lang === 'ne'
                    ? 'हरेक परिवर्तनमा Excel (.xlsx) र JSON (.json) दुवै स्वचालित सेभ हुन्छ। एप खुल्दा डाटा खाली भएमा रियल-टाइम ब्याकअप आफैं रिस्टोर हुन्छ।'
                    : 'Every change automatically saves BOTH Excel (.xlsx) and JSON (.json). When the app opens with empty storage, the latest backup auto-restores immediately.'
                }
              </div>
            </div>
            <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;color:#500724;background:#fff;padding:6px 12px;border-radius:10px;border:1px solid #fbcfe8;">
              <input type="checkbox" id="bk-rt-toggle" ${rtStatus.enabled ? 'checked' : ''} style="width:16px;height:16px;accent-color:#db2777;" />
              ${rtStatus.enabled ? (lang === 'ne' ? 'चालु (ON)' : 'Auto ON') : lang === 'ne' ? 'बन्द (OFF)' : 'Auto OFF'}
            </label>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;font-size:11.5px;color:#64748b;">
            <div>
              ${
                rtStatus.lastSavedAt
                  ? `<strong style="color:#047857;">✓ ${lang === 'ne' ? 'पछिल्लो सेभ:' : 'Last auto-saved:'}</strong> ${escHtml(
                      rtStatus.dateBs || rtStatus.dateAd
                    )} • ${escHtml(new Date(rtStatus.lastSavedAt).toLocaleString())}`
                  : lang === 'ne'
                  ? 'अहिलेसम्म रियल-टाइम ब्याकअप बनेको छैन।'
                  : 'No real-time backup saved yet.'
              }
              ${
                rtStatus.hasServerBackup
                  ? ` <span class="badge badge-green">Server JSON${rtStatus.hasServerExcel ? ' + XLSX' : ''}</span>`
                  : rtStatus.hasLocalSnapshot
                  ? ` <span class="badge badge-pink">Browser Snapshot</span>`
                  : ''
              }
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <button type="button" id="bk-rt-now" class="btn btn-primary btn-sm">⚡ ${lang === 'ne' ? 'अहिले सेभ गर्नुहोस्' : 'Sync Backup Now'}</button>
              ${
                rtStatus.hasServerBackup
                  ? `<a href="/api/backup/realtime/download?type=json" class="btn btn-soft btn-sm" style="text-decoration:none;">⬇ JSON</a>`
                  : ''
              }
              ${
                rtStatus.hasServerExcel
                  ? `<a href="/api/backup/realtime/download?type=xlsx" class="btn btn-outline btn-sm" style="text-decoration:none;">⬇ Excel</a>`
                  : ''
              }
            </div>
          </div>
        </div>

        <!-- Export Backup Card -->
        <div class="card">
          <h3 class="section-title" style="margin-bottom:6px;">💾 ${lang === 'ne' ? 'पूर्ण डाटाबेस ब्याकअप (नाम र पासवर्ड सहित)' : 'Full Database Backup (Excel + JSON + ZIP)'}</h3>
          <p style="font-size:12px;color:#64748b;margin:0 0 12px;">
            ${
              lang === 'ne'
                ? 'ब्याकअप नाम र पासवर्ड राख्नुहोस्। एकै क्लिकमा Excel (.xlsx) र JSON (.json) दुवै डाउनलोड गर्न वा सुरक्षित ZIP बनाउन सक्नुहुन्छ।'
                : 'Enter a Backup Name and Password. Download BOTH restorable Excel (.xlsx) and JSON (.json) backups together in one click, or export an encrypted ZIP.'
            }
          </p>

          <div class="card-pink grid grid-2" style="margin-bottom:12px;">
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप नाम (Backup Name) *' : 'Backup Name *'}</label>
              <input type="text" id="bk-name" class="input" value="${escHtml(backupNameInput)}" placeholder="e.g. Himalayan_Backup_2083" required />
            </div>
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड (Password) * (min 4)' : 'Backup Password * (min 4 chars)'}</label>
              <input type="password" id="bk-pass" class="input" value="${escHtml(backupPasswordInput)}" minlength="4" placeholder="••••••••" required />
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            <button type="button" id="bk-both" class="btn btn-primary">⚡ ${lang === 'ne' ? 'Excel + JSON दुवै डाउनलोड' : 'Download Both (Excel + JSON)'}</button>
            <button type="button" id="bk-zip" class="btn btn-soft">🔒 ${lang === 'ne' ? 'सुरक्षित ZIP (.zip)' : 'Protected ZIP (.zip)'}</button>
            <button type="button" id="bk-json" class="btn btn-soft">📄 ${lang === 'ne' ? 'JSON ब्याकअप (.json)' : 'JSON Backup (.json)'}</button>
            <button type="button" id="bk-xlsx" class="btn btn-outline">📊 ${lang === 'ne' ? 'Excel ब्याकअप (.xlsx)' : 'Excel Backup (.xlsx)'}</button>
          </div>
        </div>

        <!-- Selective Restore Card -->
        <div class="card">
          <h3 class="section-title" style="margin-bottom:6px;">♻ ${lang === 'ne' ? 'डाटा रिस्टोर (ZIP / JSON / Excel)' : 'Restore Data (.zip / .json / .xlsx)'}</h3>
          <p style="font-size:12px;color:#64748b;margin:0 0 12px;">
            ${
              lang === 'ne'
                ? 'ब्याकअप फाइल (.zip, .json वा .xlsx) छान्नुहोस् र उही पूरा डाटा रिस्टोर गर्नुहोस्। Restore गर्नुअघि सिस्टमले स्वचालित सुरक्षा ब्याकअप बनाउँछ।'
                : 'Select your .zip, .json, or .xlsx backup file to restore the exact same data (including accounts, passwords, medicines, stock & bills). An automatic pre-restore snapshot is saved first.'
            }
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px;">
            <input type="file" id="bk-file" accept=".zip,.json,.xlsx" class="input" style="max-width:340px;padding:6px;" />
            ${restoreFilename ? `<span class="badge badge-green">Loaded: ${escHtml(restoreFilename)}</span>` : ''}
          </div>

          ${
            inspectedBackup && !parsedRestore && inspectedBackup.isProtected
              ? `
              <div class="card-pink grid" style="gap:10px;max-width:480px;">
                <div>
                  <div style="font-size:13px;font-weight:800;color:#831843;">
                    🔒 ${escHtml(inspectedBackup.backupName)}
                  </div>
                  <div style="font-size:11.5px;color:#64748b;">
                    ${escHtml(inspectedBackup.dateBs || '—')} BS / ${escHtml(inspectedBackup.dateAd || '—')} AD
                  </div>
                </div>
                <div class="field">
                  <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड राख्नुहोस्' : 'Enter Backup Password'}</label>
                  <input type="password" id="bk-unlock-pass" class="input" placeholder="••••••••" />
                </div>
                <div id="bk-unlock-err" style="display:none;color:#be123c;font-size:12px;font-weight:700;"></div>
                <div>
                  <button type="button" id="bk-unlock-btn" class="btn btn-primary">🔓 ${lang === 'ne' ? 'ब्याकअप अनलक गर्नुहोस्' : 'Unlock & Verify Backup'}</button>
                </div>
              </div>`
              : ''
          }

          ${
            parsedRestore
              ? `
              <div class="card-pink">
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                  <div style="font-size:12.5px;font-weight:800;color:#831843;">
                    ✓ ${escHtml(parsedRestore.backupName || inspectedBackup?.backupName || restoreFilename)} (${escHtml(parsedRestore.dateBs)} BS / ${escHtml(parsedRestore.dateAd)} AD)
                  </div>
                  <button type="button" id="bk-select-all" class="btn btn-soft btn-sm">${lang === 'ne' ? 'सबै छान्नुहोस्' : 'Select All'}</button>
                </div>
                <div class="grid grid-3" style="gap:7px;margin-bottom:12px;">
                  ${DATASET_LABELS.map((d) => {
                    const cnt = Array.isArray(parsedRestore?.datasets?.[d.key]) ? parsedRestore!.datasets[d.key].length : 0;
                    return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;background:#fff;padding:7px 9px;border-radius:10px;border:1px solid #fbcfe8;">
                      <input type="checkbox" class="res-cb" value="${d.key}" checked style="accent-color:#db2777;" />
                      <span>${escHtml(d.label)} <strong>(${cnt})</strong></span>
                    </label>`;
                  }).join('')}
                </div>
                <button type="button" id="bk-run-restore" class="btn btn-primary">✓ Create Safety Backup & Restore Selected Data</button>
              </div>`
              : ''
          }
        </div>

        <!-- Local Snapshots (including Auto Pre-Restore backups) -->
        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">Local Safety Snapshots & Pre-Restore Backups (${snapshots.length})</h3>
          <table class="data-table">
            <thead><tr><th>Backup Name / Label</th><th>Type</th><th>BS Date / Time</th><th>Size</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody>
              ${
                snapshots.length === 0
                  ? `<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:20px;">No local snapshots yet</td></tr>`
                  : snapshots
                      .map(
                        (s) => `<tr>
                          <td><strong>${escHtml(s.label)}</strong></td>
                          <td><span class="badge ${s.reason === 'pre_restore' ? 'badge-amber' : 'badge-pink'}">${escHtml(s.reason.toUpperCase())}</span></td>
                          <td class="tabular-nums">${escHtml(s.dateBs)} BS • ${escHtml(new Date(s.createdAt).toLocaleTimeString())}</td>
                          <td class="tabular-nums">${(s.sizeBytes / 1024).toFixed(1)} KB</td>
                          <td style="text-align:right;">
                            <button type="button" class="btn btn-soft btn-sm" data-dlsnap="${s.id}">Download JSON</button>
                          </td>
                        </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>`;

    const nameEl = container.querySelector<HTMLInputElement>('#bk-name');
    const passEl = container.querySelector<HTMLInputElement>('#bk-pass');
    nameEl?.addEventListener('input', () => {
      backupNameInput = nameEl.value;
    });
    passEl?.addEventListener('input', () => {
      backupPasswordInput = passEl.value;
    });

    const validateCreds = (): { backupName: string; password: string } | null => {
      const backupName = (nameEl?.value || '').trim();
      const password = passEl?.value || '';
      if (!backupName) {
        showToast(lang === 'ne' ? 'कृपया ब्याकअप नाम राख्नुहोस्।' : 'Please enter a backup name.', 'err');
        nameEl?.focus();
        return null;
      }
      if (!password || password.length < 4) {
        showToast(
          lang === 'ne' ? 'ब्याकअप पासवर्ड कम्तीमा ४ अक्षरको राख्नुहोस्।' : 'Backup password must be at least 4 characters.',
          'err'
        );
        passEl?.focus();
        return null;
      }
      return { backupName, password };
    };

    container.querySelector<HTMLInputElement>('#bk-rt-toggle')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      setRealtimeAutoBackupEnabled(checked);
      showToast(
        checked
          ? lang === 'ne'
            ? 'रियल-टाइम अटो ब्याकअप चालु भयो!'
            : 'Real-time auto backup enabled!'
          : lang === 'ne'
          ? 'रियल-टाइम अटो ब्याकअप बन्द भयो।'
          : 'Real-time auto backup disabled.',
        'ok'
      );
      void paint();
    });

    container.querySelector('#bk-rt-now')?.addEventListener('click', async () => {
      const ok = await saveRealtimeAutoBackup('manual');
      if (ok) {
        showToast(
          lang === 'ne' ? 'Excel + JSON रियल-टाइम ब्याकअप सेभ भयो!' : 'Real-time JSON + Excel backup saved!',
          'ok'
        );
      } else {
        showToast(lang === 'ne' ? 'ब्याकअप गर्न डाटा छैन।' : 'No data to back up yet.', 'warn');
      }
      await paint();
    });

    container.querySelector('#bk-both')?.addEventListener('click', async () => {
      const backupName = (nameEl?.value || '').trim() || `Backup_${today.ad}`;
      const password = passEl?.value || '';
      if (password && password.length < 4) {
        showToast(
          lang === 'ne' ? 'ब्याकअप पासवर्ड कम्तीमा ४ अक्षरको राख्नुहोस्।' : 'Backup password must be at least 4 characters.',
          'err'
        );
        passEl?.focus();
        return;
      }
      try {
        const res = await exportBackupBothExcelAndJson(user, { backupName, password: password || undefined });
        showToast(`Downloaded BOTH: ${res.jsonFile} & ${res.excelFile}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Dual backup failed', 'err');
      }
    });

    container.querySelector('#bk-zip')?.addEventListener('click', async () => {
      const creds = validateCreds();
      if (!creds) return;
      try {
        const name = await exportBackupZip(user, creds);
        showToast(`Protected ZIP Backup downloaded: ${name}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'ZIP backup failed', 'err');
      }
    });
    container.querySelector('#bk-json')?.addEventListener('click', async () => {
      const creds = validateCreds();
      if (!creds) return;
      try {
        const name = await exportBackupJson(user, creds);
        showToast(`Protected JSON Backup downloaded: ${name}`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'JSON backup failed', 'err');
      }
    });
    container.querySelector('#bk-xlsx')?.addEventListener('click', async () => {
      const backupName = (nameEl?.value || '').trim();
      const name = await exportBackupExcel(user, { backupName });
      showToast(`Restorable Excel Backup downloaded: ${name}`, 'ok');
    });

    container.querySelector('#bk-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        inspectedBackup = await inspectBackupBytes(file.name, buf);
        restoreFilename = file.name;
        parsedRestore = inspectedBackup.isProtected ? null : inspectedBackup.payload;
        if (inspectedBackup.isProtected) {
          showToast(
            lang === 'ne'
              ? `"${inspectedBackup.backupName}" पासवर्ड सुरक्षित छ। अनलक गर्न पासवर्ड राख्नुहोस्।`
              : `"${inspectedBackup.backupName}" is password-protected. Enter password to unlock.`,
            'ok'
          );
        } else {
          showToast(`Backup "${inspectedBackup.backupName}" verified! Choose datasets to restore.`, 'ok');
        }
        await paint();
      } catch (err) {
        inspectedBackup = null;
        parsedRestore = null;
        showToast(err instanceof Error ? err.message : 'Invalid backup file', 'err');
      }
    });

    container.querySelector('#bk-unlock-btn')?.addEventListener('click', async () => {
      if (!inspectedBackup) return;
      const errBox = container.querySelector('#bk-unlock-err') as HTMLElement;
      errBox.style.display = 'none';
      const pwd = (container.querySelector('#bk-unlock-pass') as HTMLInputElement)?.value || '';
      try {
        parsedRestore = await unlockBackupFile(inspectedBackup, pwd);
        showToast(lang === 'ne' ? 'ब्याकअप अनलक भयो!' : 'Backup unlocked and verified!', 'ok');
        await paint();
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : 'Wrong password';
        errBox.style.display = 'block';
      }
    });

    container.querySelector('#bk-select-all')?.addEventListener('click', () => {
      container.querySelectorAll<HTMLInputElement>('.res-cb').forEach((cb) => {
        cb.checked = true;
      });
    });

    container.querySelector('#bk-run-restore')?.addEventListener('click', async () => {
      if (!parsedRestore) return;
      const selected: BackupDatasetKey[] = [];
      container.querySelectorAll<HTMLInputElement>('.res-cb:checked').forEach((cb) => {
        selected.push(cb.value as BackupDatasetKey);
      });
      if (!selected.length) {
        showToast('Select at least one dataset to restore', 'err');
        return;
      }
      try {
        const res = await restoreSelectedDatasets({ payload: parsedRestore, selectedKeys: selected, user });
        inspectedBackup = null;
        parsedRestore = null;
        restoreFilename = '';
        await ctx.refreshSettings();
        showToast(`Restore successful! Exact same data restored (safety snapshot: ${res.preRestoreSnapshotId}).`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Restore failed', 'err');
      }
    });

    container.querySelectorAll<HTMLButtonElement>('[data-dlsnap]').forEach((b) => {
      b.addEventListener('click', () => {
        const snap = snapshots.find((s) => s.id === b.dataset.dlsnap);
        if (!snap) return;
        triggerFileDownload(new Blob([snap.dataJson], { type: 'application/json' }), `${snap.id}.json`);
      });
    });
  };

  await paint();
}
