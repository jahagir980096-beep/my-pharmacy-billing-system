import { createStockAdjustmentTransaction, db } from '../db/database';
import { t } from '../i18n/translations';
import { escHtml } from '../services/receiptRenderer';
import type { Medicine, MedicineBatch, StockAdjustment } from '../types';
import { daysUntilDate, formatAdDate } from '../utils/bsCalendar';
import { decomposeStockPieces } from '../utils/unitConversion';
import { openModal, showToast, type AppContext } from './helpers';

export async function renderStockAlertsView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const cur = t(lang, 'currency');
  let tab: 'expired' | 'near' | 'low' | 'batches' | 'adjustments' = 'expired';
  let medicines: Medicine[] = [];
  let batches: MedicineBatch[] = [];
  let adjustments: StockAdjustment[] = [];

  const reload = async () => {
    const [m, b, a] = await Promise.all([db.getAll('medicines'), db.getAll('batches'), db.getAll('stockAdjustments')]);
    medicines = m.filter((x) => x.active);
    batches = b;
    adjustments = a.sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    paint();
  };

  const openAdjustModal = (batch: MedicineBatch, med: Medicine, defaultType: StockAdjustment['adjustmentType']) => {
    openModal({
      title: `Stock Control — ${med.name} (Batch ${batch.batchNumber})`,
      size: 'sm',
      bodyHtml: `
        <form id="sa-form" class="grid">
          <div class="card-pink" style="font-size:12px;">
            Current Batch Stock: <strong>${escHtml(decomposeStockPieces(batch.totalPieces, med).formatted)}</strong><br/>
            Expiry: <strong>${escHtml(batch.expiryDate)}</strong>
          </div>
          <div class="field"><label>Action Type</label>
            <select id="sa-type" class="select">
              <option value="adjustment_add" ${defaultType === 'adjustment_add' ? 'selected' : ''}>Stock Adjustment (+ Add)</option>
              <option value="adjustment_sub" ${defaultType === 'adjustment_sub' ? 'selected' : ''}>Stock Adjustment (- Deduct)</option>
              <option value="damaged" ${defaultType === 'damaged' ? 'selected' : ''}>Damaged Medicine Record (- Deduct)</option>
              <option value="expired_return" ${defaultType === 'expired_return' ? 'selected' : ''}>Expired Medicine Return to Supplier (- Deduct)</option>
            </select>
          </div>
          <div class="field"><label>Quantity (${escHtml(med.baseUnitName)}s) *</label><input id="sa-qty" type="number" min="1" class="input" value="${defaultType === 'expired_return' ? batch.totalPieces : 1}" required /></div>
          <div class="field"><label>Reason / Reference *</label><input id="sa-reason" class="input" required placeholder="Damaged strip / Returned to distributor" /></div>
        </form>`,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="sa-form" class="btn btn-primary">Confirm Stock Update</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelector('#sa-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await createStockAdjustmentTransaction({
              batchId: batch.id,
              adjustmentType: (root.querySelector('#sa-type') as HTMLSelectElement).value as StockAdjustment['adjustmentType'],
              quantityPieces: Number((root.querySelector('#sa-qty') as HTMLInputElement).value),
              reason: (root.querySelector('#sa-reason') as HTMLInputElement).value,
              user,
            });
            close();
            showToast('Stock updated & recorded in Audit Log!', 'ok');
            await reload();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Stock adjustment failed', 'err');
          }
        });
      },
    });
  };

  const paint = () => {
    const today = formatAdDate();
    const medMap = new Map(medicines.map((m) => [m.id, m]));
    const expiredBatches = batches.filter((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) <= 0);
    const nearBatches = batches.filter((b) => {
      const d = daysUntilDate(b.expiryDate, today);
      return b.totalPieces > 0 && d > 0 && d <= (settings.nearExpiryAlertDays || 90);
    });
    const stockByMed = new Map<string, number>();
    for (const b of batches) {
      if (b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) > 0) {
        stockByMed.set(b.medicineId, (stockByMed.get(b.medicineId) || 0) + b.totalPieces);
      }
    }
    const lowMeds = medicines.filter((m) => (stockByMed.get(m.id) || 0) <= m.minStockPieces);

    container.innerHTML = `
      <div class="grid" style="gap:12px;">
        <div class="tabs-bar">
          <button type="button" class="tab-btn ${tab === 'expired' ? 'active' : ''}" data-st="expired">⛔ Expired (${expiredBatches.length})</button>
          <button type="button" class="tab-btn ${tab === 'near' ? 'active' : ''}" data-st="near">⏰ Near Expiry (${nearBatches.length})</button>
          <button type="button" class="tab-btn ${tab === 'low' ? 'active' : ''}" data-st="low">📉 Low / Out of Stock (${lowMeds.length})</button>
          <button type="button" class="tab-btn ${tab === 'batches' ? 'active' : ''}" data-st="batches">📦 Batch-wise Stock (${batches.length})</button>
          <button type="button" class="tab-btn ${tab === 'adjustments' ? 'active' : ''}" data-st="adjustments">📝 Damaged / Returns Log (${adjustments.length})</button>
        </div>
        <div class="card table-wrap" id="sa-host"></div>
      </div>`;

    container.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => {
      b.addEventListener('click', () => {
        tab = b.dataset.st as typeof tab;
        paint();
      });
    });

    const host = container.querySelector('#sa-host') as HTMLElement;

    if (tab === 'expired' || tab === 'near' || tab === 'batches') {
      const rows = tab === 'expired' ? expiredBatches : tab === 'near' ? nearBatches : batches;
      host.innerHTML = `
        <table class="data-table">
          <thead><tr><th>Medicine</th><th>Batch No.</th><th>Expiry Date</th><th>Days Left</th><th>Available Stock</th><th>Supplier</th><th style="text-align:right;">Action</th></tr></thead>
          <tbody>
            ${
              rows.length === 0
                ? `<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:28px;">No records in this category ✓</td></tr>`
                : rows
                    .map((b) => {
                      const med = medMap.get(b.medicineId);
                      const d = daysUntilDate(b.expiryDate, today);
                      return `<tr>
                        <td><strong>${escHtml(med?.name || 'Unknown')}</strong></td>
                        <td class="mono" style="font-weight:800;color:#be185d;">${escHtml(b.batchNumber)}</td>
                        <td class="tabular-nums">${escHtml(b.expiryDate)}</td>
                        <td><span class="badge ${d <= 0 ? 'badge-solid-red' : d <= settings.nearExpiryAlertDays ? 'badge-amber' : 'badge-green'}">${d <= 0 ? `EXPIRED (${Math.abs(d)}d ago)` : `${d} days`}</span></td>
                        <td class="tabular-nums"><strong>${med ? escHtml(decomposeStockPieces(b.totalPieces, med).formatted) : `${b.totalPieces} pcs`}</strong></td>
                        <td>${escHtml(b.supplierName || '—')}</td>
                        <td style="text-align:right;white-space:nowrap;">
                          ${
                            user.permissions.stockAdjustments && med
                              ? `<button type="button" class="btn btn-soft btn-sm" data-adj="${b.id}" data-atype="${d <= 0 ? 'expired_return' : 'adjustment_sub'}">${
                                  d <= 0 ? 'Return Expired' : 'Adjust / Damage'
                                }</button>`
                              : ''
                          }
                        </td>
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>`;

      host.querySelectorAll<HTMLButtonElement>('[data-adj]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const b = batches.find((x) => x.id === btn.dataset.adj);
          const m = b ? medMap.get(b.medicineId) : undefined;
          if (b && m) openAdjustModal(b, m, btn.dataset.atype as StockAdjustment['adjustmentType']);
        });
      });
      return;
    }

    if (tab === 'low') {
      host.innerHTML = `
        <table class="data-table">
          <thead><tr><th>Medicine</th><th>Category</th><th>Sellable Stock</th><th>Minimum Stock</th><th>Status</th><th>Supplier</th></tr></thead>
          <tbody>
            ${
              lowMeds.length === 0
                ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:28px;">All medicines are adequately stocked ✓</td></tr>`
                : lowMeds
                    .map((m) => {
                      const pcs = stockByMed.get(m.id) || 0;
                      return `<tr>
                        <td><strong>${escHtml(m.name)}</strong> ${escHtml(m.strength)}</td>
                        <td>${escHtml(m.category)}</td>
                        <td class="tabular-nums" style="font-weight:800;color:#be123c;">${escHtml(decomposeStockPieces(pcs, m).formatted)}</td>
                        <td class="tabular-nums">${m.minStockPieces} pcs</td>
                        <td><span class="badge ${pcs === 0 ? 'badge-solid-red' : 'badge-amber'}">${pcs === 0 ? 'OUT OF STOCK' : 'LOW STOCK'}</span></td>
                        <td>${escHtml(m.supplierName || '—')}</td>
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>`;
      return;
    }

    host.innerHTML = `
      <table class="data-table">
        <thead><tr><th>BS Date</th><th>Medicine / Batch</th><th>Type</th><th>Qty (Pcs)</th><th>Cost Value</th><th>Reason</th><th>By</th></tr></thead>
        <tbody>
          ${
            adjustments.length === 0
              ? `<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:28px;">No stock adjustments, damages, or expired returns recorded yet</td></tr>`
              : adjustments
                  .map(
                    (a) => `<tr>
                      <td class="tabular-nums">${escHtml(a.dateBs)} BS</td>
                      <td><strong>${escHtml(a.medicineName)}</strong> <span class="mono">(${escHtml(a.batchNumber)})</span></td>
                      <td><span class="badge ${a.adjustmentType === 'adjustment_add' ? 'badge-green' : 'badge-red'}">${escHtml(a.adjustmentType.replace('_', ' ').toUpperCase())}</span></td>
                      <td class="tabular-nums"><strong>${a.adjustmentType === 'adjustment_add' ? '+' : '-'}${a.quantityPieces}</strong></td>
                      <td class="tabular-nums">${cur} ${a.costValue.toFixed(2)}</td>
                      <td>${escHtml(a.reason)}</td>
                      <td>${escHtml(a.createdByName)}</td>
                    </tr>`
                  )
                  .join('')
          }
        </tbody>
      </table>`;
  };

  await reload();
}
