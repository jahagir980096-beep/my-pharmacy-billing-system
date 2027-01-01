import {
  cancelInvoiceTransaction,
  db,
  editInvoiceTransaction,
  returnInvoiceItemsTransaction,
} from '../db/database';
import { t } from '../i18n/translations';
import { escHtml } from '../services/receiptRenderer';
import type { Invoice, InvoiceItem, PaymentMethod } from '../types';
import { formatAdDate } from '../utils/bsCalendar';
import { roundMoney } from '../utils/unitConversion';
import { openInvoicePreviewModal, openModal, showToast, type AppContext } from './helpers';

export async function renderBillsView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const cur = t(lang, 'currency');
  let invoices: Invoice[] = [];
  let dateFilter: 'today' | 'yesterday' | 'month' | 'all' | 'custom' = 'all';
  let fromDate = formatAdDate();
  let toDate = formatAdDate();
  let search = '';

  const reload = async () => {
    invoices = (await db.getAll('invoices')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    renderTable();
  };

  container.innerHTML = `
    <div class="grid" style="gap:12px;">
      <div class="card" style="padding:12px 14px;">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
          <div class="tabs-bar" style="margin:0;">
            <button type="button" class="tab-btn active" data-df="all">${escHtml(t(lang, 'allDates'))}</button>
            <button type="button" class="tab-btn" data-df="today">${escHtml(t(lang, 'today'))}</button>
            <button type="button" class="tab-btn" data-df="yesterday">${escHtml(t(lang, 'yesterday'))}</button>
            <button type="button" class="tab-btn" data-df="month">${escHtml(t(lang, 'thisMonth'))}</button>
            <button type="button" class="tab-btn" data-df="custom">${lang === 'ne' ? 'मिति अनुसार' : 'Date Range'}</button>
          </div>
          <input id="bh-search" type="text" class="input" style="max-width:300px;" placeholder="${
            lang === 'ne' ? '🔍 बिल नं., ग्राहक नाम वा फोन...' : '🔍 Invoice No., Customer Name, or Phone...'
          }" />
        </div>
        <div id="bh-custom-dates" style="display:none;margin-top:10px;gap:8px;align-items:center;flex-wrap:wrap;">
          <label style="font-size:12px;font-weight:700;">From (AD): <input id="bh-from" type="date" class="input" style="width:auto;" value="${fromDate}" /></label>
          <label style="font-size:12px;font-weight:700;">To (AD): <input id="bh-to" type="date" class="input" style="width:auto;" value="${toDate}" /></label>
        </div>
      </div>
      <div class="card" id="bh-table-host"></div>
    </div>`;

  const host = container.querySelector('#bh-table-host') as HTMLElement;
  const customRow = container.querySelector('#bh-custom-dates') as HTMLElement;

  const openEditBillModal = (inv: Invoice) => {
    const editableItems: InvoiceItem[] = structuredClone(inv.items);
    openModal({
      title: `Edit Bill — ${inv.invoiceNumber} (Recalculates Stock & Audit)`,
      size: 'lg',
      bodyHtml: `
        <form id="eb-form" class="grid" style="gap:12px;">
          <div class="grid grid-3">
            <div class="field"><label>Customer Name</label><input id="eb-cname" class="input" value="${escHtml(inv.customerName)}" /></div>
            <div class="field"><label>Customer Phone</label><input id="eb-cphone" class="input" value="${escHtml(inv.customerPhone)}" /></div>
            <div class="field"><label>Payment Method</label>
              <select id="eb-pm" class="select">
                ${(['cash', 'qr', 'card', 'partial', 'credit'] as PaymentMethod[])
                  .map((m) => `<option value="${m}" ${inv.paymentMethod === m ? 'selected' : ''}>${m.toUpperCase()}</option>`)
                  .join('')}
              </select>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Medicine</th><th>Batch</th><th>Current Qty (Pcs)</th><th>New Qty (Pcs)</th><th>Piece Rate</th><th>New Line Total</th></tr></thead>
              <tbody id="eb-items-body">
                ${editableItems
                  .map(
                    (it, idx) => `
                  <tr>
                    <td><strong>${escHtml(it.medicineName)}</strong></td>
                    <td class="mono">${escHtml(it.batchNumber)}</td>
                    <td class="tabular-nums">${it.totalPieces} ${escHtml(it.baseUnitName)}s</td>
                    <td><input type="number" min="1" class="input" style="width:90px;padding:5px;" data-eq="${idx}" value="${it.totalPieces}" /></td>
                    <td class="tabular-nums">${cur} ${roundMoney(it.grossAmount / Math.max(1, it.totalPieces)).toFixed(2)}</td>
                    <td class="tabular-nums" data-et="${idx}" style="font-weight:800;">${cur} ${it.lineTotal.toFixed(2)}</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <div class="grid grid-3">
            <div class="field"><label>Bill Discount (Rs.)</label><input id="eb-disc" type="number" step="0.01" min="0" class="input" value="${inv.billDiscountAmount}" /></div>
            <div class="field"><label>Paid Amount (Rs.)</label><input id="eb-paid" type="number" step="0.01" min="0" class="input" value="${inv.paidAmount}" /></div>
            <div class="field"><label>Reason for Edit *</label><input id="eb-reason" class="input" required placeholder="Quantity correction / price update" /></div>
          </div>
        </form>
      `,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="eb-form" class="btn btn-primary">Save Bill Edit & Adjust Stock</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelectorAll<HTMLInputElement>('[data-eq]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.eq);
            const oldItem = inv.items[idx];
            const newPcs = Math.max(1, Math.floor(Number(inp.value) || 1));
            const perPiece = oldItem.grossAmount / Math.max(1, oldItem.totalPieces);
            const gross = roundMoney(perPiece * newPcs);
            const disc = roundMoney((gross * oldItem.discountPercent) / 100);
            editableItems[idx] = {
              ...oldItem,
              unitMode: 'piece',
              boxQty: 0,
              stripQty: 0,
              pieceQty: newPcs,
              totalPieces: newPcs,
              unitSummary: `${newPcs} ${oldItem.baseUnitName}`,
              displayRate: roundMoney(perPiece),
              grossAmount: gross,
              discountAmount: disc,
              lineTotal: roundMoney(gross - disc),
              purchaseCostTotal: roundMoney(newPcs * oldItem.purchaseCostPiece),
            };
            const td = root.querySelector(`[data-et="${idx}"]`);
            if (td) td.textContent = `${cur} ${editableItems[idx].lineTotal.toFixed(2)}`;
          });
        });

        root.querySelector('#eb-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const reason = (root.querySelector('#eb-reason') as HTMLInputElement).value.trim();
          if (!reason) return;
          try {
            await editInvoiceTransaction({
              invoiceId: inv.id,
              newItems: editableItems,
              billDiscountPercent: 0,
              billDiscountAmount: Number((root.querySelector('#eb-disc') as HTMLInputElement).value) || 0,
              paidAmount: Number((root.querySelector('#eb-paid') as HTMLInputElement).value) || 0,
              paymentMethod: (root.querySelector('#eb-pm') as HTMLSelectElement).value as PaymentMethod,
              customerName: (root.querySelector('#eb-cname') as HTMLInputElement).value,
              customerPhone: (root.querySelector('#eb-cphone') as HTMLInputElement).value,
              reason,
              user,
            });
            close();
            showToast(`Updated ${inv.invoiceNumber} — Stock & Audit Log updated!`, 'ok');
            await reload();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Edit failed', 'err');
          }
        });
      },
    });
  };

  const openReturnModal = (inv: Invoice) => {
    openModal({
      title: `Return Items / Issue Credit Note — ${inv.invoiceNumber}`,
      size: 'md',
      bodyHtml: `
        <form id="ret-form" class="grid" style="gap:12px;">
          <p style="margin:0;font-size:12px;color:#64748b;">
            ${lang === 'ne' ? 'नेपालको कर नियम अनुसार फिर्ता भएका औषधिका लागि औपचारिक क्रेडिट नोट (Credit Note) जारी हुनेछ र स्टक पुनः जोडिनेछ।' : 'Issues a formal Credit Note per IRD compliance and restores returned pieces back to batch stock.'}
          </p>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Medicine</th><th>Sold</th><th>Returned</th><th>Return Now (Pcs)</th></tr></thead>
              <tbody>
                ${inv.items
                  .map((it) => {
                    const maxRet = Math.max(0, it.totalPieces - (it.returnedPieces || 0));
                    return `<tr>
                      <td><strong>${escHtml(it.medicineName)}</strong><div style="font-size:10.5px;color:#64748b;">B:${escHtml(it.batchNumber)}</div></td>
                      <td>${it.totalPieces}</td>
                      <td>${it.returnedPieces || 0}</td>
                      <td><input type="number" min="0" max="${maxRet}" class="input" style="width:85px;padding:5px;" data-ret="${it.lineId}" value="0" ${maxRet === 0 ? 'disabled' : ''} /></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
          <div class="field"><label>Return Reason *</label><input id="ret-reason" class="input" required placeholder="Customer returned unused strips" /></div>
        </form>
      `,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="ret-form" class="btn btn-primary">Issue Credit Note & Restore Stock</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelector('#ret-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const map: Record<string, number> = {};
          root.querySelectorAll<HTMLInputElement>('[data-ret]').forEach((i) => {
            map[i.dataset.ret!] = Number(i.value) || 0;
          });
          const reason = (root.querySelector('#ret-reason') as HTMLInputElement).value.trim();
          try {
            const { creditNote } = await returnInvoiceItemsTransaction({
              invoiceId: inv.id,
              returnQuantities: map,
              reason,
              user,
            });
            close();
            showToast(`Issued Credit Note ${creditNote.invoiceNumber} — Stock restored!`, 'ok');
            await reload();
            openInvoicePreviewModal(creditNote, settings);
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Return failed', 'err');
          }
        });
      },
    });
  };

  const openCancelModal = (inv: Invoice) => {
    openModal({
      title: `Cancel / Void Bill — ${inv.invoiceNumber}`,
      size: 'sm',
      bodyHtml: `
        <form id="can-form" class="grid">
          <p style="margin:0;font-size:12.5px;color:#be123c;">All unreturned stock from this bill will be restored automatically. The void record remains permanently in the Audit Log.</p>
          <div class="field"><label>Cancellation Reason *</label><input id="can-reason" class="input" required placeholder="Wrong customer / billing mistake" /></div>
        </form>`,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Close</button><button type="submit" form="can-form" class="btn btn-danger">Confirm Cancel Bill</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelector('#can-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const reason = (root.querySelector('#can-reason') as HTMLInputElement).value.trim();
          try {
            await cancelInvoiceTransaction({ invoiceId: inv.id, reason, user });
            close();
            showToast(`Cancelled ${inv.invoiceNumber} — Stock restored!`, 'ok');
            await reload();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Cancel failed', 'err');
          }
        });
      },
    });
  };

  const renderTable = () => {
    const today = formatAdDate();
    const yest = formatAdDate(new Date(Date.now() - 86400000));
    const thisMonth = today.slice(0, 7);
    const q = search.trim().toLowerCase();

    const filtered = invoices.filter((inv) => {
      if (dateFilter === 'today' && inv.dateAd !== today) return false;
      if (dateFilter === 'yesterday' && inv.dateAd !== yest) return false;
      if (dateFilter === 'month' && !inv.dateAd.startsWith(thisMonth)) return false;
      if (dateFilter === 'custom' && (inv.dateAd < fromDate || inv.dateAd > toDate)) return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        inv.customerPhone.toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      host.innerHTML = `<div style="text-align:center;padding:36px;color:#94a3b8;font-size:13px;">${escHtml(t(lang, 'noDataYet'))}</div>`;
      return;
    }

    const activeFiltered = filtered.filter((i) => i.status !== 'cancelled');
    const totalSum = roundMoney(
      activeFiltered.reduce((s, i) => s + (i.invoiceType === 'CREDIT_NOTE' ? -i.grandTotal : i.grandTotal), 0)
    );
    const totalRevExVat = roundMoney(
      activeFiltered.reduce((s, i) => {
        const rev = i.grandTotal - i.vatAmount;
        return s + (i.invoiceType === 'CREDIT_NOTE' ? -rev : rev);
      }, 0)
    );
    const totalCost = roundMoney(
      activeFiltered.reduce((s, i) => {
        const cost = i.items.reduce((cs, it) => cs + (it.purchaseCostTotal || 0), 0);
        return s + (i.invoiceType === 'CREDIT_NOTE' ? -cost : cost);
      }, 0)
    );
    const totalProfit = roundMoney(totalRevExVat - totalCost);
    const avgMargin = totalRevExVat > 0 ? roundMoney((totalProfit / totalRevExVat) * 100) : 0;

    host.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-bottom:12px;">
        <div class="card-pink" style="padding:8px 10px;">
          <div style="font-size:10.5px;color:#64748b;font-weight:700;">Bills (${filtered.length}) • Total Sale</div>
          <div class="tabular-nums" style="font-size:15px;font-weight:900;color:#500724;">${cur} ${totalSum.toFixed(2)}</div>
        </div>
        <div class="card" style="padding:8px 10px;background:#f8fafc;">
          <div style="font-size:10.5px;color:#64748b;font-weight:700;">Total Cost (खरिद लागत)</div>
          <div class="tabular-nums" style="font-size:15px;font-weight:900;color:#475569;">${cur} ${totalCost.toFixed(2)}</div>
        </div>
        <div class="card" style="padding:8px 10px;background:${totalProfit >= 0 ? '#ecfdf5' : '#fef2f2'};border:1px solid ${totalProfit >= 0 ? '#a7f3d0' : '#fecaca'};">
          <div style="font-size:10.5px;color:${totalProfit >= 0 ? '#065f46' : '#991b1b'};font-weight:700;">Net Profit (कुल नाफा • Ex-VAT)</div>
          <div class="tabular-nums" style="font-size:15px;font-weight:900;color:${totalProfit >= 0 ? '#047857' : '#be123c'};">${totalProfit >= 0 ? '+' : ''}${cur} ${totalProfit.toFixed(2)}</div>
        </div>
        <div class="card" style="padding:8px 10px;background:#f0f9ff;border:1px solid #bae6fd;">
          <div style="font-size:10.5px;color:#075985;font-weight:700;">Avg Profit Margin</div>
          <div class="tabular-nums" style="font-size:15px;font-weight:900;color:#0369a1;">${avgMargin.toFixed(1)}%</div>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Invoice No.</th>
              <th>BS / AD Date</th>
              <th>Customer</th>
              <th>Total / Paid / Due</th>
              <th>Cost / Profit</th>
              <th>Status</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map((inv) => {
                const invRev = roundMoney(inv.grandTotal - inv.vatAmount);
                const invCost = roundMoney(inv.items.reduce((s, it) => s + (it.purchaseCostTotal || 0), 0));
                const invProfit = roundMoney(invRev - invCost);
                const isCN = inv.invoiceType === 'CREDIT_NOTE';
                const pColor = inv.status === 'cancelled' ? '#94a3b8' : invProfit >= 0 ? '#047857' : '#be123c';
                return `<tr>
                  <td>
                    <div class="mono" style="font-weight:800;color:#be185d;">${escHtml(inv.invoiceNumber)}</div>
                    <div style="font-size:10.5px;color:#64748b;">${escHtml(inv.createdByName)}${inv.originalInvoiceNumber ? ` • Ref: ${escHtml(inv.originalInvoiceNumber)}` : ''}</div>
                  </td>
                  <td class="tabular-nums">
                    <div><strong>${escHtml(inv.dateBs)} BS</strong></div>
                    <div style="font-size:11px;color:#64748b;">${escHtml(inv.dateAd)} • ${escHtml(inv.timeStr)}</div>
                  </td>
                  <td>
                    <div style="font-weight:700;">${escHtml(inv.customerName)}</div>
                    <div style="font-size:11px;color:#64748b;">${escHtml(inv.customerPhone || '—')}</div>
                  </td>
                  <td class="tabular-nums">
                    <div><strong>${cur} ${inv.grandTotal.toFixed(2)}</strong> (${escHtml(inv.paymentMethod.toUpperCase())})</div>
                    <div style="font-size:11px;color:${inv.dueAmount > 0 ? '#be123c' : '#047857'};">Paid: ${inv.paidAmount.toFixed(2)} | Due: ${inv.dueAmount.toFixed(2)}</div>
                  </td>
                  <td class="tabular-nums">
                    <div style="font-size:11px;color:#64748b;">Cost: ${cur} ${(isCN ? -invCost : invCost).toFixed(2)}</div>
                    <div style="font-weight:900;font-size:12px;color:${pColor};">${
                      inv.status === 'cancelled'
                        ? '—'
                        : `${isCN ? '-' : invProfit >= 0 ? '+' : ''}${cur} ${Math.abs(invProfit).toFixed(2)}`
                    }</div>
                  </td>
                  <td>
                    <span class="badge ${
                      inv.status === 'cancelled'
                        ? 'badge-red'
                        : isCN
                        ? 'badge-amber'
                        : inv.status === 'edited'
                        ? 'badge-pink'
                        : 'badge-green'
                    }">${escHtml(isCN ? 'CREDIT NOTE' : inv.status.toUpperCase())}</span>
                  </td>
                  <td style="text-align:right;white-space:nowrap;">
                    <button type="button" class="btn btn-soft btn-sm" data-prev="${inv.id}">Preview / Print</button>
                    ${
                      inv.invoiceType === 'SALE' && inv.status !== 'cancelled'
                        ? `
                          ${user.permissions.editBills ? `<button type="button" class="btn btn-outline btn-sm" data-edit="${inv.id}">Edit</button>` : ''}
                          ${user.permissions.cancelOrReturnBills ? `<button type="button" class="btn btn-outline btn-sm" data-ret="${inv.id}">Return</button>` : ''}
                          ${user.permissions.cancelOrReturnBills ? `<button type="button" class="btn btn-danger-soft btn-sm" data-can="${inv.id}">Cancel</button>` : ''}
                        `
                        : ''
                    }
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;

    host.querySelectorAll<HTMLButtonElement>('[data-prev]').forEach((b) => {
      b.addEventListener('click', () => {
        const inv = invoices.find((x) => x.id === b.dataset.prev);
        if (inv) openInvoicePreviewModal(inv, settings, reload);
      });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const inv = invoices.find((x) => x.id === b.dataset.edit);
        if (inv) openEditBillModal(inv);
      });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-ret]').forEach((b) => {
      b.addEventListener('click', () => {
        const inv = invoices.find((x) => x.id === b.dataset.ret);
        if (inv) openReturnModal(inv);
      });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-can]').forEach((b) => {
      b.addEventListener('click', () => {
        const inv = invoices.find((x) => x.id === b.dataset.can);
        if (inv) openCancelModal(inv);
      });
    });
  };

  container.querySelectorAll<HTMLButtonElement>('[data-df]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dateFilter = btn.dataset.df as typeof dateFilter;
      container.querySelectorAll<HTMLButtonElement>('[data-df]').forEach((b) => b.classList.toggle('active', b === btn));
      customRow.style.display = dateFilter === 'custom' ? 'flex' : 'none';
      renderTable();
    });
  });
  container.querySelector('#bh-search')?.addEventListener('input', (e) => {
    search = (e.target as HTMLInputElement).value;
    renderTable();
  });
  container.querySelector('#bh-from')?.addEventListener('change', (e) => {
    fromDate = (e.target as HTMLInputElement).value;
    renderTable();
  });
  container.querySelector('#bh-to')?.addEventListener('change', (e) => {
    toDate = (e.target as HTMLInputElement).value;
    renderTable();
  });

  await reload();
}
