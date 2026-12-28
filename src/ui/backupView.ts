import { db } from '../db/database';
import { escHtml } from '../services/receiptRenderer';
import {
  exportBackupExcel,
  exportBackupJson,
  exportBackupZip,
  parseBackupBytes,
  restoreSelectedDatasets,
  triggerFileDownload,
  type BackupDatasetKey,
  type FullBackupPayload,
} from '../services/zipAndExcel';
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
  { key: 'users', label: 'User Accounts (प्रयोगकर्ता)' },
  { key: 'loginHistory', label: 'Login History' },
  { key: 'auditLogs', label: 'Audit History (Merge Only — Protected)' },
];

export async function renderBackupView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user } = ctx;
  let parsedRestore: FullBackupPayload | null = null;
  let restoreFilename = '';

  const paint = async () => {
    const snapshots = (await db.getAll('backupSnapshots')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <!-- Export Backup Card -->
        <div class="card">
          <h3 class="section-title" style="margin-bottom:6px;">💾 ${lang === 'ne' ? 'पूर्ण डाटाबेस ब्याकअप (Excel / JSON / ZIP)' : 'Full Database Backup (Excel / JSON / ZIP)'}</h3>
          <p style="font-size:12px;color:#64748b;margin:0 0 12px;">
            ${
              lang === 'ne'
                ? 'ZIP ब्याकअप भित्र Medicine, Stock, Purchase, Sales, Invoice History, Customer, Supplier, Shop Settings, User, Audit History र Database Backup सुरक्षित रूपमा राखिन्छ।'
                : 'ZIP backup packages Medicines, Stock Batches, Purchases, Sales/Invoices, Customers, Suppliers, Shop Settings, Users, Audit History, and Full Database Snapshot inside a real .zip archive.'
            }
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            <button type="button" id="bk-zip" class="btn btn-primary">🗜 Download Full ZIP Backup (.zip)</button>
            <button type="button" id="bk-xlsx" class="btn btn-soft">📊 Download Excel Backup (.xlsx)</button>
            <button type="button" id="bk-json" class="btn btn-outline">📄 Download JSON Backup (.json)</button>
          </div>
        </div>

        <!-- Selective Restore Card -->
        <div class="card">
          <h3 class="section-title" style="margin-bottom:6px;">♻ ${lang === 'ne' ? 'डाटा रिस्टोर (छानेर Restore + स्वचालित Pre-Restore Backup)' : 'Selective Restore (with Automatic Pre-Restore Backup)'}</h3>
          <p style="font-size:12px;color:#64748b;margin:0 0 12px;">
            ${
              lang === 'ne'
                ? 'Restore गर्नुअघि सिस्टमले हालको सबै डाटाको स्वचालित सुरक्षा ब्याकअप (Automatic Pre-Restore Backup) बनाउँछ।'
                : 'Before applying any restore, an automatic safety snapshot of your current database is saved automatically.'
            }
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px;">
            <input type="file" id="bk-file" accept=".zip,.json" class="input" style="max-width:340px;padding:6px;" />
            ${restoreFilename ? `<span class="badge badge-green">Loaded: ${escHtml(restoreFilename)}</span>` : ''}
          </div>

          ${
            parsedRestore
              ? `
              <div class="card-pink">
                <div style="font-size:12px;font-weight:800;color:#831843;margin-bottom:8px;">
                  Select datasets to restore (Backup Date: ${escHtml(parsedRestore.dateBs)} BS / ${escHtml(parsedRestore.dateAd)} AD):
                </div>
                <div class="grid grid-3" style="gap:7px;margin-bottom:12px;">
                  ${DATASET_LABELS.map((d) => {
                    const cnt = Array.isArray(parsedRestore?.datasets?.[d.key]) ? parsedRestore!.datasets[d.key].length : 0;
                    return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;background:#fff;padding:7px 9px;border-radius:10px;border:1px solid #fbcfe8;">
                      <input type="checkbox" class="res-cb" value="${d.key}" ${cnt > 0 ? 'checked' : ''} style="accent-color:#db2777;" />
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
            <thead><tr><th>Label</th><th>Type</th><th>BS Date / Time</th><th>Size</th><th style="text-align:right;">Action</th></tr></thead>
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

    container.querySelector('#bk-zip')?.addEventListener('click', async () => {
      const name = await exportBackupZip(user);
      showToast(`ZIP Backup downloaded: ${name}`, 'ok');
      await paint();
    });
    container.querySelector('#bk-xlsx')?.addEventListener('click', async () => {
      const name = await exportBackupExcel(user);
      showToast(`Excel Backup downloaded: ${name}`, 'ok');
    });
    container.querySelector('#bk-json')?.addEventListener('click', async () => {
      const name = await exportBackupJson(user);
      showToast(`JSON Backup downloaded: ${name}`, 'ok');
    });

    container.querySelector('#bk-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        parsedRestore = await parseBackupBytes(file.name, buf);
        restoreFilename = file.name;
        showToast(`Backup file "${file.name}" verified! Choose datasets to restore.`, 'ok');
        await paint();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Invalid backup file', 'err');
      }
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
        parsedRestore = null;
        restoreFilename = '';
        await ctx.refreshSettings();
        showToast(`Restore successful! Auto safety backup saved (${res.preRestoreSnapshotId}).`, 'ok');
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
