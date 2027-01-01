import {
  appendAuditLog,
  createPurchaseTransaction,
  db,
  enqueueSyncRecord,
  recordSupplierPaymentTransaction,
} from '../db/database';
import { t } from '../i18n/translations';
import { deriveDistinctUnitBarcodes, medicineToLabelItem, openBarcodePrintModal } from '../services/barcodePrinter';
import { escHtml } from '../services/receiptRenderer';
import type { Medicine, MedicineBatch, Purchase, PurchaseItem, Supplier, SupplierPayment } from '../types';
import { formatAdDate, getTodayDualDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';
import { romanizedToNepali } from '../utils/nepaliTransliterate';
import { calculatePurchasePieces, decomposeStockPieces, roundMoney } from '../utils/unitConversion';
import { openModal, showToast, type AppContext } from './helpers';
import { mountDualDatePicker } from './pickers';

export async function renderPurchasesView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user, settings } = ctx;
  const cur = t(lang, 'currency');
  let activeTab: 'new_purchase' | 'history' | 'suppliers' = 'new_purchase';
  let historyFilter: 'all' | 'cash' | 'credit' | 'partial' = 'all';
  let paymentMode: 'cash' | 'credit' | 'partial' = 'cash';
  let draftSupId = '';
  let draftInvNo = '';
  let draftPaidStr = '';
  let quickSearch = '';
  let suppliers: Supplier[] = [];
  let medicines: Medicine[] = [];
  let batches: MedicineBatch[] = [];
  let purchases: Purchase[] = [];
  let payments: SupplierPayment[] = [];
  let draftItems: PurchaseItem[] = [];
  const today = getTodayDualDate();
  const expDef = formatAdDate(new Date(Date.now() + 730 * 86400000));
  let purDateAd = today.ad;
  let purDateBs = today.bs;

  const makeAutoInvNo = () =>
    `PUR-${today.ad.replace(/-/g, '').slice(2)}-${String(purchases.length + 1).padStart(3, '0')}`;

  const makeAutoBatchNo = (idxOffset = 1) =>
    `B-${today.ad.replace(/-/g, '').slice(2)}-${idxOffset}`;

  const getMedStockPcs = (medId: string) =>
    batches.filter((b) => b.medicineId === medId).reduce((s, b) => s + Math.max(0, b.totalPieces), 0);

  const getMed = (medId: string) => medicines.find((m) => m.id === medId);

  const createLineForMedicine = (med: Medicine, seqNum: number, overrides?: Partial<PurchaseItem>): PurchaseItem => {
    const b = overrides?.boxQty ?? (med.hasBox ? 1 : 0);
    const s = overrides?.stripQty ?? (!med.hasBox && med.hasStrip ? 1 : 0);
    const p = overrides?.pieceQty ?? (!med.hasBox && !med.hasStrip ? 1 : 0);
    const totalPcs = calculatePurchasePieces(med, b, s, p);
    const pcCost = roundMoney(overrides?.purchasePricePerPiece ?? (med.purchasePricePiece || 0));
    const ppb = Math.max(1, med.piecesPerBox || 1);
    const boxCost = roundMoney(pcCost * ppb);
    const disc = roundMoney(overrides?.discountAmount ?? 0);
    const tax = roundMoney(overrides?.taxAmount ?? 0);
    const lineTotal = roundMoney(Math.max(0, totalPcs * pcCost - disc + tax));

    return {
      lineId: generateId('pl'),
      medicineId: med.id,
      medicineName: med.name,
      medicineNameNe: (med.nameNe || '').trim() || romanizedToNepali(med.name),
      batchNumber: overrides?.batchNumber || makeAutoBatchNo(seqNum),
      mfgDate: overrides?.mfgDate || today.ad,
      expiryDate: overrides?.expiryDate || expDef,
      boxQty: b,
      stripQty: s,
      pieceQty: p,
      totalPieces: totalPcs,
      purchasePricePerPiece: pcCost,
      purchasePricePerBox: boxCost,
      sellingPricePiece: med.piecePrice,
      mrp: med.mrp,
      discountAmount: disc,
      taxAmount: tax,
      lineTotal,
      rackNumber: overrides?.rackNumber || med.rackNumber || '',
    };
  };

  const recomputeLine = (it: PurchaseItem) => {
    const med = getMed(it.medicineId);
    if (!med) return;
    it.boxQty = med.hasBox ? Math.max(0, Math.floor(it.boxQty || 0)) : 0;
    it.stripQty = med.hasStrip ? Math.max(0, Math.floor(it.stripQty || 0)) : 0;
    it.pieceQty = Math.max(0, Math.floor(it.pieceQty || 0));
    it.totalPieces = calculatePurchasePieces(med, it.boxQty, it.stripQty, it.pieceQty);
    it.purchasePricePerPiece = roundMoney(Math.max(0, it.purchasePricePerPiece || 0));
    it.purchasePricePerBox = roundMoney(it.purchasePricePerPiece * Math.max(1, med.piecesPerBox || 1));
    it.discountAmount = roundMoney(Math.max(0, it.discountAmount || 0));
    it.taxAmount = roundMoney(Math.max(0, it.taxAmount || 0));
    it.lineTotal = roundMoney(Math.max(0, it.totalPieces * it.purchasePricePerPiece - it.discountAmount + it.taxAmount));
  };

  const getDraftAggregates = () => {
    const grandTotal = roundMoney(draftItems.reduce((s, i) => s + i.lineTotal, 0));
    const totalCost = roundMoney(draftItems.reduce((s, i) => s + i.totalPieces * i.purchasePricePerPiece, 0));
    const estSale = roundMoney(draftItems.reduce((s, i) => s + i.totalPieces * (i.sellingPricePiece || 0), 0));
    const estProfit = roundMoney(estSale - grandTotal);
    const estMarginPct = estSale > 0 ? roundMoney((estProfit / estSale) * 100) : 0;
    const totalPcs = draftItems.reduce((s, i) => s + i.totalPieces, 0);
    const totalBoxes = draftItems.reduce((s, i) => s + i.boxQty, 0);
    const totalStrips = draftItems.reduce((s, i) => s + i.stripQty, 0);
    const totalLoose = draftItems.reduce((s, i) => s + i.pieceQty, 0);
    return { grandTotal, totalCost, estSale, estProfit, estMarginPct, totalPcs, totalBoxes, totalStrips, totalLoose };
  };

  const printPurchaseBarcodes = (p: Purchase) => {
    const items = p.items.map((it) => {
      const med = getMed(it.medicineId);
      const boxQty = Math.max(0, Math.floor(it.boxQty || 0));
      const stripQty = Math.max(0, Math.floor(it.stripQty || 0));
      if (med) {
        const autoStrips = stripQty > 0 ? stripQty : boxQty > 0 ? boxQty * Math.max(1, med.stripsPerBox || 1) : 1;
        return medicineToLabelItem(med, {
          batchNumber: it.batchNumber,
          expiryDate: it.expiryDate,
          mrp: it.mrp || med.mrp,
          piecePrice: it.sellingPricePiece || med.piecePrice,
          purchasePricePiece: it.purchasePricePerPiece || med.purchasePricePiece,
          purchasePriceBox: it.purchasePricePerBox || med.purchasePriceBox,
          defaultCopies: Math.max(1, Math.min(200, boxQty > 0 ? boxQty : 1)),
          defaultStripCopies: Math.max(1, Math.min(200, autoStrips)),
        });
      }
      const fallbackCodes = deriveDistinctUnitBarcodes({ id: it.medicineId, name: it.medicineName });
      return {
        medicineId: it.medicineId,
        name: it.medicineName,
        nameNe: (it.medicineNameNe || '').trim() || romanizedToNepali(it.medicineName),
        barcode: fallbackCodes.pieceBarcode,
        boxBarcode: fallbackCodes.boxBarcode,
        stripBarcode: fallbackCodes.stripBarcode,
        batchNumber: it.batchNumber,
        expiryDate: it.expiryDate,
        baseUnitName: 'Piece',
        mrp: it.mrp || it.sellingPricePiece || 0,
        piecePrice: it.sellingPricePiece || 0,
        stripPrice: 0,
        boxPrice: 0,
        purchasePricePiece: it.purchasePricePerPiece || 0,
        purchasePriceBox: it.purchasePricePerBox || 0,
        hasStrip: stripQty > 0,
        hasBox: boxQty > 0,
        defaultCopies: Math.max(1, boxQty || 1),
        defaultStripCopies: Math.max(1, stripQty || 1),
        missingBarcode: true,
        missingBoxBarcode: true,
        missingStripBarcode: true,
      };
    });
    openBarcodePrintModal({
      items,
      settings,
      lang,
      user,
      defaultUnitMode: items.some((i) => i.hasBox && i.hasStrip) ? 'box_and_strip' : 'piece',
      title: `🏷 Print Barcodes (Box + Strip + Price Code) — #${p.purchaseInvoiceNumber}`,
    });
  };

  const loadAll = async () => {
    const [s, m, b, p, sp] = await Promise.all([
      db.getAll('suppliers'),
      db.getAll('medicines'),
      db.getAll('batches'),
      db.getAll('purchases'),
      db.getAll('supplierPayments'),
    ]);
    suppliers = s.sort((a, b2) => a.name.localeCompare(b2.name));
    medicines = m.filter((x) => x.active).sort((a, b2) => a.name.localeCompare(b2.name));
    batches = b;
    purchases = p.sort((a, b2) => b2.createdAt.localeCompare(a.createdAt));
    payments = sp.sort((a, b2) => b2.createdAt.localeCompare(a.createdAt));
    if (!draftInvNo) draftInvNo = makeAutoInvNo();
    paint();
  };

  const openAddSupplierModal = () => {
    openModal({
      title: lang === 'ne' ? 'नयाँ सप्लायर दर्ता (Supplier Registration)' : 'Register New Supplier',
      size: 'md',
      bodyHtml: `
        <form id="sup-form" class="grid grid-2">
          <div class="field"><label>Supplier / Wholesaler Name *</label><input id="sf-name" class="input" required placeholder="Nepal Medico Distributors" /></div>
          <div class="field"><label>Contact Person</label><input id="sf-cp" class="input" placeholder="Contact Name" /></div>
          <div class="field"><label>Phone Number *</label><input id="sf-ph" type="tel" class="input" required placeholder="98XXXXXXXX" /></div>
          <div class="field"><label>Email</label><input id="sf-em" type="email" class="input" /></div>
          <div class="field"><label>PAN / VAT No.</label><input id="sf-pan" class="input mono" /></div>
          <div class="field"><label>Opening Due Balance (Rs.)</label><input id="sf-open" type="number" step="0.01" min="0" class="input" value="0" /></div>
          <div class="field" style="grid-column:1/-1;"><label>Address</label><input id="sf-addr" class="input" placeholder="Kathmandu / Pokhara" /></div>
        </form>`,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="sup-form" class="btn btn-primary">Save Supplier</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelector('#sup-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const nowIso = new Date().toISOString();
          const openBal = roundMoney(Number((root.querySelector('#sf-open') as HTMLInputElement).value) || 0);
          const sup: Supplier = {
            id: generateId('sup'),
            name: (root.querySelector('#sf-name') as HTMLInputElement).value.trim(),
            contactPerson: (root.querySelector('#sf-cp') as HTMLInputElement).value.trim(),
            phone: (root.querySelector('#sf-ph') as HTMLInputElement).value.trim(),
            email: (root.querySelector('#sf-em') as HTMLInputElement).value.trim(),
            panVatNumber: (root.querySelector('#sf-pan') as HTMLInputElement).value.trim(),
            address: (root.querySelector('#sf-addr') as HTMLInputElement).value.trim(),
            openingBalance: openBal,
            totalPurchased: openBal,
            totalPaid: 0,
            dueAmount: openBal,
            createdAt: nowIso,
            updatedAt: nowIso,
            version: 1,
          };
          await db.put('suppliers', sup);
          await enqueueSyncRecord('suppliers', sup.id, sup);
          await appendAuditLog({
            entityType: 'supplier',
            entityId: sup.id,
            action: 'CREATE_SUPPLIER',
            summary: `Registered supplier "${sup.name}"`,
            afterData: sup,
            user,
          });
          close();
          draftSupId = sup.id;
          showToast(`Supplier "${sup.name}" saved & selected!`, 'ok');
          await loadAll();
        });
      },
    });
  };

  const openMultiPickModal = () => {
    const selectedIds = new Set<string>();
    let filterText = '';

    openModal({
      title: `📦 ${lang === 'ne' ? 'एकैचोटि धेरै सामान छान्नुहोस् (Bulk Select)' : 'Add Multiple Products at Once (Unlimited)'}`,
      size: 'lg',
      bodyHtml: `
        <div class="grid" style="gap:10px;">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
            <input id="mp-search" type="text" class="input" style="flex:1;min-width:200px;" placeholder="🔍 Search name, generic, company, barcode..." />
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <button type="button" id="mp-sel-low" class="btn btn-soft btn-sm">Select Low / 0 Stock</button>
              <button type="button" id="mp-sel-all" class="btn btn-outline btn-sm">Select All</button>
              <button type="button" id="mp-sel-none" class="btn btn-outline btn-sm">Clear</button>
            </div>
          </div>
          <div id="mp-list" class="table-wrap" style="max-height:360px;overflow-y:auto;"></div>
        </div>`,
      footerHtml: `
        <button type="button" class="btn btn-outline" data-c>Cancel</button>
        <button type="button" class="btn btn-primary" id="mp-confirm">+ Add Selected (0)</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        const searchEl = root.querySelector('#mp-search') as HTMLInputElement;
        const listEl = root.querySelector('#mp-list') as HTMLElement;
        const confirmBtn = root.querySelector('#mp-confirm') as HTMLButtonElement;

        const updateCount = () => {
          confirmBtn.textContent = `+ Add Selected (${selectedIds.size})`;
        };

        const renderRows = () => {
          const q = filterText.trim().toLowerCase();
          const filtered = medicines.filter((m) => {
            if (!q) return true;
            const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
            return (
              m.name.toLowerCase().includes(q) ||
              mNe.includes(q) ||
              m.genericName.toLowerCase().includes(q) ||
              m.companyName.toLowerCase().includes(q) ||
              m.barcode.toLowerCase().includes(q)
            );
          });
          if (filtered.length === 0) {
            listEl.innerHTML = `<div style="text-align:center;color:#94a3b8;padding:24px;">No medicines match "${escHtml(filterText)}"</div>`;
            return;
          }
          listEl.innerHTML = `
            <table class="data-table">
              <thead><tr><th style="width:36px;"></th><th>Medicine / Generic</th><th>Current Stock</th><th>Buy / Pc</th><th>Sell / Pc</th></tr></thead>
              <tbody>
                ${filtered
                  .map((m) => {
                    const pcs = getMedStockPcs(m.id);
                    const isLow = pcs <= m.minStockPieces;
                    const checked = selectedIds.has(m.id);
                    const mNe = (m.nameNe || '').trim() || romanizedToNepali(m.name);
                    return `<tr style="cursor:pointer;${checked ? 'background:#fdf2f8;' : ''}" data-mprow="${m.id}">
                      <td><input type="checkbox" ${checked ? 'checked' : ''} data-mpchk="${m.id}" style="accent-color:#db2777;width:16px;height:16px;" /></td>
                      <td><strong>${escHtml(m.name)}</strong> <span style="color:#be185d;">${escHtml(m.strength)}</span>${mNe && mNe !== m.name ? `<div style="font-size:11px;font-weight:700;color:#831843;">${escHtml(mNe)}</div>` : ''}<div style="font-size:10.5px;color:#64748b;">${escHtml(m.genericName || m.companyName || '')}</div></td>
                      <td class="tabular-nums" style="font-weight:800;color:${pcs === 0 ? '#be123c' : isLow ? '#b45309' : '#047857'};">${escHtml(decomposeStockPieces(pcs, m).formatted)}</td>
                      <td class="tabular-nums">${cur} ${(m.purchasePricePiece || 0).toFixed(2)}</td>
                      <td class="tabular-nums">${cur} ${(m.piecePrice || 0).toFixed(2)}</td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>`;

          listEl.querySelectorAll<HTMLTableRowElement>('[data-mprow]').forEach((row) => {
            row.addEventListener('click', (e) => {
              const id = row.dataset.mprow!;
              const chk = row.querySelector(`[data-mpchk="${id}"]`) as HTMLInputElement;
              if (e.target !== chk) chk.checked = !chk.checked;
              if (chk.checked) selectedIds.add(id);
              else selectedIds.delete(id);
              row.style.background = chk.checked ? '#fdf2f8' : '';
              updateCount();
            });
          });
        };

        searchEl.addEventListener('input', () => {
          filterText = searchEl.value;
          renderRows();
        });
        root.querySelector('#mp-sel-low')?.addEventListener('click', () => {
          for (const m of medicines) {
            if (getMedStockPcs(m.id) <= m.minStockPieces) selectedIds.add(m.id);
          }
          renderRows();
          updateCount();
        });
        root.querySelector('#mp-sel-all')?.addEventListener('click', () => {
          const q = filterText.trim().toLowerCase();
          for (const m of medicines) {
            const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
            if (
              !q ||
              m.name.toLowerCase().includes(q) ||
              mNe.includes(q) ||
              m.genericName.toLowerCase().includes(q) ||
              m.companyName.toLowerCase().includes(q) ||
              m.barcode.toLowerCase().includes(q)
            ) {
              selectedIds.add(m.id);
            }
          }
          renderRows();
          updateCount();
        });
        root.querySelector('#mp-sel-none')?.addEventListener('click', () => {
          selectedIds.clear();
          renderRows();
          updateCount();
        });
        confirmBtn.addEventListener('click', () => {
          if (selectedIds.size === 0) {
            showToast('Select at least 1 product', 'err');
            return;
          }
          let added = 0;
          for (const id of selectedIds) {
            const med = getMed(id);
            if (!med) continue;
            draftItems.push(createLineForMedicine(med, draftItems.length + 1));
            added++;
          }
          close();
          showToast(`Added ${added} item(s)! Just update Batch No, Expiry Date & Qty.`, 'ok');
          paint();
        });

        renderRows();
        setTimeout(() => searchEl.focus(), 80);
      },
    });
  };

  const openPaySupplierModal = (sup: Supplier) => {
    openModal({
      title: `Pay Supplier — ${sup.name} (Due: ${cur} ${sup.dueAmount.toFixed(2)})`,
      size: 'sm',
      bodyHtml: `
        <form id="spay-form" class="grid">
          <div class="field"><label>Amount (Rs.) *</label><input id="sp-amt" type="number" step="0.01" min="1" class="input" value="${sup.dueAmount.toFixed(2)}" required /></div>
          <div class="field"><label>Payment Method</label>
            <select id="sp-meth" class="select">
              <option value="cash">Cash</option><option value="bank">Bank Transfer</option><option value="cheque">Cheque</option><option value="qr">QR</option>
            </select>
          </div>
          <div class="field"><label>Reference / Cheque No.</label><input id="sp-ref" class="input" /></div>
          <div class="field"><label>Notes</label><input id="sp-note" class="input" /></div>
        </form>`,
      footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="spay-form" class="btn btn-primary">Record Payment</button>`,
      onMount(root, close) {
        root.querySelector('[data-c]')?.addEventListener('click', close);
        root.querySelector('#spay-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await recordSupplierPaymentTransaction({
              supplierId: sup.id,
              amount: Number((root.querySelector('#sp-amt') as HTMLInputElement).value),
              paymentMethod: (root.querySelector('#sp-meth') as HTMLSelectElement).value as SupplierPayment['paymentMethod'],
              referenceNo: (root.querySelector('#sp-ref') as HTMLInputElement).value,
              notes: (root.querySelector('#sp-note') as HTMLInputElement).value,
              user,
            });
            close();
            showToast('Supplier payment recorded!', 'ok');
            await loadAll();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Payment failed', 'err');
          }
        });
      },
    });
  };

  const openPurchaseDetailModal = (p: Purchase) => {
    const totalPcs = p.items.reduce((s, it) => s + (it.totalPieces || 0), 0);
    const totalBoxes = p.items.reduce((s, it) => s + (it.boxQty || 0), 0);
    const totalStrips = p.items.reduce((s, it) => s + (it.stripQty || 0), 0);
    const totalLoose = p.items.reduce((s, it) => s + (it.pieceQty || 0), 0);
    const estSaleTotal = roundMoney(p.items.reduce((s, it) => s + (it.totalPieces || 0) * (it.sellingPricePiece || 0), 0));
    const estProfitTotal = roundMoney(estSaleTotal - p.grandTotal);
    const estMargin = estSaleTotal > 0 ? roundMoney((estProfitTotal / estSaleTotal) * 100) : 0;

    openModal({
      title: `📦 Purchase Details — #${p.purchaseInvoiceNumber}`,
      size: 'lg',
      bodyHtml: `
        <div class="grid" style="gap:12px;">
          <div class="card-pink" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;padding:10px 12px;">
            <div>
              <div style="font-weight:900;font-size:14px;color:#500724;">${escHtml(p.supplierName)}</div>
              <div style="font-size:11.5px;color:#64748b;">Date: ${escHtml(p.dateBs)} BS (${escHtml(p.dateAd)}) • By ${escHtml(p.createdByName)}</div>
            </div>
            <div style="text-align:right;" class="tabular-nums">
              <div style="font-size:12px;font-weight:800;color:#047857;">Stock Added: +${totalPcs} pcs (${totalBoxes}B + ${totalStrips}S + ${totalLoose}P)</div>
              <div style="font-size:12.5px;font-weight:900;color:#500724;">Cost: ${cur} ${p.grandTotal.toFixed(2)} • Paid: ${cur} ${p.paidAmount.toFixed(2)} • Due: ${cur} ${p.dueAmount.toFixed(2)}</div>
              <div style="font-size:11.5px;font-weight:800;color:${estProfitTotal >= 0 ? '#047857' : '#be123c'};">Est. Sale: ${cur} ${estSaleTotal.toFixed(2)} • Est. Profit: ${estProfitTotal >= 0 ? '+' : ''}${cur} ${estProfitTotal.toFixed(2)} (${estMargin.toFixed(1)}%)</div>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Medicine</th><th>Batch / Exp</th><th>Qty (B / S / P)</th><th>Total Added</th><th>Cost (Box / Pc)</th><th>Sell / Pc</th><th>Est. Profit</th><th>Line Total</th></tr></thead>
              <tbody>
                ${p.items
                  .map((it) => {
                    const lineSale = roundMoney((it.totalPieces || 0) * (it.sellingPricePiece || 0));
                    const lineProfit = roundMoney(lineSale - it.lineTotal);
                    const itNe = (it.medicineNameNe || '').trim() || romanizedToNepali(it.medicineName);
                    return `<tr>
                      <td><strong>${escHtml(it.medicineName)}</strong>${itNe && itNe !== it.medicineName ? `<div style="font-size:11px;font-weight:700;color:#831843;">${escHtml(itNe)}</div>` : ''}</td>
                      <td class="mono">${escHtml(it.batchNumber)}<div style="font-size:10.5px;color:#64748b;">Exp: ${escHtml(it.expiryDate)}</div></td>
                      <td class="tabular-nums">${it.boxQty || 0}B + ${it.stripQty || 0}S + ${it.pieceQty || 0}P</td>
                      <td class="tabular-nums"><strong style="color:#047857;">+${it.totalPieces} pcs</strong></td>
                      <td class="tabular-nums">${cur} ${(it.purchasePricePerBox || 0).toFixed(2)}/Box<div style="font-size:10.5px;color:#64748b;">${cur} ${it.purchasePricePerPiece.toFixed(2)}/pc</div></td>
                      <td class="tabular-nums">${cur} ${(it.sellingPricePiece || 0).toFixed(2)}</td>
                      <td class="tabular-nums" style="font-weight:800;color:${lineProfit >= 0 ? '#047857' : '#be123c'};">${lineProfit >= 0 ? '+' : ''}${cur} ${lineProfit.toFixed(2)}</td>
                      <td class="tabular-nums"><strong>${cur} ${it.lineTotal.toFixed(2)}</strong></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>`,
      footerHtml: `
        <button type="button" class="btn btn-soft" data-bc-pur>🏷 Print Barcodes</button>
        <button type="button" class="btn btn-primary" data-close>Close</button>`,
      onMount(root, close) {
        root.querySelector('[data-close]')?.addEventListener('click', close);
        root.querySelector('[data-bc-pur]')?.addEventListener('click', () => printPurchaseBarcodes(p));
      },
    });
  };

  const paint = () => {
    container.innerHTML = `
      <div class="grid" style="gap:12px;">
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:10px 14px;">
          <div class="tabs-bar" style="margin:0;">
            <button type="button" class="tab-btn ${activeTab === 'new_purchase' ? 'active' : ''}" data-pt="new_purchase">➕ ${lang === 'ne' ? 'नयाँ खरिद Entry' : 'New Purchase Entry'}</button>
            <button type="button" class="tab-btn ${activeTab === 'history' ? 'active' : ''}" data-pt="history">📋 ${lang === 'ne' ? 'खरिद हिस्ट्री' : 'Purchase History'} (${purchases.length})</button>
            <button type="button" class="tab-btn ${activeTab === 'suppliers' ? 'active' : ''}" data-pt="suppliers">🏢 ${lang === 'ne' ? 'सप्लायर र लेजर' : 'Suppliers & Ledger'} (${suppliers.length})</button>
          </div>
          <button type="button" id="btn-new-sup" class="btn btn-primary btn-sm">+ ${lang === 'ne' ? 'नयाँ सप्लायर' : 'Add Supplier'}</button>
        </div>
        <div id="pur-body"></div>
      </div>`;

    container.querySelector('#btn-new-sup')?.addEventListener('click', openAddSupplierModal);
    container.querySelectorAll<HTMLButtonElement>('[data-pt]').forEach((b) => {
      b.addEventListener('click', () => {
        activeTab = b.dataset.pt as typeof activeTab;
        paint();
      });
    });

    const body = container.querySelector('#pur-body') as HTMLElement;

    if (activeTab === 'new_purchase') {
      const agg = getDraftAggregates();
      const effPaid =
        paymentMode === 'cash'
          ? agg.grandTotal
          : paymentMode === 'credit'
          ? 0
          : draftPaidStr === ''
          ? 0
          : roundMoney(Math.max(0, Math.min(agg.grandTotal, Number(draftPaidStr) || 0)));
      const dueAmt = roundMoney(Math.max(0, agg.grandTotal - effPaid));

      body.innerHTML = `
        <div class="grid" style="gap:12px;">
          ${
            medicines.length === 0
              ? `<div class="card" style="background:#fffbeb;border:1.5px solid #fde68a;color:#92400e;font-size:12.5px;font-weight:700;">
                  ⚠ ${lang === 'ne' ? 'पहिले "औषधिहरू (Medicines)" मेनुमा गएर सामान/औषधि थप्नुहोस्, त्यसपछि यहाँबाट एकैचोटि जति पनि स्टक थप्न सकिन्छ।' : 'No medicines added yet. First add products once in the "Medicines" tab — then purchase unlimited items here easily!'}
                </div>`
              : ''
          }
          <div class="card grid" style="gap:10px;">
            <div class="grid grid-3">
              <div class="field"><label>Supplier *</label>
                <div style="display:flex;gap:6px;">
                  <select id="pe-sup" class="select" style="flex:1;min-width:0;">
                    <option value="">-- Select Supplier --</option>
                    ${suppliers.map((s) => `<option value="${s.id}" ${draftSupId === s.id ? 'selected' : ''}>${escHtml(s.name)} (${escHtml(s.phone)})</option>`).join('')}
                  </select>
                  <button type="button" id="pe-quick-sup" class="btn btn-soft btn-sm" title="Add Supplier">+ New</button>
                </div>
              </div>
              <div class="field"><label>Purchase Invoice No. *</label>
                <div style="display:flex;gap:6px;">
                  <input id="pe-inv" class="input mono" style="flex:1;min-width:0;" value="${escHtml(draftInvNo)}" placeholder="SUP-INV-001" />
                  <button type="button" id="pe-auto-inv" class="btn btn-outline btn-sm" title="Auto Invoice Number">Auto</button>
                </div>
              </div>
              <div class="field">
                <label>${lang === 'ne' ? 'भुक्तानी प्रकार (Payment Mode)' : 'Payment Mode'}</label>
                <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                  <button type="button" class="btn btn-sm ${paymentMode === 'cash' ? 'btn-primary' : 'btn-outline'}" data-pmode="cash">💵 ${lang === 'ne' ? 'नगद' : 'Cash'}</button>
                  <button type="button" class="btn btn-sm ${paymentMode === 'credit' ? 'btn-primary' : 'btn-outline'}" data-pmode="credit">📋 ${lang === 'ne' ? 'उधारो' : 'Credit'}</button>
                  <button type="button" class="btn btn-sm ${paymentMode === 'partial' ? 'btn-primary' : 'btn-outline'}" data-pmode="partial">🌗 ${lang === 'ne' ? 'आंशिक' : 'Partial'}</button>
                </div>
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;">
              <div id="pe-date-host" style="flex:1;min-width:260px;"></div>
              <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
                <div class="field" style="width:150px;">
                  <label>${lang === 'ne' ? 'अहिले तिरेको (Paid)' : 'Paid Now (Rs.)'}</label>
                  <input id="pe-paid" type="number" step="0.01" min="0" class="input tabular-nums" value="${effPaid.toFixed(2)}" ${paymentMode !== 'partial' ? 'readonly style="background:#f8fafc;"' : ''} />
                </div>
                <div>
                  <div style="font-size:10.5px;color:#64748b;font-weight:700;">${lang === 'ne' ? 'बाँकी (Due)' : 'Due Balance'}</div>
                  <div id="pe-due-val" class="tabular-nums" style="font-size:15px;font-weight:900;color:${dueAmt > 0 ? '#be123c' : '#047857'};">${cur} ${dueAmt.toFixed(2)}</div>
                </div>
              </div>
            </div>
          </div>

          <!-- SUPER FAST BULK ADD BAR (Add Unlimited Products in Seconds!) -->
          <div class="card-pink grid" style="gap:8px;padding:12px;">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
              <strong style="font-size:13px;color:#831843;">⚡ ${
                lang === 'ne'
                  ? 'छिटो सामान थप्नुहोस् (एकपटकमा जति पनि — Batch & Expiry मात्र बदल्नुहोस्)'
                  : 'Quick Add Unlimited Items (Just change Batch No, Expiry Date & Qty in table below!)'
              }</strong>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${purchases.length > 0 ? `<button type="button" id="pe-repeat-last" class="btn btn-outline btn-sm">↻ Repeat Last Purchase</button>` : ''}
                <button type="button" id="pe-bulk-pick" class="btn btn-primary btn-sm">📦 + Add Multiple Items</button>
              </div>
            </div>
            <div style="position:relative;">
              <input id="pe-quick-search" type="text" class="input" value="${escHtml(quickSearch)}" placeholder="🔍 Search Medicine Name, Generic or Scan Barcode → press Enter or click to add instantly..." autocomplete="off" />
              <div id="pe-search-results" style="display:none;position:absolute;left:0;right:0;top:100%;margin-top:4px;background:#fff;border:1.5px solid #f472b6;border-radius:10px;box-shadow:0 10px 25px rgba(131,24,67,0.15);z-index:40;max-height:240px;overflow-y:auto;"></div>
            </div>
          </div>

          <!-- INLINE EDITABLE UNLIMITED ITEMS TABLE -->
          <div class="card">
            <div class="section-head" style="flex-wrap:wrap;gap:8px;">
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
                <h3 class="section-title">Purchase Items (${draftItems.length})</h3>
                <span id="pe-sum-stock" class="badge badge-green">📦 +${agg.totalPcs} pcs (${agg.totalBoxes}B + ${agg.totalStrips}S + ${agg.totalLoose}P)</span>
              </div>
              <div id="pe-sum-money" style="display:flex;flex-wrap:wrap;gap:12px;font-size:12.5px;font-weight:800;" class="tabular-nums">
                <span style="color:#500724;">Cost: ${cur} ${agg.grandTotal.toFixed(2)}</span>
                <span style="color:#0369a1;">Est. Sale: ${cur} ${agg.estSale.toFixed(2)}</span>
                <span style="color:${agg.estProfit >= 0 ? '#047857' : '#be123c'};">Est. Profit: ${agg.estProfit >= 0 ? '+' : ''}${cur} ${agg.estProfit.toFixed(2)} (${agg.estMarginPct.toFixed(1)}%)</span>
              </div>
            </div>

            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="min-width:170px;">Medicine (Stock)</th>
                    <th style="width:120px;">Batch No *</th>
                    <th style="width:130px;">Expiry Date *</th>
                    <th style="min-width:185px;">Qty (Box / Strip / Pc)</th>
                    <th style="min-width:165px;">Buy Cost (Box / Pc)</th>
                    <th style="width:105px;">Total Pcs</th>
                    <th style="width:120px;">Est. Profit</th>
                    <th style="width:105px;">Line Total</th>
                    <th style="width:70px;text-align:right;"></th>
                  </tr>
                </thead>
                <tbody id="pe-rows-body">
                  ${
                    draftItems.length === 0
                      ? `<tr><td colspan="9" style="text-align:center;color:#94a3b8;padding:28px;font-size:12.5px;">Search a medicine above or click <strong>"📦 + Add Multiple Items"</strong> to add unlimited products in one go.</td></tr>`
                      : draftItems
                          .map((it, idx) => {
                            const med = getMed(it.medicineId);
                            const hasBox = med ? med.hasBox : true;
                            const hasStrip = med ? med.hasStrip : true;
                            const unitName = med?.baseUnitName || 'Pc';
                            const curPcs = getMedStockPcs(it.medicineId);
                            const estLineSale = roundMoney(it.totalPieces * (it.sellingPricePiece || 0));
                            const estLineProfit = roundMoney(estLineSale - it.lineTotal);
                            const pct = estLineSale > 0 ? roundMoney((estLineProfit / estLineSale) * 100) : 0;
                            const itNe = (it.medicineNameNe || '').trim() || romanizedToNepali(it.medicineName);
                            return `<tr data-row="${it.lineId}">
                              <td>
                                <div style="font-weight:800;font-size:12px;color:#0f172a;">${idx + 1}. ${escHtml(it.medicineName)}</div>
                                ${itNe && itNe !== it.medicineName ? `<div style="font-size:11px;font-weight:700;color:#831843;">${escHtml(itNe)}</div>` : ''}
                                <div style="font-size:10.5px;color:#64748b;">Stock: ${curPcs} pcs • Sell: ${cur}${(it.sellingPricePiece || 0).toFixed(2)}/${escHtml(unitName)}</div>
                              </td>
                              <td><input type="text" class="input mono" style="padding:4px 6px;font-size:11.5px;" data-fld="batch" data-idx="${idx}" value="${escHtml(it.batchNumber)}" /></td>
                              <td><input type="date" class="input" style="padding:4px 5px;font-size:11.5px;" data-fld="exp" data-idx="${idx}" value="${escHtml(it.expiryDate)}" /></td>
                              <td>
                                <div style="display:flex;gap:4px;align-items:center;">
                                  ${hasBox ? `<label style="font-size:9.5px;color:#64748b;display:flex;flex-direction:column;">Box<input type="number" min="0" class="input tabular-nums" style="width:54px;padding:3px 5px;font-size:11.5px;" data-fld="box" data-idx="${idx}" value="${it.boxQty}" /></label>` : ''}
                                  ${hasStrip ? `<label style="font-size:9.5px;color:#64748b;display:flex;flex-direction:column;">Strip<input type="number" min="0" class="input tabular-nums" style="width:54px;padding:3px 5px;font-size:11.5px;" data-fld="strip" data-idx="${idx}" value="${it.stripQty}" /></label>` : ''}
                                  <label style="font-size:9.5px;color:#64748b;display:flex;flex-direction:column;">${escHtml(unitName.slice(0, 5))}<input type="number" min="0" class="input tabular-nums" style="width:54px;padding:3px 5px;font-size:11.5px;" data-fld="piece" data-idx="${idx}" value="${it.pieceQty}" /></label>
                                </div>
                              </td>
                              <td>
                                <div style="display:flex;gap:4px;align-items:center;">
                                  ${hasBox ? `<label style="font-size:9.5px;color:#64748b;display:flex;flex-direction:column;">/Box<input type="number" step="0.01" min="0" class="input tabular-nums" style="width:72px;padding:3px 5px;font-size:11.5px;" data-fld="costbox" data-idx="${idx}" value="${it.purchasePricePerBox}" /></label>` : ''}
                                  <label style="font-size:9.5px;color:#64748b;display:flex;flex-direction:column;">/Pc<input type="number" step="0.01" min="0" class="input tabular-nums" style="width:72px;padding:3px 5px;font-size:11.5px;" data-fld="costpc" data-idx="${idx}" value="${it.purchasePricePerPiece}" /></label>
                                </div>
                              </td>
                              <td class="tabular-nums" id="row-pcs-${idx}" style="font-weight:800;color:#047857;">+${it.totalPieces} pcs</td>
                              <td class="tabular-nums" id="row-prof-${idx}" style="font-weight:800;font-size:11.5px;color:${estLineProfit >= 0 ? '#047857' : '#be123c'};">${estLineProfit >= 0 ? '+' : ''}${cur} ${estLineProfit.toFixed(0)}<div style="font-size:10px;">${pct.toFixed(1)}%</div></td>
                              <td class="tabular-nums" id="row-tot-${idx}" style="font-weight:900;">${cur} ${it.lineTotal.toFixed(2)}</td>
                              <td style="text-align:right;white-space:nowrap;">
                                <button type="button" class="btn btn-outline btn-sm" style="padding:3px 6px;" title="Duplicate Row (2nd Batch)" data-dup="${idx}">⧉</button>
                                <button type="button" class="btn btn-danger-soft btn-sm" style="padding:3px 6px;" title="Remove" data-rml="${it.lineId}">✕</button>
                              </td>
                            </tr>`;
                          })
                          .join('')
                  }
                </tbody>
              </table>
            </div>

            <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                ${draftItems.length > 0 ? `<button type="button" id="pe-clear" class="btn btn-danger-soft btn-sm">Clear List</button>` : ''}
                <span style="font-size:11.5px;color:#64748b;font-weight:600;">
                  ${lang === 'ne' ? 'सेभ गर्दा सबै सामानको स्टक स्वतः बढ्छ।' : 'All rows are saved atomically into stock & supplier ledger.'}
                </span>
              </div>
              <button type="button" id="pe-save" class="btn btn-primary" ${draftItems.length === 0 ? 'disabled' : ''}>
                ✓ ${lang === 'ne' ? 'खरिद सेभ गर्नुहोस् (स्टक स्वतः बढ्छ)' : `Save Purchase (${draftItems.length} items) & Auto-Add Stock`}
              </button>
            </div>
          </div>
        </div>`;

      mountDualDatePicker(
        body.querySelector('#pe-date-host') as HTMLElement,
        lang === 'ne' ? 'खरिद मिति (Purchase Date - BS & AD)' : 'Purchase Date (BS & AD)',
        purDateAd,
        lang,
        (ad, bs) => {
          purDateAd = ad;
          purDateBs = bs;
        }
      );

      // Helper to refresh live row & header totals without losing input focus!
      const refreshTotalsOnly = (rowIdx?: number) => {
        if (rowIdx !== undefined) {
          const it = draftItems[rowIdx];
          if (it) {
            const pcsCell = body.querySelector(`#row-pcs-${rowIdx}`);
            const profCell = body.querySelector(`#row-prof-${rowIdx}`);
            const totCell = body.querySelector(`#row-tot-${rowIdx}`);
            if (pcsCell) pcsCell.textContent = `+${it.totalPieces} pcs`;
            if (totCell) totCell.textContent = `${cur} ${it.lineTotal.toFixed(2)}`;
            if (profCell) {
              const estLineSale = roundMoney(it.totalPieces * (it.sellingPricePiece || 0));
              const estLineProfit = roundMoney(estLineSale - it.lineTotal);
              const pct = estLineSale > 0 ? roundMoney((estLineProfit / estLineSale) * 100) : 0;
              profCell.setAttribute('style', `font-weight:800;font-size:11.5px;color:${estLineProfit >= 0 ? '#047857' : '#be123c'};`);
              profCell.innerHTML = `${estLineProfit >= 0 ? '+' : ''}${cur} ${estLineProfit.toFixed(0)}<div style="font-size:10px;">${pct.toFixed(1)}%</div>`;
            }
          }
        }
        const a = getDraftAggregates();
        const stockBadge = body.querySelector('#pe-sum-stock');
        if (stockBadge) stockBadge.textContent = `📦 +${a.totalPcs} pcs (${a.totalBoxes}B + ${a.totalStrips}S + ${a.totalLoose}P)`;
        const moneyEl = body.querySelector('#pe-sum-money');
        if (moneyEl) {
          moneyEl.innerHTML = `
            <span style="color:#500724;">Cost: ${cur} ${a.grandTotal.toFixed(2)}</span>
            <span style="color:#0369a1;">Est. Sale: ${cur} ${a.estSale.toFixed(2)}</span>
            <span style="color:${a.estProfit >= 0 ? '#047857' : '#be123c'};">Est. Profit: ${a.estProfit >= 0 ? '+' : ''}${cur} ${a.estProfit.toFixed(2)} (${a.estMarginPct.toFixed(1)}%)</span>`;
        }
        const paidInput = body.querySelector('#pe-paid') as HTMLInputElement | null;
        const nextPaid =
          paymentMode === 'cash'
            ? a.grandTotal
            : paymentMode === 'credit'
            ? 0
            : roundMoney(Math.max(0, Math.min(a.grandTotal, Number(draftPaidStr) || 0)));
        if (paidInput && paymentMode !== 'partial') paidInput.value = nextPaid.toFixed(2);
        const nextDue = roundMoney(Math.max(0, a.grandTotal - nextPaid));
        const dueEl = body.querySelector<HTMLElement>('#pe-due-val');
        if (dueEl) {
          dueEl.textContent = `${cur} ${nextDue.toFixed(2)}`;
          dueEl.style.color = nextDue > 0 ? '#be123c' : '#047857';
        }
      };

      // Quick search dropdown (instant unlimited add)
      const qInput = body.querySelector('#pe-quick-search') as HTMLInputElement;
      const qRes = body.querySelector('#pe-search-results') as HTMLElement;
      const renderQuickResults = () => {
        const q = qInput.value.trim().toLowerCase();
        if (!q) {
          qRes.style.display = 'none';
          return;
        }
        const hits = medicines
          .filter((m) => {
            const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
            return (
              m.name.toLowerCase().includes(q) ||
              mNe.includes(q) ||
              m.genericName.toLowerCase().includes(q) ||
              m.companyName.toLowerCase().includes(q) ||
              m.barcode.toLowerCase().includes(q)
            );
          })
          .slice(0, 15);
        if (hits.length === 0) {
          qRes.innerHTML = `<div style="padding:10px 12px;font-size:12px;color:#94a3b8;">No medicine found for "${escHtml(qInput.value)}"</div>`;
        } else {
          qRes.innerHTML = hits
            .map((m) => {
              const pcs = getMedStockPcs(m.id);
              const mNe = (m.nameNe || '').trim() || romanizedToNepali(m.name);
              return `<button type="button" data-qadd="${m.id}" style="width:100%;text-align:left;border:none;border-bottom:1px solid #fce7f3;background:#fff;padding:8px 12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <span><strong style="color:#0f172a;">${escHtml(m.name)}</strong>${mNe && mNe !== m.name ? ` <span style="font-size:11.5px;font-weight:700;color:#831843;">/ ${escHtml(mNe)}</span>` : ''} <span style="color:#be185d;">${escHtml(m.strength)}</span> <span style="font-size:11px;color:#64748b;">${escHtml(m.genericName || '')}</span></span>
                <span class="tabular-nums" style="font-size:11px;font-weight:800;color:${pcs > 0 ? '#047857' : '#be123c'};">Stock: ${pcs} pcs • + Add</span>
              </button>`;
            })
            .join('');
          qRes.querySelectorAll<HTMLButtonElement>('[data-qadd]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const med = getMed(btn.dataset.qadd!);
              if (!med) return;
              draftItems.push(createLineForMedicine(med, draftItems.length + 1));
              quickSearch = '';
              showToast(`Added ${med.name} — change Batch/Expiry/Qty below`, 'ok');
              paint();
              setTimeout(() => (container.querySelector('#pe-quick-search') as HTMLInputElement | null)?.focus(), 40);
            });
          });
        }
        qRes.style.display = 'block';
      };

      qInput.addEventListener('input', () => {
        quickSearch = qInput.value;
        renderQuickResults();
      });
      qInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = qInput.value.trim().toLowerCase();
          if (!q) return;
          const exact =
            medicines.find((m) => m.barcode && m.barcode.toLowerCase() === q) ||
            medicines.find((m) => {
              const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
              return m.name.toLowerCase().includes(q) || mNe.includes(q) || m.genericName.toLowerCase().includes(q);
            });
          if (exact) {
            draftItems.push(createLineForMedicine(exact, draftItems.length + 1));
            quickSearch = '';
            showToast(`Added ${exact.name}`, 'ok');
            paint();
            setTimeout(() => (container.querySelector('#pe-quick-search') as HTMLInputElement | null)?.focus(), 40);
          }
        }
      });

      body.querySelector('#pe-bulk-pick')?.addEventListener('click', openMultiPickModal);
      body.querySelector('#pe-repeat-last')?.addEventListener('click', () => {
        const last = purchases[0];
        if (!last) return;
        let added = 0;
        for (const oldIt of last.items) {
          const med = getMed(oldIt.medicineId);
          if (!med) continue;
          draftItems.push(
            createLineForMedicine(med, draftItems.length + 1, {
              boxQty: oldIt.boxQty,
              stripQty: oldIt.stripQty,
              pieceQty: oldIt.pieceQty,
              purchasePricePerPiece: oldIt.purchasePricePerPiece,
              batchNumber: makeAutoBatchNo(draftItems.length + 1),
              expiryDate: expDef,
            })
          );
          added++;
        }
        if (added > 0) {
          draftSupId = draftSupId || last.supplierId;
          showToast(`Loaded ${added} item(s) from #${last.purchaseInvoiceNumber} — update Batch & Expiry!`, 'ok');
          paint();
        }
      });

      body.querySelector('#pe-quick-sup')?.addEventListener('click', openAddSupplierModal);
      body.querySelector('#pe-auto-inv')?.addEventListener('click', () => {
        draftInvNo = makeAutoInvNo();
        (body.querySelector('#pe-inv') as HTMLInputElement).value = draftInvNo;
      });
      body.querySelector('#pe-sup')?.addEventListener('change', (e) => {
        draftSupId = (e.target as HTMLSelectElement).value;
      });
      body.querySelector('#pe-inv')?.addEventListener('input', (e) => {
        draftInvNo = (e.target as HTMLInputElement).value;
      });
      body.querySelectorAll<HTMLButtonElement>('[data-pmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          paymentMode = btn.dataset.pmode as typeof paymentMode;
          const a = getDraftAggregates();
          if (paymentMode === 'cash') draftPaidStr = a.grandTotal.toFixed(2);
          else if (paymentMode === 'credit') draftPaidStr = '0';
          paint();
        });
      });
      body.querySelector('#pe-paid')?.addEventListener('input', (e) => {
        if (paymentMode !== 'partial') return;
        draftPaidStr = (e.target as HTMLInputElement).value;
        refreshTotalsOnly();
      });

      // Inline table edit handlers (Batch, Expiry, Box, Strip, Piece, Cost/Box, Cost/Pc)
      body.querySelectorAll<HTMLInputElement>('[data-fld]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const idx = Number(inp.dataset.idx);
          const fld = inp.dataset.fld!;
          const it = draftItems[idx];
          const med = it ? getMed(it.medicineId) : undefined;
          if (!it || !med) return;

          if (fld === 'batch') it.batchNumber = inp.value;
          else if (fld === 'exp') it.expiryDate = inp.value;
          else if (fld === 'box') it.boxQty = Number(inp.value) || 0;
          else if (fld === 'strip') it.stripQty = Number(inp.value) || 0;
          else if (fld === 'piece') it.pieceQty = Number(inp.value) || 0;
          else if (fld === 'costbox') {
            const boxCost = Math.max(0, Number(inp.value) || 0);
            it.purchasePricePerBox = boxCost;
            it.purchasePricePerPiece = roundMoney(boxCost / Math.max(1, med.piecesPerBox || 1));
            const pcInp = body.querySelector<HTMLInputElement>(`[data-fld="costpc"][data-idx="${idx}"]`);
            if (pcInp) pcInp.value = String(it.purchasePricePerPiece);
          } else if (fld === 'costpc') {
            const pcCost = Math.max(0, Number(inp.value) || 0);
            it.purchasePricePerPiece = pcCost;
            it.purchasePricePerBox = roundMoney(pcCost * Math.max(1, med.piecesPerBox || 1));
            const bxInp = body.querySelector<HTMLInputElement>(`[data-fld="costbox"][data-idx="${idx}"]`);
            if (bxInp) bxInp.value = String(it.purchasePricePerBox);
          }

          recomputeLine(it);
          refreshTotalsOnly(idx);
        });
      });

      body.querySelectorAll<HTMLButtonElement>('[data-dup]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.dup);
          const src = draftItems[idx];
          const med = src ? getMed(src.medicineId) : undefined;
          if (!src || !med) return;
          draftItems.splice(idx + 1, 0, createLineForMedicine(med, draftItems.length + 1, {
            boxQty: src.boxQty,
            stripQty: src.stripQty,
            pieceQty: src.pieceQty,
            purchasePricePerPiece: src.purchasePricePerPiece,
            expiryDate: src.expiryDate,
          }));
          paint();
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-rml]').forEach((b) => {
        b.addEventListener('click', () => {
          draftItems = draftItems.filter((x) => x.lineId !== b.dataset.rml);
          paint();
        });
      });
      body.querySelector('#pe-clear')?.addEventListener('click', () => {
        draftItems = [];
        paint();
      });

      body.querySelector('#pe-save')?.addEventListener('click', async () => {
        const supId = (body.querySelector('#pe-sup') as HTMLSelectElement).value;
        const invNo = (body.querySelector('#pe-inv') as HTMLInputElement).value.trim() || makeAutoInvNo();
        if (!supId) {
          showToast('Select a Supplier first (or click "+ New" next to Supplier)', 'err');
          (body.querySelector('#pe-sup') as HTMLSelectElement)?.focus();
          return;
        }
        const validItems = draftItems.filter((it) => it.totalPieces > 0);
        if (validItems.length === 0) {
          showToast('All items have 0 quantity! Enter Boxes / Strips / Pieces.', 'err');
          return;
        }
        validItems.forEach((it, i) => {
          if (!it.batchNumber.trim()) it.batchNumber = makeAutoBatchNo(i + 1);
          if (!it.expiryDate) it.expiryDate = expDef;
          recomputeLine(it);
        });
        const finalGrandTotal = roundMoney(validItems.reduce((s, i) => s + i.lineTotal, 0));
        const totalStockAdded = validItems.reduce((s, i) => s + i.totalPieces, 0);
        const paidAmt =
          paymentMode === 'cash'
            ? finalGrandTotal
            : paymentMode === 'credit'
            ? 0
            : Math.max(0, Number((body.querySelector('#pe-paid') as HTMLInputElement).value) || 0);

        try {
          const savedPur = await createPurchaseTransaction({
            supplierId: supId,
            purchaseInvoiceNumber: invNo,
            dateAd: purDateAd,
            dateBs: purDateBs,
            items: validItems,
            paidAmount: paidAmt,
            notes: paymentMode === 'credit' ? 'Credit purchase' : paymentMode === 'cash' ? 'Cash purchase' : 'Partial payment purchase',
            user,
          });
          draftItems = [];
          draftInvNo = '';
          draftPaidStr = '';
          paymentMode = 'cash';
          showToast(`Purchase saved! ${validItems.length} item(s), +${totalStockAdded} pcs added to Stock.`, 'ok');
          activeTab = 'history';
          await loadAll();
          openModal({
            title: `✓ Purchase Saved — #${savedPur.purchaseInvoiceNumber}`,
            size: 'sm',
            bodyHtml: `<div style="font-size:13px;line-height:1.5;">
              <strong>${validItems.length} item(s)</strong> added to stock (<strong>+${totalStockAdded} pcs</strong>).<br/>
              Total Cost: <strong>${cur} ${savedPur.grandTotal.toFixed(2)}</strong><br/>
              Would you like to print barcode labels (Zebra 52×25mm / A4) now?
            </div>`,
            footerHtml: `
              <button type="button" class="btn btn-outline" data-skip>Done</button>
              <button type="button" class="btn btn-primary" data-print-bc>🏷 Print Barcodes</button>`,
            onMount(r, cl) {
              r.querySelector('[data-skip]')?.addEventListener('click', cl);
              r.querySelector('[data-print-bc]')?.addEventListener('click', () => {
                cl();
                printPurchaseBarcodes(savedPur);
              });
            },
          });
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Purchase failed', 'err');
        }
      });
      return;
    }

    if (activeTab === 'history') {
      const cashTotal = roundMoney(purchases.filter((p) => p.paymentStatus === 'paid').reduce((s, p) => s + p.grandTotal, 0));
      const creditDueTotal = roundMoney(purchases.reduce((s, p) => s + p.dueAmount, 0));
      const filteredPurchases = purchases.filter((p) => {
        if (historyFilter === 'cash') return p.paymentStatus === 'paid';
        if (historyFilter === 'credit') return p.paymentStatus === 'credit';
        if (historyFilter === 'partial') return p.paymentStatus === 'partial';
        return true;
      });
      body.innerHTML = `
        <div class="grid" style="gap:10px;">
          <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:10px 14px;">
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <button type="button" class="btn btn-sm ${historyFilter === 'all' ? 'btn-primary' : 'btn-outline'}" data-pf="all">All (${purchases.length})</button>
              <button type="button" class="btn btn-sm ${historyFilter === 'cash' ? 'btn-primary' : 'btn-outline'}" data-pf="cash">💵 Cash</button>
              <button type="button" class="btn btn-sm ${historyFilter === 'credit' ? 'btn-primary' : 'btn-outline'}" data-pf="credit">📋 Credit</button>
              <button type="button" class="btn btn-sm ${historyFilter === 'partial' ? 'btn-primary' : 'btn-outline'}" data-pf="partial">🌗 Partial</button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;" class="tabular-nums">
              <span style="color:#047857;font-weight:800;">Cash Paid: ${cur} ${cashTotal.toFixed(2)}</span>
              <span style="color:#be123c;font-weight:800;">Credit Due: ${cur} ${creditDueTotal.toFixed(2)}</span>
            </div>
          </div>
          <div class="card table-wrap">
            <table class="data-table">
              <thead><tr><th>Purchase Inv</th><th>Supplier</th><th>BS / AD Date</th><th>Stock Received (Box / Strip / Pcs)</th><th>Cost / Est. Profit</th><th>Paid / Due</th><th>Mode</th><th style="text-align:right;">Actions</th></tr></thead>
              <tbody>
                ${
                  filteredPurchases.length === 0
                    ? `<tr><td colspan="8" style="text-align:center;color:#94a3b8;padding:26px;">No purchases found</td></tr>`
                    : filteredPurchases
                        .map((p) => {
                          const totalPcs = p.items.reduce((s, it) => s + (it.totalPieces || 0), 0);
                          const totalB = p.items.reduce((s, it) => s + (it.boxQty || 0), 0);
                          const totalS = p.items.reduce((s, it) => s + (it.stripQty || 0), 0);
                          const totalP = p.items.reduce((s, it) => s + (it.pieceQty || 0), 0);
                          const estSale = roundMoney(p.items.reduce((s, it) => s + (it.totalPieces || 0) * (it.sellingPricePiece || 0), 0));
                          const estProfit = roundMoney(estSale - p.grandTotal);
                          const previewLines = p.items
                            .slice(0, 2)
                            .map((it) => {
                              const uParts: string[] = [];
                              if (it.boxQty > 0) uParts.push(`${it.boxQty}B`);
                              if (it.stripQty > 0) uParts.push(`${it.stripQty}S`);
                              if (it.pieceQty > 0) uParts.push(`${it.pieceQty}P`);
                              const itNe = (it.medicineNameNe || '').trim() || romanizedToNepali(it.medicineName);
                              const label = itNe && itNe !== it.medicineName ? `${escHtml(it.medicineName)} (${escHtml(itNe)})` : escHtml(it.medicineName);
                              return `${label}: ${uParts.join('+') || '0'} (${it.totalPieces} pcs)`;
                            })
                            .join(' • ');
                          const extraCount = p.items.length > 2 ? ` +${p.items.length - 2} more` : '';
                          return `<tr>
                            <td class="mono" style="font-weight:800;color:#be185d;">${escHtml(p.purchaseInvoiceNumber)}</td>
                            <td><strong>${escHtml(p.supplierName)}</strong></td>
                            <td class="tabular-nums">${escHtml(p.dateBs)} BS<div style="font-size:10.5px;color:#64748b;">${escHtml(p.dateAd)}</div></td>
                            <td>
                              <div class="tabular-nums" style="font-weight:800;color:#047857;">+${totalPcs} pcs <span style="font-weight:700;color:#475569;font-size:11px;">(${totalB}B + ${totalS}S + ${totalP}P • ${p.items.length} ${p.items.length === 1 ? 'item' : 'items'})</span></div>
                              <div style="font-size:11px;color:#64748b;margin-top:2px;">${previewLines}${extraCount}</div>
                            </td>
                            <td class="tabular-nums">
                              <strong>${cur} ${p.grandTotal.toFixed(2)}</strong>
                              <div style="font-size:10.5px;font-weight:700;color:${estProfit >= 0 ? '#047857' : '#be123c'};">Est. Profit: ${estProfit >= 0 ? '+' : ''}${cur} ${estProfit.toFixed(0)}</div>
                            </td>
                            <td class="tabular-nums">
                              <div style="color:#047857;">Paid: ${cur} ${p.paidAmount.toFixed(2)}</div>
                              <div style="color:${p.dueAmount > 0 ? '#be123c' : '#64748b'};font-weight:700;font-size:11px;">Due: ${cur} ${p.dueAmount.toFixed(2)}</div>
                            </td>
                            <td><span class="badge ${
                              p.paymentStatus === 'paid'
                                ? 'badge-green'
                                : p.paymentStatus === 'credit'
                                ? 'badge-red'
                                : 'badge-amber'
                            }">${p.paymentStatus === 'paid' ? 'CASH' : p.paymentStatus.toUpperCase()}</span></td>
                            <td style="text-align:right;white-space:nowrap;">
                              <button type="button" class="btn btn-outline btn-sm" data-bcpur="${p.id}" title="Print Barcodes">🏷</button>
                              <button type="button" class="btn btn-soft btn-sm" data-viewpur="${p.id}">View</button>
                            </td>
                          </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>`;
      body.querySelectorAll<HTMLButtonElement>('[data-pf]').forEach((b) => {
        b.addEventListener('click', () => {
          historyFilter = b.dataset.pf as typeof historyFilter;
          paint();
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-viewpur]').forEach((b) => {
        b.addEventListener('click', () => {
          const pur = purchases.find((x) => x.id === b.dataset.viewpur);
          if (pur) openPurchaseDetailModal(pur);
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-bcpur]').forEach((b) => {
        b.addEventListener('click', () => {
          const pur = purchases.find((x) => x.id === b.dataset.bcpur);
          if (pur) printPurchaseBarcodes(pur);
        });
      });
      return;
    }

    // Suppliers & Payment History
    body.innerHTML = `
      <div class="grid" style="gap:12px;">
        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:10px;">Supplier Ledger</h3>
          <table class="data-table">
            <thead><tr><th>Supplier</th><th>Phone / PAN</th><th>Total Purchased</th><th>Total Paid</th><th>Due Payable</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody>
              ${
                suppliers.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:24px;">No suppliers registered yet</td></tr>`
                  : suppliers
                      .map(
                        (s) => `<tr>
                          <td><strong>${escHtml(s.name)}</strong><div style="font-size:11px;color:#64748b;">${escHtml(s.contactPerson)} ${escHtml(s.address || '')}</div></td>
                          <td>${escHtml(s.phone)}<div class="mono" style="font-size:10.5px;color:#64748b;">${escHtml(s.panVatNumber || '')}</div></td>
                          <td class="tabular-nums">${cur} ${s.totalPurchased.toFixed(2)}</td>
                          <td class="tabular-nums">${cur} ${s.totalPaid.toFixed(2)}</td>
                          <td class="tabular-nums" style="font-weight:900;color:${s.dueAmount > 0 ? '#be123c' : '#047857'};">${cur} ${s.dueAmount.toFixed(2)}</td>
                          <td style="text-align:right;">
                            ${s.dueAmount > 0 ? `<button type="button" class="btn btn-primary btn-sm" data-paysup="${s.id}">Pay Due</button>` : `<span class="badge badge-green">Settled</span>`}
                          </td>
                        </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>

        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:10px;">Supplier Payment History</h3>
          <table class="data-table">
            <thead><tr><th>BS Date</th><th>Supplier</th><th>Method</th><th>Ref</th><th>Amount</th><th>By</th></tr></thead>
            <tbody>
              ${
                payments.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:20px;">No supplier payments yet</td></tr>`
                  : payments
                      .map(
                        (pm) => `<tr>
                          <td class="tabular-nums">${escHtml(pm.dateBs)} BS</td>
                          <td><strong>${escHtml(pm.supplierName)}</strong></td>
                          <td style="text-transform:uppercase;">${escHtml(pm.paymentMethod)}</td>
                          <td class="mono">${escHtml(pm.referenceNo || '—')}</td>
                          <td class="tabular-nums" style="font-weight:800;color:#047857;">${cur} ${pm.amount.toFixed(2)}</td>
                          <td>${escHtml(pm.createdByName)}</td>
                        </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>`;

    body.querySelectorAll<HTMLButtonElement>('[data-paysup]').forEach((b) => {
      b.addEventListener('click', () => {
        const sup = suppliers.find((s) => s.id === b.dataset.paysup);
        if (sup) openPaySupplierModal(sup);
      });
    });
  };

  await loadAll();
}
