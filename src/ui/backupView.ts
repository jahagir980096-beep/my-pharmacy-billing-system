import { db } from '../db/database';
import { escHtml } from '../services/receiptRenderer';
import {
  base64ToUint8,
  exportBackupBothExcelAndJson,
  exportBackupExcel,
  exportBackupJson,
  exportBackupZip,
  fetchBackupFileFromFolder,
  getBackupFolderInfo,
  getRealtimeBackupStatus,
  inspectBackupBytes,
  restoreSelectedDatasets,
  saveRealtimeAutoBackup,
  setBackupFolderPath,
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

  const desktopApi = typeof window !== 'undefined' && window.pharmacyDesktop?.isDesktop ? window.pharmacyDesktop : undefined;

  const paint = async () => {
    const [snapshots, rtStatus, folderInfo] = await Promise.all([
      db.getAll('backupSnapshots').then((list) => list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      getRealtimeBackupStatus(),
      getBackupFolderInfo(),
    ]);

    const activeDirLabel = folderInfo.activeDir || '';

    const loadBackupBytesForRestore = async (fileName: string, bytes: Uint8Array) => {
      try {
        inspectedBackup = await inspectBackupBytes(fileName, bytes);
        restoreFilename = fileName;
        parsedRestore = inspectedBackup.isProtected ? null : inspectedBackup.payload;
        if (inspectedBackup.isProtected) {
          showToast(
            lang === 'ne'
              ? `"${inspectedBackup.backupName}" पासवर्ड सुरक्षित छ। अनलक गर्न पासवर्ड राख्नुहोस्।`
              : `"${inspectedBackup.backupName}" is password-protected. Enter password to unlock.`,
            'ok'
          );
        } else {
          showToast(`Backup "${inspectedBackup.backupName}" verified! Choose datasets & click Restore below.`, 'ok');
        }
        await paint();
      } catch (err) {
        inspectedBackup = null;
        parsedRestore = null;
        showToast(err instanceof Error ? err.message : 'Invalid backup file', 'err');
      }
    };

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <!-- Real-Time Auto Backup + Custom Backup Folder Location Card -->
        <div class="card-pink" style="border:1.5px solid #f472b6;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
            <div>
              <h3 class="section-title" style="color:#831843;">⚡ ${
                lang === 'ne'
                  ? 'रियल-टाइम अटो ब्याकअप (Excel + JSON) र ब्याकअप फोल्डर'
                  : 'Real-Time Auto Backup (Excel + JSON) & Backup Folder Location'
              }</h3>
              <div style="font-size:12px;color:#500724;margin-top:2px;">
                ${
                  lang === 'ne'
                    ? 'हरेक परिवर्तनमा Excel (.xlsx) र JSON (.json) दुवै तलको फोल्डरमा आफैं सेभ हुन्छ। एप खुल्दा डाटा खाली भएमा स्वचालित रिस्टोर हुन्छ।'
                    : 'Every change automatically saves BOTH Excel (.xlsx) & JSON (.json) right into your chosen Backup Folder below!'
                }
              </div>
            </div>
            <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;color:#500724;background:#fff;padding:6px 12px;border-radius:10px;border:1px solid #fbcfe8;">
              <input type="checkbox" id="bk-rt-toggle" ${rtStatus.enabled ? 'checked' : ''} style="width:16px;height:16px;accent-color:#db2777;" />
              ${rtStatus.enabled ? (lang === 'ne' ? 'चालु (ON)' : 'Auto ON') : lang === 'ne' ? 'बन्द (OFF)' : 'Auto OFF'}
            </label>
          </div>

          ${
            folderInfo.supported
              ? `
              <!-- Exact Backup Folder Path + Select Folder / Open Folder Controls -->
              <div style="background:#fff;border:1.5px solid #fbcfe8;border-radius:12px;padding:10px 12px;margin-bottom:10px;display:grid;gap:8px;">
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:11px;font-weight:800;color:#831843;margin-bottom:3px;">
                      📁 ${lang === 'ne' ? 'ब्याकअप सेभ हुने फोल्डर (Backup Save Folder):' : 'बैकअप कहाँ सेव हो रहा है (Backup Save Folder):'}
                      ${
                        folderInfo.customDir
                          ? `<span class="badge badge-green" style="margin-left:6px;">✓ Custom Folder Active</span>`
                          : `<span class="badge badge-pink" style="margin-left:6px;">Default Folder</span>`
                      }
                    </div>
                    <div class="mono" style="font-size:12px;font-weight:800;color:#0f172a;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 10px;word-break:break-all;">
                      ${escHtml(activeDirLabel)}
                    </div>
                  </div>
                  <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                    <button type="button" id="bk-choose-folder" class="btn btn-primary btn-sm">
                      📁 ${lang === 'ne' ? 'फोल्डर छान्नुहोस् (Change Folder)' : 'Select Backup Folder'}
                    </button>
                    ${
                      desktopApi?.openBackupFolder
                        ? `<button type="button" id="bk-open-folder" class="btn btn-soft btn-sm">📂 ${lang === 'ne' ? 'फोल्डर खोल्नुहोस्' : 'Open Folder'}</button>`
                        : ''
                    }
                    ${
                      folderInfo.customDir
                        ? `<button type="button" id="bk-reset-folder" class="btn btn-outline btn-sm" title="Reset to default folder">Reset</button>`
                        : ''
                    }
                  </div>
                </div>
                ${
                  !desktopApi?.chooseBackupFolder
                    ? `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                        <input type="text" id="bk-manual-folder" class="input mono" style="flex:1;min-width:220px;padding:5px 8px;font-size:11.5px;" value="${escHtml(activeDirLabel)}" placeholder="e.g. D:\\parmary" />
                        <button type="button" id="bk-apply-folder" class="btn btn-soft btn-sm">Save Folder Path</button>
                      </div>`
                    : ''
                }
              </div>`
              : ''
          }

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
                  ? ` <span class="badge badge-green">Disk JSON${rtStatus.hasServerExcel ? ' + XLSX' : ''}</span>`
                  : rtStatus.hasLocalSnapshot
                  ? ` <span class="badge badge-pink">Browser Snapshot</span>`
                  : ''
              }
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <button type="button" id="bk-rt-now" class="btn btn-primary btn-sm">⚡ ${lang === 'ne' ? 'अहिले सेभ गर्नुहोस्' : 'Save Backup Now'}</button>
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
              folderInfo.supported && activeDirLabel
                ? `नीचे किसी भी बटन पर क्लिक करने पर फाइल सीधे आपके फोल्डर <strong class="mono">${escHtml(activeDirLabel)}</strong> में सेव होगी।`
                : lang === 'ne'
                ? 'ब्याकअप नाम र पासवर्ड राख्नुहोस्। एकै क्लिकमा Excel (.xlsx) र JSON (.json) दुवै डाउनलोड गर्न वा सुरक्षित ZIP बनाउन सक्नुहुन्छ।'
                : 'Enter a Backup Name and Password. Save BOTH restorable Excel (.xlsx) and JSON (.json) backups together in one click, or export an encrypted ZIP.'
            }
          </p>

          <div class="card-pink grid grid-2" style="margin-bottom:12px;">
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप नाम (Backup Name) *' : 'Backup Name *'}</label>
              <input type="text" id="bk-name" class="input" value="${escHtml(backupNameInput)}" placeholder="e.g. Pharmacy_Backup_2083" required />
            </div>
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड (Password) * (min 4)' : 'Backup Password (min 4 chars for protected ZIP/JSON)'}</label>
              <input type="password" id="bk-pass" class="input" value="${escHtml(backupPasswordInput)}" minlength="4" placeholder="••••••••" />
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            <button type="button" id="bk-both" class="btn btn-primary">⚡ ${lang === 'ne' ? 'Excel + JSON दुवै सेभ गर्नुहोस्' : 'Save Both (Excel + JSON)'}</button>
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
                ? 'तलको फोल्डर सूचीबाट सिधै 1-Click मा फाइल छान्नुहोस् वा कम्प्युटरको कुनै पनि .zip, .json, .xlsx फाइल खोलेर पूरा डाटा रिस्टोर गर्नुहोस्।'
                : 'नीचे आपके बैकअप फोल्डर की फाइलों से सीधे 1-Click में Restore करें, या कंप्यूटर से कोई भी .json / .xlsx / .zip बैकअप फाइल चुनें।'
            }
          </p>

          ${
            folderInfo.supported
              ? `
              <div style="margin-bottom:12px;border:1px solid #fbcfe8;border-radius:12px;overflow:hidden;">
                <div style="background:#fff5f8;padding:7px 10px;font-size:11.5px;font-weight:800;color:#831843;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <span>📂 Saved Backup Files in <span class="mono">${escHtml(activeDirLabel)}</span> (${folderInfo.files.length})</span>
                  <button type="button" id="bk-refresh-files" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:11px;">↻ Refresh</button>
                </div>
                <div class="table-wrap" style="max-height:200px;overflow-y:auto;">
                  <table class="data-table">
                    <thead><tr><th>Backup File Name</th><th>Type</th><th>Updated</th><th>Size</th><th style="text-align:right;">Action</th></tr></thead>
                    <tbody>
                      ${
                        folderInfo.files.length === 0
                          ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:16px;font-size:12px;">इस फोल्डर में अभी कोई फाइल नहीं है — ऊपर <strong>"⚡ Save Backup Now"</strong> या <strong>"Save Both (Excel + JSON)"</strong> पर क्लिक करें।</td></tr>`
                          : folderInfo.files
                              .map(
                                (f) => `<tr>
                                  <td class="mono" style="font-weight:800;font-size:11.5px;color:#0f172a;">${escHtml(f.name)}</td>
                                  <td><span class="badge ${f.ext === 'xlsx' ? 'badge-green' : f.ext === 'zip' ? 'badge-amber' : 'badge-pink'}">${escHtml(f.ext.toUpperCase())}</span></td>
                                  <td class="tabular-nums" style="font-size:11px;color:#475569;">${escHtml(new Date(f.modifiedAt).toLocaleString())}</td>
                                  <td class="tabular-nums" style="font-size:11px;">${(f.sizeBytes / 1024).toFixed(1)} KB</td>
                                  <td style="text-align:right;white-space:nowrap;">
                                    <button type="button" class="btn btn-primary btn-sm" style="padding:3px 9px;font-size:11px;" data-folder-restore="${escHtml(f.name)}">♻ Restore</button>
                                  </td>
                                </tr>`
                              )
                              .join('')
                      }
                    </tbody>
                  </table>
                </div>
              </div>`
              : ''
          }

          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px;">
            ${
              desktopApi?.pickRestoreFile
                ? `<button type="button" id="bk-pick-file-desktop" class="btn btn-soft">📂 ${lang === 'ne' ? 'कम्प्युटरबाट ब्याकअप फाइल छान्नुहोस् (.json / .xlsx / .zip)' : 'Browse Backup File from PC (.json / .xlsx / .zip)'}</button>`
                : `<input type="file" id="bk-file" accept=".zip,.json,.xlsx,application/json,application/zip" class="input" style="max-width:360px;padding:6px;" />`
            }
            ${restoreFilename ? `<span class="badge badge-green">✓ Loaded: ${escHtml(restoreFilename)}</span>` : ''}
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
                          <td style="text-align:right;white-space:nowrap;">
                            <button type="button" class="btn btn-soft btn-sm" data-restsnap="${s.id}">♻ Restore</button>
                            <button type="button" class="btn btn-outline btn-sm" data-dlsnap="${s.id}">Download</button>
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

    const applyNewBackupFolder = async (folderPath: string) => {
      const res = await setBackupFolderPath(folderPath);
      if (!res.ok) {
        showToast(res.error || 'Could not save backup folder', 'err');
        return;
      }
      // Immediately write fresh JSON + Excel backup right into the selected folder!
      await saveRealtimeAutoBackup('manual');
      showToast(
        res.customDir
          ? `✓ Backup folder set: ${res.customDir} — Auto-backup saved inside!`
          : 'Reset to default backup folder.',
        'ok'
      );
      await paint();
    };

    container.querySelector('#bk-choose-folder')?.addEventListener('click', async () => {
      if (desktopApi?.chooseBackupFolder) {
        const picked = await desktopApi.chooseBackupFolder(activeDirLabel);
        if (picked.canceled || !picked.folderPath) return;
        await applyNewBackupFolder(picked.folderPath);
      } else {
        const inp = container.querySelector<HTMLInputElement>('#bk-manual-folder');
        inp?.focus();
        inp?.select();
      }
    });

    container.querySelector('#bk-apply-folder')?.addEventListener('click', async () => {
      const inp = container.querySelector<HTMLInputElement>('#bk-manual-folder');
      const val = (inp?.value || '').trim();
      await applyNewBackupFolder(val);
    });

    container.querySelector('#bk-reset-folder')?.addEventListener('click', async () => {
      await applyNewBackupFolder('');
    });

    container.querySelector('#bk-open-folder')?.addEventListener('click', async () => {
      if (!desktopApi?.openBackupFolder) return;
      const res = await desktopApi.openBackupFolder(activeDirLabel);
      if (!res.ok) {
        showToast(res.error || 'Could not open folder', 'err');
      }
    });

    container.querySelector('#bk-refresh-files')?.addEventListener('click', () => {
      void paint();
    });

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
          activeDirLabel
            ? `✓ Excel + JSON backup saved in ${activeDirLabel}`
            : 'Real-time JSON + Excel backup saved!',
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
        showToast(
          activeDirLabel
            ? `✓ Saved BOTH in ${activeDirLabel}: ${res.jsonFile} & ${res.excelFile}`
            : `Downloaded BOTH: ${res.jsonFile} & ${res.excelFile}`,
          'ok'
        );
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
        showToast(
          activeDirLabel ? `✓ Saved ZIP in ${activeDirLabel}: ${name}` : `Protected ZIP Backup downloaded: ${name}`,
          'ok'
        );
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
        showToast(
          activeDirLabel ? `✓ Saved JSON in ${activeDirLabel}: ${name}` : `Protected JSON Backup downloaded: ${name}`,
          'ok'
        );
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'JSON backup failed', 'err');
      }
    });

    container.querySelector('#bk-xlsx')?.addEventListener('click', async () => {
      const backupName = (nameEl?.value || '').trim();
      const name = await exportBackupExcel(user, { backupName });
      showToast(
        activeDirLabel ? `✓ Saved Excel in ${activeDirLabel}: ${name}` : `Restorable Excel Backup downloaded: ${name}`,
        'ok'
      );
      await paint();
    });

    // 1-Click Restore from files listed in the Backup Folder
    container.querySelectorAll<HTMLButtonElement>('[data-folder-restore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fileName = btn.dataset.folderRestore!;
        try {
          const bytes = await fetchBackupFileFromFolder(fileName);
          await loadBackupBytesForRestore(fileName, bytes);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not open backup file', 'err');
        }
      });
    });

    // Native Desktop Restore File Picker (opens directly in active Backup Folder, All Files supported)
    container.querySelector('#bk-pick-file-desktop')?.addEventListener('click', async () => {
      if (!desktopApi?.pickRestoreFile) return;
      const res = await desktopApi.pickRestoreFile(activeDirLabel);
      if (res.canceled || !res.fileName || !res.base64Data) return;
      await loadBackupBytesForRestore(res.fileName, base64ToUint8(res.base64Data));
    });

    // Web / Mobile file input fallback
    container.querySelector('#bk-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const buf = new Uint8Array(await file.arrayBuffer());
      await loadBackupBytesForRestore(file.name, buf);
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

    container.querySelectorAll<HTMLButtonElement>('[data-restsnap]').forEach((b) => {
      b.addEventListener('click', async () => {
        const snap = snapshots.find((s) => s.id === b.dataset.restsnap);
        if (!snap) return;
        const bytes = new TextEncoder().encode(snap.dataJson);
        await loadBackupBytesForRestore(`${snap.label}.json`, bytes);
      });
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
