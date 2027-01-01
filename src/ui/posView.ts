import { computeInvoiceTotals, createInvoiceTransaction, db } from '../db/database';
import { t } from '../i18n/translations';
import { deriveDistinctUnitBarcodes } from '../services/barcodePrinter';
import { openBarcodeScannerModal } from '../services/barcodeScanner';
import { escHtml } from '../services/receiptRenderer';
import type { Customer, InvoiceItem, Medicine, MedicineBatch, PaymentMethod, SaleUnitMode } from '../types';
import { daysUntilDate, formatAdDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';
import { attachNepaliInput, romanizedToNepali } from '../utils/nepaliTransliterate';
import { calculateSaleUnits, decomposeStockPieces, roundMoney } from '../utils/unitConversion';
import { openCalculatorModal, openInvoicePreviewModal, openModal, showToast, type AppContext } from './helpers';

export async function renderPosView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const cur = t(lang, 'currency');

  let medicines: Medicine[] = [];
  let batches: MedicineBatch[] = [];
  let customers: Customer[] = [];
  let cart: InvoiceItem[] = [];
  let searchQuery = '';
  let billDiscPct = 0;
  let billDiscAmt = 0;
  let paymentMethod: PaymentMethod = 'cash';
  let paidStr = '';

  const loadDb = async () => {
    const [m, b, c] = await Promise.all([db.getAll('medicines'), db.getAll('batches'), db.getAll('customers')]);
    medicines = m.filter((x) => x.active).sort((a, b2) => a.name.localeCompare(b2.name));
    batches = b;
    customers = c;
    renderCatalog();
  };

  container.innerHTML = `
    <div class="pos-layout">
      <!-- LEFT: Search & Medicine Catalog -->
      <div class="pos-pane">
        <div class="pos-pane-head" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <input id="pos-search" type="text" class="input" style="flex:1;min-width:170px;" placeholder="${escHtml(t(lang, 'searchMedicinePlaceholder'))}" />
          <button type="button" id="pos-scan-btn" class="btn btn-soft btn-sm">📷 ${escHtml(t(lang, 'barcodeScan'))}</button>
          <button type="button" id="pos-calc-btn" class="btn btn-primary btn-sm">🧮 ${escHtml(t(lang, 'calculator'))}</button>
        </div>
        <div class="pos-pane-body" id="pos-catalog"></div>
      </div>

      <!-- RIGHT: Active Bill Cart & Checkout -->
      <div class="pos-pane">
        <div class="pos-pane-head">
          <div class="grid grid-2" style="gap:7px;">
            <div><input id="pos-cname" type="text" class="input" style="padding:6px 9px;" placeholder="${escHtml(t(lang, 'customerName'))}" /></div>
            <div><input id="pos-cphone" type="tel" class="input" style="padding:6px 9px;" placeholder="${escHtml(t(lang, 'customerPhone'))}" /></div>
            <div><input id="pos-doc" type="text" class="input" style="padding:6px 9px;" placeholder="${escHtml(t(lang, 'doctorName'))}" /></div>
            <div><input id="pos-rx" type="text" class="input" style="padding:6px 9px;" placeholder="${escHtml(t(lang, 'prescriptionNo'))}" /></div>
          </div>
          <div id="pos-cust-banner" style="margin-top:5px;font-size:11px;font-weight:800;color:#92400e;"></div>
        </div>

        <div class="pos-pane-body" id="pos-cart-list"></div>

        <div class="pos-pane-foot">
          <div class="grid grid-3" style="gap:7px;margin-bottom:8px;">
            <div class="field"><label>Disc %</label><input id="pos-dpct" type="number" min="0" max="100" step="0.5" class="input" style="padding:5px 8px;" value="0" /></div>
            <div class="field"><label>Disc (${cur})</label><input id="pos-damt" type="number" min="0" step="1" class="input" style="padding:5px 8px;" value="0" /></div>
            <div class="field"><label>${escHtml(t(lang, 'paymentMethod'))}</label>
              <select id="pos-paymethod" class="select" style="padding:5px 8px;font-weight:700;">
                <option value="cash">${escHtml(t(lang, 'cash'))}</option>
                <option value="qr">${escHtml(t(lang, 'qr'))}</option>
                <option value="card">${escHtml(t(lang, 'card'))}</option>
                <option value="partial">${escHtml(t(lang, 'partial'))}</option>
                <option value="credit">${escHtml(t(lang, 'credit'))}</option>
              </select>
            </div>
          </div>

          <div class="card" style="padding:9px 11px;margin-bottom:8px;font-size:12px;" id="pos-totals-box"></div>

          <div class="grid grid-2 grid-2-keep" style="gap:8px;">
            <button type="button" id="pos-save-btn" class="btn btn-outline">${escHtml(t(lang, 'saveBill'))}</button>
            <button type="button" id="pos-saveprint-btn" class="btn btn-primary">🖨 ${escHtml(t(lang, 'saveAndPrint'))}</button>
          </div>
        </div>
      </div>
    </div>`;

  const searchEl = container.querySelector('#pos-search') as HTMLInputElement;
  const catalogEl = container.querySelector('#pos-catalog') as HTMLElement;
  const cartEl = container.querySelector('#pos-cart-list') as HTMLElement;
  const totalsEl = container.querySelector('#pos-totals-box') as HTMLElement;
  const cnameEl = container.querySelector('#pos-cname') as HTMLInputElement;
  const cphoneEl = container.querySelector('#pos-cphone') as HTMLInputElement;
  const docEl = container.querySelector('#pos-doc') as HTMLInputElement;
  const rxEl = container.querySelector('#pos-rx') as HTMLInputElement;
  const custBannerEl = container.querySelector('#pos-cust-banner') as HTMLElement;
  const dpctEl = container.querySelector('#pos-dpct') as HTMLInputElement;
  const damtEl = container.querySelector('#pos-damt') as HTMLInputElement;
  const payMethodEl = container.querySelector('#pos-paymethod') as HTMLSelectElement;

  const cnameNeCtrl = attachNepaliInput(cnameEl, { defaultEnabled: lang === 'ne', lang });
  const docNeCtrl = attachNepaliInput(docEl, { defaultEnabled: lang === 'ne', lang });

  const getTotals = () =>
    computeInvoiceTotals(cart, billDiscPct, billDiscAmt, settings.vatRegistered, settings.defaultVatRate);

  const openUnitPickerModal = (med: Medicine, presetMode?: SaleUnitMode) => {
    const today = formatAdDate();
    const medBatches = batches
      .filter((b) => b.medicineId === med.id)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
    const sellable = medBatches.filter((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) > 0);
    if (sellable.length === 0) {
      const hasExp = medBatches.some((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) <= 0);
      showToast(hasExp ? `${med.name}: ${t(lang, 'expiredBlocked')}` : `${med.name}: Out of stock!`, 'err');
      return;
    }

    let mode: SaleUnitMode =
      presetMode === 'box' && med.hasBox
        ? 'box'
        : presetMode === 'strip' && med.hasStrip
        ? 'strip'
        : presetMode === 'piece'
        ? 'piece'
        : med.hasStrip
        ? 'strip'
        : 'piece';

    const medNeTitle = (med.nameNe || '').trim() || romanizedToNepali(med.name);
    const scanBanner =
      presetMode === 'box'
        ? `<div style="padding:7px 10px;border-radius:8px;background:#0f172a;color:#fff;font-size:12px;font-weight:800;">■ BOX बारकोड स्कैन — 1 Box (${med.hasStrip ? `${med.stripsPerBox} पत्ता / ` : ''}${med.piecesPerBox} ${escHtml(med.baseUnitName)}s) • Rs. ${med.boxPrice}</div>`
        : presetMode === 'strip'
        ? `<div style="padding:7px 10px;border-radius:8px;background:#fffbeb;color:#92400e;border:1.5px solid #f59e0b;font-size:12px;font-weight:800;">□ STRIP (पत्ता) बारकोड स्कैन — 1 पत्ता (${med.piecesPerStrip} ${escHtml(med.baseUnitName)}s) • Rs. ${med.stripPrice}</div>`
        : '';
    openModal({
      title: `${med.name}${medNeTitle && medNeTitle !== med.name ? ` / ${medNeTitle}` : ''} ${med.strength ? `(${med.strength})` : ''}`,
      size: 'sm',
      bodyHtml: `
        <div class="grid" style="gap:12px;">
          ${scanBanner}
          <div style="font-size:11.5px;color:#64748b;">
            ${med.hasBox ? `1 Box = ${med.piecesPerBox} ${escHtml(med.baseUnitName)}s` : ''}
            ${med.hasStrip ? ` • 1 Strip = ${med.piecesPerStrip} ${escHtml(med.baseUnitName)}s` : ''}
          </div>
          <div class="field">
            <label>Batch (FEFO - Nearest Non-Expired First)</label>
            <select id="up-batch" class="select">
              ${sellable
                .map(
                  (b) =>
                    `<option value="${b.id}">Batch ${escHtml(b.batchNumber)} | Exp: ${escHtml(b.expiryDate)} | Stock: ${escHtml(
                      decomposeStockPieces(b.totalPieces, med).formatted
                    )}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="tabs-bar" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));margin:0;">
            ${med.hasBox ? `<button type="button" class="tab-btn" data-um="box">Box (${med.boxPrice})</button>` : ''}
            ${med.hasStrip ? `<button type="button" class="tab-btn" data-um="strip">Strip (${med.stripPrice})</button>` : ''}
            <button type="button" class="tab-btn" data-um="piece">${escHtml(med.baseUnitName)} (${med.piecePrice})</button>
            <button type="button" class="tab-btn" data-um="mixed">${escHtml(t(lang, 'mixed'))}</button>
          </div>
          <div class="grid grid-3" id="up-qty-row">
            <div class="field" id="up-wb"><label>Box Qty</label><input id="up-qb" type="number" min="0" class="input" value="${mode === 'box' ? 1 : 0}" /></div>
            <div class="field" id="up-ws"><label>Strip Qty</label><input id="up-qs" type="number" min="0" class="input" value="${mode === 'strip' ? 1 : 0}" /></div>
            <div class="field" id="up-wp"><label>${escHtml(med.baseUnitName)} Qty</label><input id="up-qp" type="number" min="0" class="input" value="${mode === 'piece' ? 1 : 0}" /></div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
            <div class="field" style="width:120px;"><label>Item Disc %</label><input id="up-disc" type="number" min="0" max="100" step="0.5" class="input" value="0" /></div>
            <div id="up-preview" style="text-align:right;"></div>
          </div>
        </div>
      `,
      footerHtml: `<button type="button" class="btn btn-primary" id="up-add-btn" style="width:100%;">+ ${lang === 'ne' ? 'बिलमा थप्नुहोस्' : 'Add to Bill'}</button>`,
      onMount(root, close) {
        const qb = root.querySelector('#up-qb') as HTMLInputElement;
        const qs = root.querySelector('#up-qs') as HTMLInputElement;
        const qp = root.querySelector('#up-qp') as HTMLInputElement;
        const discEl = root.querySelector('#up-disc') as HTMLInputElement;
        const prevEl = root.querySelector('#up-preview') as HTMLElement;

        const syncMode = () => {
          root.querySelectorAll<HTMLButtonElement>('[data-um]').forEach((b) =>
            b.classList.toggle('active', b.dataset.um === mode)
          );
          (root.querySelector('#up-wb') as HTMLElement).style.display =
            mode === 'box' || (mode === 'mixed' && med.hasBox) ? 'flex' : 'none';
          (root.querySelector('#up-ws') as HTMLElement).style.display =
            mode === 'strip' || (mode === 'mixed' && med.hasStrip) ? 'flex' : 'none';
          (root.querySelector('#up-wp') as HTMLElement).style.display =
            mode === 'piece' || mode === 'mixed' ? 'flex' : 'none';

          const res = calculateSaleUnits(med, {
            mode,
            boxQty: Number(qb.value) || 0,
            stripQty: Number(qs.value) || 0,
            pieceQty: Number(qp.value) || 0,
          });
          const discPct = Math.min(100, Math.max(0, Number(discEl.value) || 0));
          const net = roundMoney(res.grossAmount * (1 - discPct / 100));
          prevEl.innerHTML = `
            <div style="font-size:11.5px;font-weight:700;color:#be185d;">Deducts: ${res.totalPieces} ${escHtml(med.baseUnitName)}s</div>
            <div class="tabular-nums" style="font-size:18px;font-weight:900;">${cur} ${net.toFixed(2)}</div>`;
        };

        root.querySelectorAll<HTMLButtonElement>('[data-um]').forEach((b) => {
          b.addEventListener('click', () => {
            mode = b.dataset.um as SaleUnitMode;
            if (mode === 'box') { qb.value = '1'; qs.value = '0'; qp.value = '0'; }
            else if (mode === 'strip') { qb.value = '0'; qs.value = '1'; qp.value = '0'; }
            else if (mode === 'piece') { qb.value = '0'; qs.value = '0'; qp.value = '1'; }
            syncMode();
          });
        });

        [qb, qs, qp, discEl].forEach((i) => i.addEventListener('input', syncMode));
        syncMode();

        root.querySelector('#up-add-btn')?.addEventListener('click', () => {
          const batchId = (root.querySelector('#up-batch') as HTMLSelectElement).value;
          const batch = batches.find((x) => x.id === batchId);
          if (!batch) return;
          if (daysUntilDate(batch.expiryDate, today) <= 0) {
            showToast(t(lang, 'expiredBlocked'), 'err');
            return;
          }
          const res = calculateSaleUnits(med, {
            mode,
            boxQty: Number(qb.value) || 0,
            stripQty: Number(qs.value) || 0,
            pieceQty: Number(qp.value) || 0,
          });
          if (res.totalPieces <= 0) {
            showToast('Quantity must be greater than 0', 'err');
            return;
          }
          const inCartPcs = cart.filter((c) => c.batchId === batch.id).reduce((s, c) => s + c.totalPieces, 0);
          if (inCartPcs + res.totalPieces > batch.totalPieces) {
            showToast(`Insufficient stock! Available: ${batch.totalPieces - inCartPcs} pcs`, 'err');
            return;
          }
          const discPct = Math.min(100, Math.max(0, Number(discEl.value) || 0));
          const discAmt = roundMoney((res.grossAmount * discPct) / 100);
          const item: InvoiceItem = {
            lineId: generateId('ln'),
            medicineId: med.id,
            batchId: batch.id,
            medicineName: med.name,
            medicineNameNe: (med.nameNe || '').trim() || romanizedToNepali(med.name),
            genericName: med.genericName,
            batchNumber: batch.batchNumber,
            expiryDate: batch.expiryDate,
            baseUnitName: med.baseUnitName,
            hasBox: med.hasBox,
            hasStrip: med.hasStrip,
            stripsPerBox: med.stripsPerBox,
            piecesPerStrip: med.piecesPerStrip,
            piecesPerBox: med.piecesPerBox,
            unitMode: mode,
            boxQty: res.boxQty,
            stripQty: res.stripQty,
            pieceQty: res.pieceQty,
            totalPieces: res.totalPieces,
            unitSummary: res.unitSummaryEn,
            boxPrice: med.boxPrice,
            stripPrice: med.stripPrice,
            piecePrice: med.piecePrice,
            displayRate: res.displayRate,
            grossAmount: res.grossAmount,
            discountPercent: discPct,
            discountAmount: discAmt,
            vatApplicable: med.vatApplicable,
            taxableAmount: 0,
            vatAmount: 0,
            lineTotal: roundMoney(res.grossAmount - discAmt),
            purchaseCostPiece: batch.purchasePricePiece,
            purchaseCostTotal: roundMoney(res.totalPieces * batch.purchasePricePiece),
          };
          cart.push(item);
          close();
          renderCart();
        });
      },
    });
  };

  const renderCatalog = () => {
    const q = searchQuery.trim().toLowerCase();
    const today = formatAdDate();
    const list = medicines
      .filter((m) => {
        if (!q) return true;
        const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
        return (
          m.name.toLowerCase().includes(q) ||
          mNe.includes(q) ||
          m.genericName.toLowerCase().includes(q) ||
          m.brandName.toLowerCase().includes(q) ||
          m.companyName.toLowerCase().includes(q) ||
          m.barcode.toLowerCase().includes(q) ||
          (m.stripBarcode || '').toLowerCase().includes(q) ||
          (m.boxBarcode || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 48);

    if (list.length === 0) {
      catalogEl.innerHTML = `<div style="text-align:center;padding:36px;color:#94a3b8;font-size:12.5px;">${
        lang === 'ne' ? 'औषधि भेटिएन। औषधि व्यवस्थापनबाट औषधि थप्नुहोस्।' : 'No medicines found. Add medicines from the Medicines menu.'
      }</div>`;
      return;
    }

    catalogEl.innerHTML = `<div class="med-grid">${list
      .map((med) => {
        const mb = batches.filter((b) => b.medicineId === med.id).sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
        const valid = mb.filter((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) > 0);
        const expired = mb.filter((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) <= 0);
        const pcs = valid.reduce((s, b) => s + b.totalPieces, 0);
        const blocked = pcs === 0 && expired.length > 0;
        const first = valid[0];
        const medNameNe = (med.nameNe || '').trim() || romanizedToNepali(med.name);
        return `
        <button type="button" class="med-card ${blocked ? 'expired' : pcs === 0 ? 'out' : ''}" data-pick="${med.id}">
          <div style="display:flex;justify-content:space-between;gap:5px;">
            <div style="min-width:0;">
              <div style="font-weight:800;font-size:13px;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(med.name)}</div>
              ${medNameNe && medNameNe !== med.name ? `<div style="font-size:11px;font-weight:700;color:#831843;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(medNameNe)}</div>` : ''}
              <div style="font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(med.genericName || med.companyName || '')} ${escHtml(med.strength)}</div>
            </div>
            <div style="display:flex;gap:3px;flex-shrink:0;">
              ${med.prescriptionRequired ? `<span class="badge badge-solid-pink">Rx</span>` : ''}
              ${blocked ? `<span class="badge badge-solid-red">EXPIRED</span>` : ''}
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;" class="tabular-nums">
            ${med.hasBox ? `<span class="badge badge-pink">Box ${med.boxPrice}</span>` : ''}
            ${med.hasStrip ? `<span class="badge badge-pink">Strip ${med.stripPrice}</span>` : ''}
            <span class="badge" style="background:#f1f5f9;color:#334155;">Pc ${med.piecePrice}</span>
          </div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid #fce7f3;padding-top:5px;font-size:11px;">
            <span class="tabular-nums" style="font-weight:800;color:${pcs > 0 ? '#047857' : '#be123c'};">${
          pcs > 0 ? escHtml(decomposeStockPieces(pcs, med).formatted) : blocked ? 'EXPIRED BLOCKED' : 'Out of stock'
        }</span>
            ${first ? `<span class="mono" style="font-size:10px;color:#64748b;">E:${escHtml(first.expiryDate)}</span>` : ''}
          </div>
        </button>`;
      })
      .join('')}</div>`;

    catalogEl.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = medicines.find((x) => x.id === b.dataset.pick);
        if (m) openUnitPickerModal(m);
      });
    });
  };

  const renderCart = () => {
    const totals = getTotals();
    if (cart.length === 0) {
      cartEl.innerHTML = `<div style="text-align:center;padding:36px;color:#94a3b8;font-size:12.5px;border:1.5px dashed #fbcfe8;border-radius:14px;">🛒 ${escHtml(t(lang, 'emptyCart'))}</div>`;
    } else {
      cartEl.innerHTML = totals.items
        .map(
          (it) => `
        <div class="card-pink" style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:7px;padding:9px 10px;">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:800;font-size:12.5px;color:#0f172a;">${escHtml(it.medicineName)}</div>
            ${(() => {
              const ne = (it.medicineNameNe || '').trim() || romanizedToNepali(it.medicineName);
              return ne && ne !== it.medicineName ? `<div style="font-size:11px;font-weight:700;color:#831843;">${escHtml(ne)}</div>` : '';
            })()}
            <div style="font-size:11px;color:#64748b;">B:${escHtml(it.batchNumber)} • Exp:${escHtml(it.expiryDate)} • ${it.totalPieces} ${escHtml(it.baseUnitName)}s</div>
            <div style="font-size:11.5px;font-weight:800;color:#be185d;margin-top:2px;">${escHtml(it.unitSummary)} ${it.discountAmount > 0 ? `(Disc -${cur}${it.discountAmount.toFixed(2)})` : ''}</div>
          </div>
          <div style="text-align:right;flex-shrink:0;">
            <div class="tabular-nums" style="font-weight:900;font-size:13px;">${cur} ${it.lineTotal.toFixed(2)}</div>
            <button type="button" class="btn btn-danger-soft btn-sm" style="margin-top:4px;padding:3px 7px;" data-rm="${it.lineId}">✕</button>
          </div>
        </div>`
        )
        .join('');

      cartEl.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => {
        b.addEventListener('click', () => {
          cart = cart.filter((x) => x.lineId !== b.dataset.rm);
          renderCart();
        });
      });
    }

    const effPaid = paymentMethod === 'credit' ? 0 : paidStr === '' ? totals.grandTotal : Math.max(0, Number(paidStr) || 0);
    const changeAmt = roundMoney(Math.max(0, effPaid - totals.grandTotal));
    const dueAmt = roundMoney(Math.max(0, totals.grandTotal - effPaid));

    totalsEl.innerHTML = `
      <div class="tabular-nums" style="display:flex;flex-direction:column;gap:4px;">
        <div style="display:flex;justify-content:space-between;color:#64748b;"><span>${escHtml(t(lang, 'subtotal'))}</span><span>${cur} ${totals.subtotal.toFixed(2)}</span></div>
        ${totals.totalDiscount > 0 ? `<div style="display:flex;justify-content:space-between;color:#be123c;"><span>${escHtml(t(lang, 'discount'))}</span><span>-${cur} ${totals.totalDiscount.toFixed(2)}</span></div>` : ''}
        ${
          settings.vatRegistered
            ? `<div style="display:flex;justify-content:space-between;color:#64748b;"><span>${escHtml(t(lang, 'vat'))} (${totals.vatRate}% on ${cur}${totals.taxableAmount.toFixed(2)})</span><span>${cur} ${totals.vatAmount.toFixed(2)}</span></div>`
            : ''
        }
        <div style="display:flex;justify-content:space-between;border-top:1px solid #fce7f3;padding-top:5px;font-size:16px;font-weight:900;color:#500724;">
          <span>${escHtml(t(lang, 'grandTotal'))}</span><span>${cur} ${totals.grandTotal.toFixed(2)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:3px;">
          <strong>${escHtml(t(lang, 'paidAmount'))}:</strong>
          <input id="pos-paid-input" type="number" step="0.01" min="0" class="input" style="width:120px;padding:4px 8px;text-align:right;font-weight:800;" value="${
            paymentMethod === 'credit' ? '0' : escHtml(paidStr)
          }" placeholder="${totals.grandTotal.toFixed(2)}" ${paymentMethod === 'credit' ? 'disabled' : ''} />
        </div>
        <div style="display:flex;justify-content:space-between;font-size:11.5px;font-weight:800;">
          <span style="color:#047857;">${escHtml(t(lang, 'changeAmount'))}: ${cur} ${changeAmt.toFixed(2)}</span>
          <span style="color:${dueAmt > 0 ? '#be123c' : '#94a3b8'};">${escHtml(t(lang, 'dueAmount'))}: ${cur} ${dueAmt.toFixed(2)}</span>
        </div>
      </div>`;

    const paidInput = totalsEl.querySelector('#pos-paid-input') as HTMLInputElement | null;
    paidInput?.addEventListener('input', () => {
      paidStr = paidInput.value;
      const ePaid = paymentMethod === 'credit' ? 0 : paidStr === '' ? totals.grandTotal : Math.max(0, Number(paidStr) || 0);
      const ch = roundMoney(Math.max(0, ePaid - totals.grandTotal));
      const du = roundMoney(Math.max(0, totals.grandTotal - ePaid));
      const spans = totalsEl.querySelectorAll('div:last-child span');
      if (spans[0]) spans[0].textContent = `${t(lang, 'changeAmount')}: ${cur} ${ch.toFixed(2)}`;
      if (spans[1]) spans[1].textContent = `${t(lang, 'dueAmount')}: ${cur} ${du.toFixed(2)}`;
    });

    const hasRx = cart.some((it) => medicines.find((m) => m.id === it.medicineId)?.prescriptionRequired);
    const phone = cphoneEl.value.trim();
    const cust = phone ? customers.find((c) => c.phone === phone) : undefined;
    const msgs: string[] = [];
    if (cust && cust.dueAmount > 0) msgs.push(`Existing Udhar Due (${cust.name}): ${cur} ${cust.dueAmount.toFixed(2)}`);
    if (hasRx && !rxEl.value.trim()) msgs.push('⚠ Rx-required medicine in cart');
    custBannerEl.textContent = msgs.join(' | ');
  };

  const handleSave = async (autoOpenPrint: boolean) => {
    cnameNeCtrl.convertNow();
    docNeCtrl.convertNow();
    if (cart.length === 0) {
      showToast(lang === 'ne' ? 'बिलमा औषधि थप्नुहोस्।' : 'Add at least one medicine first.', 'err');
      return;
    }
    const totals = getTotals();
    const effPaid = paymentMethod === 'credit' ? 0 : paidStr === '' ? totals.grandTotal : Math.max(0, Number(paidStr) || 0);
    const dueAmt = roundMoney(Math.max(0, totals.grandTotal - effPaid));
    if ((paymentMethod === 'credit' || dueAmt > 0) && !cnameEl.value.trim() && !cphoneEl.value.trim()) {
      showToast(lang === 'ne' ? 'उधारो बिलका लागि ग्राहकको नाम वा फोन राख्नुहोस्।' : 'Customer name or phone required for credit/due bills.', 'err');
      return;
    }

    try {
      const cust = cphoneEl.value.trim() ? customers.find((c) => c.phone === cphoneEl.value.trim()) : undefined;
      const inv = await createInvoiceTransaction({
        customerName: cnameEl.value.trim() || cust?.name || 'Walk-in Customer',
        customerPhone: cphoneEl.value.trim(),
        customerId: cust?.id,
        doctorName: docEl.value.trim(),
        prescriptionNumber: rxEl.value.trim(),
        items: cart,
        billDiscountPercent: billDiscPct,
        billDiscountAmount: billDiscAmt,
        vatRate: settings.vatRegistered ? settings.defaultVatRate : 0,
        paidAmount: effPaid,
        paymentMethod,
        paymentBreakdown: {
          cash: paymentMethod === 'cash' || paymentMethod === 'partial' ? Math.min(effPaid, totals.grandTotal) : 0,
          card: paymentMethod === 'card' ? Math.min(effPaid, totals.grandTotal) : 0,
          qr: paymentMethod === 'qr' ? Math.min(effPaid, totals.grandTotal) : 0,
        },
        user,
      });

      cart = [];
      cnameEl.value = '';
      cphoneEl.value = '';
      docEl.value = '';
      rxEl.value = '';
      billDiscPct = 0;
      billDiscAmt = 0;
      dpctEl.value = '0';
      damtEl.value = '0';
      paymentMethod = 'cash';
      payMethodEl.value = 'cash';
      paidStr = '';

      await loadDb();
      renderCart();
      showToast(`Saved Invoice ${inv.invoiceNumber} — Stock updated!`, 'ok');
      openInvoicePreviewModal(inv, settings);
      if (autoOpenPrint && settings.printer.autoPrint) {
        setTimeout(() => window.print(), 300);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save invoice', 'err');
    }
  };

  // Events
  searchEl.addEventListener('input', () => {
    searchQuery = searchEl.value;
    renderCatalog();
  });
  const matchBarcodeWithUnit = (rawCode: string): { med: Medicine; mode?: SaleUnitMode } | null => {
    const code = rawCode.trim().toLowerCase();
    if (!code) return null;
    for (const m of medicines) {
      const derived = deriveDistinctUnitBarcodes(m);
      if (m.boxBarcode && m.boxBarcode.trim().toLowerCase() === code) return { med: m, mode: 'box' };
      if (m.stripBarcode && m.stripBarcode.trim().toLowerCase() === code) return { med: m, mode: 'strip' };
      if (m.barcode && m.barcode.trim().toLowerCase() === code) return { med: m, mode: 'piece' };
      if (m.hasBox && derived.boxBarcode.toLowerCase() === code) return { med: m, mode: 'box' };
      if (m.hasStrip && derived.stripBarcode.toLowerCase() === code) return { med: m, mode: 'strip' };
      if (derived.pieceBarcode.toLowerCase() === code) return { med: m, mode: 'piece' };
      // Legacy -B / -S fallback compatibility
      if (m.barcode && `${m.barcode.trim().toLowerCase()}-b` === code) return { med: m, mode: 'box' };
      if (m.barcode && `${m.barcode.trim().toLowerCase()}-s` === code) return { med: m, mode: 'strip' };
    }
    return null;
  };

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && searchEl.value.trim()) {
      const hit = matchBarcodeWithUnit(searchEl.value);
      if (hit) {
        e.preventDefault();
        openUnitPickerModal(hit.med, hit.mode);
        searchEl.value = '';
        searchQuery = '';
        renderCatalog();
      }
    }
  });

  container.querySelector('#pos-calc-btn')?.addEventListener('click', () => {
    openCalculatorModal(lang, settings.defaultVatRate || 13);
  });

  container.querySelector('#pos-scan-btn')?.addEventListener('click', () => {
    openBarcodeScannerModal({
      lang,
      onDetected: (rawCode) => {
        const hit = matchBarcodeWithUnit(rawCode);
        if (hit) {
          openUnitPickerModal(hit.med, hit.mode);
        } else {
          // Also populate search field so user can immediately see or search the scanned code
          searchEl.value = rawCode.trim();
          searchQuery = rawCode.trim();
          renderCatalog();
          showToast(
            lang === 'ne'
              ? `बारकोड "${rawCode.trim()}" दर्ता छैन। औषधि व्यवस्थापनमा गएर यो बारकोड थप्नुहोस्।`
              : `Barcode "${rawCode.trim()}" not registered yet. Add it in Medicines first.`,
            'err'
          );
        }
      },
    });
  });

  cphoneEl.addEventListener('input', () => {
    const found = customers.find((c) => c.phone === cphoneEl.value.trim());
    if (found && !cnameEl.value.trim()) cnameEl.value = found.name;
    renderCart();
  });

  dpctEl.addEventListener('input', () => {
    billDiscPct = Number(dpctEl.value) || 0;
    billDiscAmt = 0;
    damtEl.value = '0';
    renderCart();
  });
  damtEl.addEventListener('input', () => {
    billDiscAmt = Number(damtEl.value) || 0;
    billDiscPct = 0;
    dpctEl.value = '0';
    renderCart();
  });
  payMethodEl.addEventListener('change', () => {
    paymentMethod = payMethodEl.value as PaymentMethod;
    if (paymentMethod === 'credit') paidStr = '0';
    else if (paymentMethod !== 'partial') paidStr = '';
    renderCart();
  });

  container.querySelector('#pos-save-btn')?.addEventListener('click', () => handleSave(false));
  container.querySelector('#pos-saveprint-btn')?.addEventListener('click', () => handleSave(true));

  await loadDb();
  renderCart();
}
