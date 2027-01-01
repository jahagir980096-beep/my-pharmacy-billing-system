import { appendAuditLog, db, enqueueSyncRecord } from '../db/database';
import {
  deriveDistinctUnitBarcodes,
  generateFreshUnitBarcodeSet,
  medicineToLabelItem,
  openBarcodePrintModal,
} from '../services/barcodePrinter';
import { openBarcodeScannerModal } from '../services/barcodeScanner';
import { escHtml } from '../services/receiptRenderer';
import type { Medicine, MedicineBatch, Supplier } from '../types';
import { daysUntilDate, formatAdDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';
import { attachNepaliInput, romanizedToNepali } from '../utils/nepaliTransliterate';
import { encodePriceCode } from '../utils/priceCode';
import { calculatePurchasePieces, decomposeStockPieces, normalizeConversion, roundMoney } from '../utils/unitConversion';
import { openModal, showToast, type AppContext } from './helpers';

const CATEGORIES = [
  'Analgesic / Antipyretic',
  'Antibiotic',
  'Antacid / GI',
  'Vitamin / Supplement',
  'Cardiac / BP',
  'Diabetic',
  'Respiratory / Allergy',
  'Dermatology',
  'Ophthalmic / ENT',
  'Pediatric',
  'Surgical / First Aid',
  'Ayurvedic / Herbal',
  'Other',
];

const MEDICINE_TYPES = [
  'Tablet',
  'Capsule',
  'Syrup',
  'Injection',
  'Ointment / Cream',
  'Drops',
  'Inhaler',
  'Powder / Sachet',
  'IV Fluid',
  'Medical Device',
];

export async function renderMedicinesView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user, settings } = ctx;
  let query = '';
  let category = '';
  let medicines: Medicine[] = [];
  let batches: MedicineBatch[] = [];
  let suppliers: Supplier[] = [];

  const reload = async () => {
    const [m, b, s] = await Promise.all([db.getAll('medicines'), db.getAll('batches'), db.getAll('suppliers')]);
    medicines = m.filter((x) => x.active).sort((a, b2) => a.name.localeCompare(b2.name));
    batches = b;
    suppliers = s;
    renderList();
  };

  container.innerHTML = `
    <div class="grid" style="gap:12px;">
      <div class="card" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:12px 14px;">
        <div style="display:flex;flex:1;flex-wrap:wrap;gap:8px;min-width:220px;align-items:center;">
          <input id="med-search" type="text" class="input" style="flex:1;min-width:200px;" placeholder="${
            lang === 'ne'
              ? '🔍 नाम, Generic, Barcode वा Company खोज्नुहोस्...'
              : '🔍 Search by Medicine Name, Generic, Barcode, or Company...'
          }" />
          <select id="med-cat" class="select" style="width:auto;min-width:165px;">
            <option value="">${lang === 'ne' ? 'सबै वर्ग (All Categories)' : 'All Categories'}</option>
            ${CATEGORIES.map((c) => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('')}
          </select>
          <div id="med-stats" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;"></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:7px;">
          <button type="button" id="btn-print-all-bc" class="btn btn-soft" title="Print Barcode Labels">🏷 ${
            lang === 'ne' ? 'बारकोड प्रिन्ट' : 'Print Barcodes'
          }</button>
          ${
            user.permissions.manageMedicines
              ? `<button type="button" id="btn-add-med" class="btn btn-primary">+ ${
                  lang === 'ne' ? 'नयाँ औषधि थप्नुहोस्' : 'Add Medicine'
                }</button>`
              : ''
          }
        </div>
      </div>
      <div class="card" id="med-table-host"></div>
    </div>`;

  const searchInput = container.querySelector('#med-search') as HTMLInputElement;
  const catSelect = container.querySelector('#med-cat') as HTMLSelectElement;
  const tableHost = container.querySelector('#med-table-host') as HTMLElement;

  const openMedicineFormModal = (existing?: Medicine) => {
    const today = formatAdDate();
    const expDefault = formatAdDate(new Date(Date.now() + 730 * 86400000));
    const isEdit = Boolean(existing);

    const bodyHtml = `
      <form id="med-form" class="grid" style="gap:14px;">
        <div class="grid grid-3">
          <div class="field"><label>Medicine Name (English) *</label><input id="mf-name" class="input" value="${escHtml(existing?.name || '')}" placeholder="PARACETAMOL 500 MG" required /></div>
          <div class="field">
            <label style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span>नेपाली नाम (Auto Nepali)</span>
              <button type="button" id="mf-auto-ne" class="btn btn-soft btn-sm" style="padding:1px 6px;font-size:10px;" title="Auto-convert from English name">↻ Auto</button>
            </label>
            <input id="mf-namene" class="input" value="${escHtml(existing?.nameNe || (existing?.name ? romanizedToNepali(existing.name) : ''))}" placeholder="पारासिटामोल 500 एमजी" />
          </div>
          <div class="field"><label>Generic Name</label><input id="mf-gen" class="input" value="${escHtml(existing?.genericName || '')}" placeholder="Acetaminophen" /></div>
          <div class="field"><label>Brand Name</label><input id="mf-brand" class="input" value="${escHtml(existing?.brandName || '')}" placeholder="Cetamol / Niko" /></div>
          <div class="field"><label>Company Name</label><input id="mf-comp" class="input" value="${escHtml(existing?.companyName || '')}" placeholder="Nepal Pharma Lab" /></div>
          <div class="field"><label>Category</label>
            <select id="mf-cat" class="select">
              ${CATEGORIES.map((c) => `<option value="${escHtml(c)}" ${(existing?.category || CATEGORIES[0]) === c ? 'selected' : ''}>${escHtml(c)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>Medicine Type</label>
            <select id="mf-type" class="select">
              ${MEDICINE_TYPES.map((t2) => `<option value="${escHtml(t2)}" ${(existing?.medicineType || 'Tablet') === t2 ? 'selected' : ''}>${escHtml(t2)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>Strength (mg, ml, etc.)</label><input id="mf-str" class="input" value="${escHtml(existing?.strength || '')}" placeholder="500 mg / 100 ml" /></div>
          <div class="field"><label>Barcode (Piece / Base)</label>
            <div style="display:flex;gap:5px;">
              <input id="mf-bar" class="input mono" value="${escHtml(existing?.barcode || '')}" placeholder="Scan / Generate" style="flex:1;min-width:0;" />
              <button type="button" id="mf-scan-bar" class="btn btn-soft btn-sm" title="Scan Barcode">📷</button>
              <button type="button" id="mf-gen-bar" class="btn btn-soft btn-sm">Gen</button>
            </div>
          </div>
          <div class="field"><label>Strip Barcode (पत्ता — 891…)</label><input id="mf-stripbar" class="input mono" value="${escHtml(existing?.stripBarcode || '')}" placeholder="Auto: 891…" /></div>
          <div class="field"><label>Box Barcode (बक्स — 892…)</label><input id="mf-boxbar" class="input mono" value="${escHtml(existing?.boxBarcode || '')}" placeholder="Auto: 892…" /></div>
          <div class="field"><label>Rack Number</label><input id="mf-rack" class="input" value="${escHtml(existing?.rackNumber || '')}" placeholder="A-04" /></div>
          <div class="field"><label>Minimum Stock (Pieces)</label><input id="mf-min" type="number" min="0" class="input" value="${existing?.minStockPieces ?? 20}" /></div>
          <div class="field"><label>Supplier Name</label>
            <input id="mf-sup" class="input" list="sup-dl" value="${escHtml(existing?.supplierName || '')}" placeholder="Supplier" />
            <datalist id="sup-dl">${suppliers.map((s) => `<option value="${escHtml(s.name)}"></option>`).join('')}</datalist>
          </div>
          <div class="field" style="justify-content:flex-end;">
            <div style="display:flex;gap:14px;padding-bottom:6px;font-size:12px;font-weight:700;">
              <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="mf-rx" ${existing?.prescriptionRequired ? 'checked' : ''} style="accent-color:#db2777;" /> Rx Required</label>
              <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="mf-vat" ${existing?.vatApplicable ? 'checked' : ''} style="accent-color:#db2777;" /> VAT Applicable</label>
            </div>
          </div>
        </div>

        <div class="card-pink">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <strong style="font-size:13px;color:#831843;">📦 Box / Strip / Tablet / Piece Conversion & Separate Unit Prices</strong>
            <div style="display:flex;gap:14px;font-size:12px;font-weight:800;color:#831843;">
              <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="mf-hasbox" ${existing ? (existing.hasBox ? 'checked' : '') : 'checked'} style="accent-color:#db2777;" /> Has Box</label>
              <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="mf-hasstrip" ${existing ? (existing.hasStrip ? 'checked' : '') : 'checked'} style="accent-color:#db2777;" /> Has Strip (Optional)</label>
            </div>
          </div>

          <div class="grid grid-4">
            <div class="field"><label>Base Unit Name</label><input id="mf-base" class="input" value="${escHtml(existing?.baseUnitName || 'Tablet')}" placeholder="Tablet / Bottle / Piece" /></div>
            <div class="field" id="w-spb"><label>Strips per Box</label><input id="mf-spb" type="number" min="1" class="input" value="${existing?.stripsPerBox ?? 10}" /></div>
            <div class="field" id="w-pps"><label>Pieces per Strip</label><input id="mf-pps" type="number" min="1" class="input" value="${existing?.piecesPerStrip ?? 10}" /></div>
            <div class="field" id="w-ppb"><label>Pieces per Box</label><input id="mf-ppb" type="number" min="1" class="input" value="${existing?.piecesPerBox ?? 100}" /></div>
          </div>

          <div class="grid grid-5" style="margin-top:10px;">
            <div class="field" id="w-bp"><label>Box Price (Rs.)</label><input id="mf-bp" type="number" step="0.01" min="0" class="input" value="${existing?.boxPrice ?? 0}" /></div>
            <div class="field" id="w-sp"><label>Strip Price (Rs.)</label><input id="mf-sp" type="number" step="0.01" min="0" class="input" value="${existing?.stripPrice ?? 0}" /></div>
            <div class="field"><label>Piece Price (Rs.)</label><input id="mf-pp" type="number" step="0.01" min="0" class="input" value="${existing?.piecePrice ?? 0}" /></div>
            <div class="field"><label>MRP (Rs.)</label><input id="mf-mrp" type="number" step="0.01" min="0" class="input" value="${existing?.mrp ?? 0}" /></div>
            <div class="field"><label>Buy Price / Pc</label><input id="mf-buy" type="number" step="0.01" min="0" class="input" value="${existing?.purchasePricePiece ?? 0}" /></div>
          </div>
          <div id="mf-formula" style="margin-top:8px;font-size:11.5px;font-weight:800;color:#be185d;"></div>
        </div>

        ${
          !isEdit
            ? `
            <div class="card" style="border:1.5px solid #f9a8d4;background:#fffafd;">
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
                <strong style="font-size:13px;color:#831843;">📦 ${
                  lang === 'ne'
                    ? 'ओपनिङ स्टक थप्नुहोस् (Box / Strip / Piece — तत्काल स्टकमा जोडिन्छ)'
                    : 'Opening Stock — Add Boxes / Strips / Pieces Now'
                }</strong>
                <span style="font-size:11px;color:#64748b;font-weight:700;">Auto-added to Stock & POS</span>
              </div>
              <div class="grid grid-3">
                <div class="field"><label>Batch Number</label><input id="mf-bno" class="input mono" value="OPEN-${today.replace(/-/g, '').slice(2)}" placeholder="B-2026-01" /></div>
                <div class="field"><label>Manufacturing Date</label><input id="mf-mfg" type="date" class="input" value="${today}" /></div>
                <div class="field"><label>Expiry Date</label><input id="mf-exp" type="date" class="input" value="${expDefault}" /></div>
                <div class="field" id="w-ib"><label>Opening Boxes</label><input id="mf-ib" type="number" min="0" class="input" value="0" /></div>
                <div class="field" id="w-is"><label>Opening Strips</label><input id="mf-is" type="number" min="0" class="input" value="0" /></div>
                <div class="field"><label id="mf-ip-lbl">Opening Pieces</label><input id="mf-ip" type="number" min="0" class="input" value="0" /></div>
              </div>
              <div id="mf-stock-preview" style="margin-top:9px;padding:8px 10px;border-radius:10px;font-size:12px;font-weight:800;"></div>
            </div>`
            : (() => {
                const exBatches = batches.filter((b) => b.medicineId === existing!.id);
                const exTotalPcs = exBatches.reduce((s, b) => s + Math.max(0, b.totalPieces), 0);
                const exDecomp = decomposeStockPieces(exTotalPcs, existing!);
                return `
            <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;border:1.5px solid #f9a8d4;background:#fffafd;padding:10px 12px;">
              <div>
                <div style="font-size:11px;color:#64748b;font-weight:700;">Current Stock (${exBatches.length} ${exBatches.length === 1 ? 'batch' : 'batches'})</div>
                <div class="tabular-nums" style="font-size:14px;font-weight:900;color:${exTotalPcs > 0 ? '#047857' : '#be123c'};">${escHtml(exDecomp.formatted)}</div>
              </div>
              <button type="button" id="mf-open-stock" class="btn btn-primary btn-sm">+ ${lang === 'ne' ? 'स्टक थप्नुहोस् (Add Stock)' : 'Add Stock / Batches'}</button>
            </div>`;
              })()
        }
      </form>`;

    openModal({
      title: isEdit
        ? lang === 'ne'
          ? 'औषधि सम्पादन गर्नुहोस्'
          : 'Edit Medicine'
        : lang === 'ne'
        ? 'नयाँ औषधि र Box/Strip/Piece सेटअप'
        : 'Add Medicine & Box/Strip/Piece Conversion',
      size: 'lg',
      bodyHtml,
      footerHtml: `
        <button type="button" class="btn btn-outline" data-cancel>Cancel</button>
        <button type="submit" form="med-form" class="btn btn-primary">${lang === 'ne' ? 'औषधि सेभ गर्नुहोस्' : 'Save Medicine'}</button>
      `,
      onMount(root, close) {
        root.querySelector('[data-cancel]')?.addEventListener('click', close);
        root.querySelector('#mf-open-stock')?.addEventListener('click', () => {
          if (!existing) return;
          close();
          openBatchesModal(existing);
        });
        const nameEnInput = root.querySelector('#mf-name') as HTMLInputElement;
        const nameNeInput = root.querySelector('#mf-namene') as HTMLInputElement;
        let manualNe = Boolean(existing?.nameNe?.trim());
        const neCtrl = attachNepaliInput(nameNeInput, {
          defaultEnabled: true,
          lang,
          onValueChange: () => {
            manualNe = Boolean(nameNeInput.value.trim());
          },
        });
        nameEnInput.addEventListener('input', () => {
          if (!manualNe) {
            nameNeInput.value = nameEnInput.value.trim() ? romanizedToNepali(nameEnInput.value) : '';
          }
        });
        nameNeInput.addEventListener('input', () => {
          manualNe = Boolean(nameNeInput.value.trim());
        });
        root.querySelector('#mf-auto-ne')?.addEventListener('click', () => {
          manualNe = false;
          nameNeInput.value = nameEnInput.value.trim() ? romanizedToNepali(nameEnInput.value) : '';
          showToast(lang === 'ne' ? 'नेपाली नाम स्वतः तयार भयो' : 'Nepali name auto-filled', 'ok');
        });
        const hasBox = root.querySelector('#mf-hasbox') as HTMLInputElement;
        const hasStrip = root.querySelector('#mf-hasstrip') as HTMLInputElement;
        const spb = root.querySelector('#mf-spb') as HTMLInputElement;
        const pps = root.querySelector('#mf-pps') as HTMLInputElement;
        const ppb = root.querySelector('#mf-ppb') as HTMLInputElement;
        const bp = root.querySelector('#mf-bp') as HTMLInputElement;
        const sp = root.querySelector('#mf-sp') as HTMLInputElement;
        const pp = root.querySelector('#mf-pp') as HTMLInputElement;
        const buyInput = root.querySelector('#mf-buy') as HTMLInputElement;
        const base = root.querySelector('#mf-base') as HTMLInputElement;
        const formula = root.querySelector('#mf-formula') as HTMLElement;
        const ib = root.querySelector('#mf-ib') as HTMLInputElement | null;
        const isEl = root.querySelector('#mf-is') as HTMLInputElement | null;
        const ip = root.querySelector('#mf-ip') as HTMLInputElement | null;
        const ipLbl = root.querySelector('#mf-ip-lbl') as HTMLElement | null;
        const stockPreview = root.querySelector('#mf-stock-preview') as HTMLElement | null;

        const syncConversion = () => {
          const hb = hasBox.checked;
          const hs = hasStrip.checked;
          (root.querySelector('#w-spb') as HTMLElement).style.display = hb && hs ? 'flex' : 'none';
          (root.querySelector('#w-pps') as HTMLElement).style.display = hs ? 'flex' : 'none';
          (root.querySelector('#w-ppb') as HTMLElement).style.display = hb ? 'flex' : 'none';
          (root.querySelector('#w-bp') as HTMLElement).style.display = hb ? 'flex' : 'none';
          (root.querySelector('#w-sp') as HTMLElement).style.display = hs ? 'flex' : 'none';
          const wib = root.querySelector('#w-ib') as HTMLElement | null;
          const wis = root.querySelector('#w-is') as HTMLElement | null;
          if (wib) wib.style.display = hb ? 'flex' : 'none';
          if (wis) wis.style.display = hs ? 'flex' : 'none';

          if (hb && hs) {
            ppb.readOnly = true;
            ppb.value = String(Math.max(1, (Number(spb.value) || 1) * (Number(pps.value) || 1)));
          } else {
            ppb.readOnly = false;
          }
          const u = base.value.trim() || 'Piece';
          if (ipLbl) ipLbl.textContent = `Opening ${u}s`;
          const buyPcVal = Math.max(0, Number(buyInput.value) || 0);
          const pPerBoxVal = Math.max(1, Number(ppb.value) || 1);
          const parts: string[] = [];
          if (hb) parts.push(`1 Box = ${hs ? `${spb.value} Strips = ` : ''}${ppb.value} ${u}s (Rs.${bp.value || 0})`);
          if (hs) parts.push(`1 Strip = ${pps.value} ${u}s (Rs.${sp.value || 0})`);
          parts.push(`1 ${u} = Rs.${pp.value || 0}`);
          if (buyPcVal > 0 && hb) parts.push(`Buy/Box ≈ Rs.${roundMoney(buyPcVal * pPerBoxVal).toFixed(2)}`);
          if (buyPcVal > 0) {
            const pcCode = encodePriceCode(buyPcVal, settings.priceCodeCipher);
            const stripCode = hs ? encodePriceCode(roundMoney(buyPcVal * Math.max(1, Number(pps.value) || 1)), settings.priceCodeCipher) : '';
            const boxCode = hb ? encodePriceCode(roundMoney(buyPcVal * pPerBoxVal), settings.priceCodeCipher) : '';
            const codeParts: string[] = [];
            if (pcCode) codeParts.push(`Pc:${pcCode}`);
            if (stripCode) codeParts.push(`Strip:${stripCode}`);
            if (boxCode) codeParts.push(`Box:${boxCode}`);
            if (codeParts.length > 0) parts.push(`🔑 Cost Code [${codeParts.join(' | ')}]`);
          }
          formula.textContent = parts.join('   •   ');

          if (stockPreview && ib && isEl && ip) {
            const cfgPreview = normalizeConversion({
              hasBox: hb,
              hasStrip: hs,
              baseUnitName: u,
              stripsPerBox: Number(spb.value) || 1,
              piecesPerStrip: Number(pps.value) || 1,
              piecesPerBox: Number(ppb.value) || 1,
            });
            const bq = hb ? Math.max(0, Math.floor(Number(ib.value) || 0)) : 0;
            const sq = hs ? Math.max(0, Math.floor(Number(isEl.value) || 0)) : 0;
            const pq = Math.max(0, Math.floor(Number(ip.value) || 0));
            const totalPcs = calculatePurchasePieces(cfgPreview, bq, sq, pq);
            if (totalPcs > 0) {
              const breakdown: string[] = [];
              if (bq > 0) breakdown.push(`${bq} Box`);
              if (sq > 0) breakdown.push(`${sq} Strip`);
              if (pq > 0) breakdown.push(`${pq} ${u}`);
              stockPreview.style.background = '#ecfdf5';
              stockPreview.style.color = '#065f46';
              stockPreview.style.border = '1px solid #a7f3d0';
              stockPreview.textContent = `✓ Opening Stock to be added: ${breakdown.join(' + ')} = ${totalPcs} ${u}s`;
            } else {
              stockPreview.style.background = '#fffbeb';
              stockPreview.style.color = '#92400e';
              stockPreview.style.border = '1px solid #fde68a';
              stockPreview.textContent =
                lang === 'ne'
                  ? `ℹ ओपनिङ स्टक 0 छ — अहिले Box / Strip / ${u} हाल्नुहोस् वा पछि "+ Add Stock" / Purchase बाट थप्नुहोस्।`
                  : `ℹ Opening stock is 0 — enter Boxes, Strips, or ${u}s above to stock immediately (or use "+ Add Stock" / Purchases later).`;
            }
          }
        };

        // Smart Medicine Type defaults (no forced strip for Syrup/Injection/Cream)
        root.querySelector('#mf-type')?.addEventListener('change', (e) => {
          const mt = (e.target as HTMLSelectElement).value;
          const noStrip = ['Syrup', 'Injection', 'Ointment / Cream', 'Drops', 'Inhaler', 'IV Fluid', 'Medical Device'].includes(mt);
          hasStrip.checked = !noStrip;
          base.value =
            mt === 'Syrup' || mt === 'Drops' || mt === 'IV Fluid'
              ? 'Bottle'
              : mt === 'Injection'
              ? 'Vial'
              : mt === 'Ointment / Cream'
              ? 'Tube'
              : mt === 'Capsule'
              ? 'Capsule'
              : mt === 'Tablet'
              ? 'Tablet'
              : 'Piece';
          if (noStrip) ppb.value = '12';
          syncConversion();
        });

        [hasBox, hasStrip, spb, pps, ppb, bp, sp, pp, buyInput, base, ib, isEl, ip].forEach((el) =>
          el?.addEventListener('input', syncConversion)
        );
        hasBox.addEventListener('change', syncConversion);
        hasStrip.addEventListener('change', syncConversion);

        const mrpEl = root.querySelector('#mf-mrp') as HTMLInputElement | null;

        // Auto-sync Box / Strip / Piece / MRP whenever any selling price is edited (works for both Add & Edit!)
        bp.addEventListener('change', () => {
          const boxVal = Number(bp.value) || 0;
          if (boxVal > 0) {
            const pPerBox = Math.max(1, Number(ppb.value) || 1);
            const sPerBox = Math.max(1, Number(spb.value) || 1);
            const calcPc = roundMoney(boxVal / pPerBox);
            const calcStrip = hasStrip.checked ? roundMoney(boxVal / sPerBox) : 0;
            pp.value = String(calcPc);
            if (hasStrip.checked) sp.value = String(calcStrip);
            if (mrpEl) mrpEl.value = String(hasStrip.checked ? calcStrip : calcPc);
            syncConversion();
          }
        });
        sp.addEventListener('change', () => {
          const stripVal = Number(sp.value) || 0;
          if (stripVal > 0 && hasStrip.checked) {
            const pPerStrip = Math.max(1, Number(pps.value) || 1);
            const sPerBox = Math.max(1, Number(spb.value) || 1);
            pp.value = String(roundMoney(stripVal / pPerStrip));
            if (hasBox.checked) bp.value = String(roundMoney(stripVal * sPerBox));
            if (mrpEl) mrpEl.value = String(roundMoney(stripVal));
            syncConversion();
          }
        });
        pp.addEventListener('change', () => {
          const pcVal = Number(pp.value) || 0;
          if (pcVal > 0) {
            const calcStrip = hasStrip.checked ? roundMoney(pcVal * Math.max(1, Number(pps.value) || 1)) : 0;
            const calcBox = hasBox.checked ? roundMoney(pcVal * Math.max(1, Number(ppb.value) || 1)) : 0;
            if (hasStrip.checked) sp.value = String(calcStrip);
            if (hasBox.checked) bp.value = String(calcBox);
            if (mrpEl) mrpEl.value = String(hasStrip.checked ? calcStrip : roundMoney(pcVal));
            syncConversion();
          }
        });

        root.querySelector('#mf-scan-bar')?.addEventListener('click', () => {
          openBarcodeScannerModal({
            lang,
            title: lang === 'ne' ? 'औषधि बारकोड स्क्यान' : 'Scan Medicine Barcode',
            onDetected: (code) => {
              (root.querySelector('#mf-bar') as HTMLInputElement).value = code;
              const derived = deriveDistinctUnitBarcodes({
                id: existing?.id || 'med_0',
                name: (root.querySelector('#mf-name') as HTMLInputElement).value || 'MED',
                barcode: code,
              });
              const sEl = root.querySelector('#mf-stripbar') as HTMLInputElement;
              const bEl = root.querySelector('#mf-boxbar') as HTMLInputElement;
              if (sEl && !sEl.value.trim()) sEl.value = derived.stripBarcode;
              if (bEl && !bEl.value.trim()) bEl.value = derived.boxBarcode;
              showToast(`${lang === 'ne' ? 'बारकोड स्क्यान भयो' : 'Barcode scanned'}: ${code}`, 'ok');
            },
          });
        });

        root.querySelector('#mf-gen-bar')?.addEventListener('click', () => {
          const fresh = generateFreshUnitBarcodeSet();
          (root.querySelector('#mf-bar') as HTMLInputElement).value = fresh.pieceBarcode;
          (root.querySelector('#mf-stripbar') as HTMLInputElement).value = fresh.stripBarcode;
          (root.querySelector('#mf-boxbar') as HTMLInputElement).value = fresh.boxBarcode;
          showToast('Generated 3 distinct numeric barcodes (890 PC / 891 Strip / 892 Box)', 'ok');
        });

        syncConversion();

        root.querySelector('#med-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          neCtrl.convertNow();
          const name = nameEnInput.value.trim();
          if (!name) return;
          const nameNe = nameNeInput.value.trim() || romanizedToNepali(name);

          const cfg = normalizeConversion({
            hasBox: hasBox.checked,
            hasStrip: hasStrip.checked,
            baseUnitName: base.value.trim() || 'Piece',
            stripsPerBox: Number(spb.value) || 1,
            piecesPerStrip: Number(pps.value) || 1,
            piecesPerBox: Number(ppb.value) || 1,
            boxPrice: Number(bp.value) || 0,
            stripPrice: Number(sp.value) || 0,
            piecePrice: Number(pp.value) || 0,
          });

          const nowIso = new Date().toISOString();
          const supName = (root.querySelector('#mf-sup') as HTMLInputElement).value.trim();
          const supObj = suppliers.find((s) => s.name === supName);
          const buyPc = roundMoney(Number((root.querySelector('#mf-buy') as HTMLInputElement).value) || 0);

          const med: Medicine = {
            id: existing?.id || generateId('med'),
            name,
            nameNe,
            genericName: (root.querySelector('#mf-gen') as HTMLInputElement).value.trim(),
            brandName: (root.querySelector('#mf-brand') as HTMLInputElement).value.trim(),
            companyName: (root.querySelector('#mf-comp') as HTMLInputElement).value.trim(),
            category: (root.querySelector('#mf-cat') as HTMLSelectElement).value,
            medicineType: (root.querySelector('#mf-type') as HTMLSelectElement).value,
            strength: (root.querySelector('#mf-str') as HTMLInputElement).value.trim(),
            barcode: (root.querySelector('#mf-bar') as HTMLInputElement).value.trim(),
            stripBarcode: (root.querySelector('#mf-stripbar') as HTMLInputElement).value.trim(),
            boxBarcode: (root.querySelector('#mf-boxbar') as HTMLInputElement).value.trim(),
            minStockPieces: Math.max(0, Math.floor(Number((root.querySelector('#mf-min') as HTMLInputElement).value) || 0)),
            rackNumber: (root.querySelector('#mf-rack') as HTMLInputElement).value.trim(),
            supplierId: supObj?.id || existing?.supplierId || '',
            supplierName: supName,
            prescriptionRequired: (root.querySelector('#mf-rx') as HTMLInputElement).checked,
            vatApplicable: (root.querySelector('#mf-vat') as HTMLInputElement).checked,
            hasBox: cfg.hasBox,
            hasStrip: cfg.hasStrip,
            baseUnitName: cfg.baseUnitName,
            stripsPerBox: cfg.stripsPerBox,
            piecesPerStrip: cfg.piecesPerStrip,
            piecesPerBox: cfg.piecesPerBox,
            boxPrice: roundMoney(Number(bp.value) || cfg.boxPrice),
            stripPrice: cfg.hasStrip ? roundMoney(Number(sp.value) || cfg.stripPrice) : 0,
            piecePrice: roundMoney(Number(pp.value) || cfg.piecePrice),
            mrp: roundMoney(Number((root.querySelector('#mf-mrp') as HTMLInputElement).value) || cfg.stripPrice || cfg.piecePrice),
            purchasePriceBox: roundMoney(buyPc * cfg.piecesPerBox),
            purchasePricePiece: buyPc,
            active: true,
            createdAt: existing?.createdAt || nowIso,
            updatedAt: nowIso,
            version: (existing?.version || 0) + 1,
          };

          await db.put('medicines', med);
          await enqueueSyncRecord('medicines', med.id, med);

          let addedOpeningPcs = 0;
          if (!isEdit) {
            const bno = (root.querySelector('#mf-bno') as HTMLInputElement).value.trim();
            const initBoxes = Number((root.querySelector('#mf-ib') as HTMLInputElement).value) || 0;
            const initStrips = Number((root.querySelector('#mf-is') as HTMLInputElement).value) || 0;
            const initPieces = Number((root.querySelector('#mf-ip') as HTMLInputElement).value) || 0;
            const totalPcs = calculatePurchasePieces(med, initBoxes, initStrips, initPieces);
            if (totalPcs > 0) {
              addedOpeningPcs = totalPcs;
              const exp = (root.querySelector('#mf-exp') as HTMLInputElement).value || expDefault;
              const mfg = (root.querySelector('#mf-mfg') as HTMLInputElement).value || today;
              const batch: MedicineBatch = {
                id: generateId('bat'),
                medicineId: med.id,
                batchNumber: bno || `OPEN-${today.replace(/-/g, '').slice(2)}`,
                mfgDate: mfg,
                expiryDate: exp,
                purchasePricePiece: buyPc,
                sellingPricePiece: med.piecePrice,
                mrp: med.mrp,
                totalPieces: totalPcs,
                initialPieces: totalPcs,
                rackNumber: med.rackNumber,
                supplierId: med.supplierId,
                supplierName: med.supplierName,
                status: daysUntilDate(exp, today) <= 0 ? 'expired' : 'active',
                createdAt: nowIso,
                updatedAt: nowIso,
                version: 1,
              };
              await db.put('batches', batch);
              await enqueueSyncRecord('batches', batch.id, batch);
            }
          } else if (existing) {
            // Propagate updated selling price / MRP / buy cost to active batches so barcode labels & POS never show stale prices
            const sellChanged = Math.abs(med.piecePrice - (existing.piecePrice || 0)) > 0.0001;
            const mrpChanged = Math.abs(med.mrp - (existing.mrp || 0)) > 0.0001;
            const costChanged = Math.abs(med.purchasePricePiece - (existing.purchasePricePiece || 0)) > 0.0001;
            if (sellChanged || mrpChanged || costChanged) {
              const medBatchesToSync = batches.filter((bt) => bt.medicineId === med.id && bt.status !== 'expired');
              for (const bt of medBatchesToSync) {
                const updatedBatch: MedicineBatch = {
                  ...bt,
                  sellingPricePiece: sellChanged ? med.piecePrice : bt.sellingPricePiece,
                  mrp: mrpChanged || sellChanged ? med.mrp : bt.mrp,
                  purchasePricePiece: costChanged ? med.purchasePricePiece : bt.purchasePricePiece,
                  updatedAt: nowIso,
                  version: (bt.version || 1) + 1,
                };
                await db.put('batches', updatedBatch);
                await enqueueSyncRecord('batches', updatedBatch.id, updatedBatch);
              }
            }
          }

          await appendAuditLog({
            entityType: 'medicine',
            entityId: med.id,
            action: isEdit ? 'UPDATE_MEDICINE' : 'CREATE_MEDICINE',
            summary: `${isEdit ? 'Updated' : 'Added'} medicine "${med.name}" (${med.strength})${addedOpeningPcs > 0 ? ` with +${addedOpeningPcs} opening pcs` : ''}`,
            beforeData: existing,
            afterData: med,
            user,
          });

          close();
          showToast(
            isEdit
              ? 'Medicine updated!'
              : addedOpeningPcs > 0
              ? `${med.name} saved + ${addedOpeningPcs} ${med.baseUnitName}s added to stock!`
              : `${med.name} saved! Click "+ Add Stock" or Purchases to add stock.`,
            'ok'
          );
          await reload();
        });
      },
    });
  };

  const openBatchesModal = (med: Medicine) => {
    const today = formatAdDate();
    const expDef = formatAdDate(new Date(Date.now() + 730 * 86400000));
    const medBatches = batches.filter((b) => b.medicineId === med.id);
    const currentTotalPcs = medBatches.reduce((s, b) => s + Math.max(0, b.totalPieces), 0);
    const defaultBatchNo = `B-${today.replace(/-/g, '').slice(2)}-${medBatches.length + 1}`;
    const defaultBuyBox = roundMoney((med.purchasePriceBox || med.purchasePricePiece * med.piecesPerBox) || 0);
    const unitInfoParts: string[] = [];
    if (med.hasBox) unitInfoParts.push(`1 Box = ${med.hasStrip ? `${med.stripsPerBox} Strip = ` : ''}${med.piecesPerBox} ${med.baseUnitName}s`);
    if (med.hasStrip) unitInfoParts.push(`1 Strip = ${med.piecesPerStrip} ${med.baseUnitName}s`);
    if (unitInfoParts.length === 0) unitInfoParts.push(`Unit: ${med.baseUnitName}`);

    const medNeLabel = (med.nameNe || '').trim() || romanizedToNepali(med.name);
    openModal({
      title: `📦 Stock & Batches — ${med.name}${medNeLabel && medNeLabel !== med.name ? ` / ${medNeLabel}` : ''} ${med.strength ? `(${med.strength})` : ''}`,
      size: 'lg',
      bodyHtml: `
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;margin-bottom:12px;background:#fffafd;border:1px solid #fbcfe8;">
          <div>
            <div style="font-size:11px;color:#64748b;font-weight:700;">Current Total Stock</div>
            <div class="tabular-nums" style="font-size:15px;font-weight:900;color:${currentTotalPcs > 0 ? '#047857' : '#be123c'};">${escHtml(decomposeStockPieces(currentTotalPcs, med).formatted)}</div>
          </div>
          <div style="font-size:11.5px;font-weight:800;color:#831843;">${escHtml(unitInfoParts.join('   •   '))}</div>
        </div>
        ${
          user.permissions.manageMedicines
            ? `
            <form id="add-batch-form" class="card-pink grid" style="gap:10px;margin-bottom:14px;">
              <strong style="font-size:13px;color:#831843;">➕ ${lang === 'ne' ? 'स्टक थप्नुहोस् (Add Stock — Box / Strip / Piece)' : 'Add Stock (Box / Strip / Piece)'}</strong>
              <div class="grid grid-3">
                <div class="field"><label>Batch No *</label><input id="ab-no" class="input mono" required value="${escHtml(defaultBatchNo)}" placeholder="B-102" /></div>
                <div class="field"><label>Mfg Date</label><input id="ab-mfg" type="date" class="input" value="${today}" /></div>
                <div class="field"><label>Expiry Date *</label><input id="ab-exp" type="date" class="input" value="${expDef}" required /></div>
                ${med.hasBox ? `<div class="field"><label>Boxes to Add</label><input id="ab-b" type="number" min="0" class="input" value="1" /></div>` : ''}
                ${med.hasStrip ? `<div class="field"><label>Strips to Add</label><input id="ab-s" type="number" min="0" class="input" value="${med.hasBox ? 0 : 1}" /></div>` : ''}
                <div class="field"><label>${escHtml(med.baseUnitName)}s to Add</label><input id="ab-p" type="number" min="0" class="input" value="${!med.hasBox && !med.hasStrip ? 1 : 0}" /></div>
                ${med.hasBox ? `<div class="field"><label>Buy Price / Box (Rs.)</label><input id="ab-buy-box" type="number" step="0.01" min="0" class="input" value="${defaultBuyBox}" /></div>` : ''}
                <div class="field"><label>Buy Price / ${escHtml(med.baseUnitName)} (Rs.)</label><input id="ab-buy" type="number" step="0.01" min="0" class="input" value="${med.purchasePricePiece}" /></div>
                <div class="field"><label>Rack</label><input id="ab-rack" class="input" value="${escHtml(med.rackNumber)}" /></div>
              </div>
              <div id="ab-preview" style="padding:8px 10px;border-radius:10px;font-size:12px;font-weight:800;"></div>
              <div style="display:flex;justify-content:flex-end;">
                <button type="submit" class="btn btn-primary">✓ ${lang === 'ne' ? 'स्टक सेभ गर्नुहोस् (Save Stock)' : 'Save & Add Stock'}</button>
              </div>
            </form>`
            : ''
        }
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Batch</th><th>Mfg → Expiry</th><th>Available Stock</th><th>Buy/Sell Pc</th><th>Status</th><th style="text-align:right;">Label</th></tr></thead>
            <tbody>
              ${
                medBatches.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:16px;">No batches yet — add stock above</td></tr>`
                  : medBatches
                      .map((b) => {
                        const d = daysUntilDate(b.expiryDate, today);
                        return `<tr>
                          <td class="mono" style="font-weight:800;color:#be185d;">${escHtml(b.batchNumber)}</td>
                          <td class="tabular-nums">${escHtml(b.mfgDate)} → <strong style="${d <= 0 ? 'color:#dc2626;' : ''}">${escHtml(b.expiryDate)}</strong></td>
                          <td class="tabular-nums" style="font-weight:700;">${escHtml(decomposeStockPieces(b.totalPieces, med).formatted)}</td>
                          <td class="tabular-nums">Rs.${b.purchasePricePiece} / Rs.${b.sellingPricePiece}</td>
                          <td><span class="badge ${d <= 0 ? 'badge-solid-red' : b.totalPieces <= 0 ? 'badge-amber' : 'badge-green'}">${d <= 0 ? 'EXPIRED' : b.totalPieces <= 0 ? 'EMPTY' : 'ACTIVE'}</span></td>
                          <td style="text-align:right;"><button type="button" class="btn btn-outline btn-sm" data-bc-batch="${b.id}" title="Print Barcode for this Batch">🏷</button></td>
                        </tr>`;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      `,
      onMount(root, close) {
        root.querySelectorAll<HTMLButtonElement>('[data-bc-batch]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const b = medBatches.find((x) => x.id === btn.dataset.bcBatch);
            if (!b) return;
            openBarcodePrintModal({
              items: [
                medicineToLabelItem(med, {
                  batchNumber: b.batchNumber,
                  expiryDate: b.expiryDate,
                  mrp: b.mrp || med.mrp,
                  piecePrice: b.sellingPricePiece || med.piecePrice,
                  purchasePricePiece: b.purchasePricePiece || med.purchasePricePiece,
                  defaultCopies: 1,
                }),
              ],
              settings,
              lang,
              user,
            });
          });
        });
        const bInput = root.querySelector('#ab-b') as HTMLInputElement | null;
        const sInput = root.querySelector('#ab-s') as HTMLInputElement | null;
        const pInput = root.querySelector('#ab-p') as HTMLInputElement | null;
        const buyBoxInput = root.querySelector('#ab-buy-box') as HTMLInputElement | null;
        const buyPcInput = root.querySelector('#ab-buy') as HTMLInputElement | null;
        const previewEl = root.querySelector('#ab-preview') as HTMLElement | null;

        const updatePreview = () => {
          if (!previewEl) return;
          const bq = Number(bInput?.value || 0);
          const sq = Number(sInput?.value || 0);
          const pq = Number(pInput?.value || 0);
          const pcs = calculatePurchasePieces(med, bq, sq, pq);
          const buyPcVal = Number(buyPcInput?.value || 0);
          const estCost = roundMoney(pcs * buyPcVal);
          if (pcs > 0) {
            const parts: string[] = [];
            if (med.hasBox && bq > 0) parts.push(`${bq} Box`);
            if (med.hasStrip && sq > 0) parts.push(`${sq} Strip`);
            if (pq > 0) parts.push(`${pq} ${med.baseUnitName}`);
            const newTotal = decomposeStockPieces(currentTotalPcs + pcs, med).formatted;
            previewEl.style.background = '#ecfdf5';
            previewEl.style.color = '#065f46';
            previewEl.style.border = '1px solid #a7f3d0';
            previewEl.textContent = `✓ Adding: ${parts.join(' + ')} = +${pcs} ${med.baseUnitName}s  •  New Total Stock: ${newTotal}${estCost > 0 ? `  •  Cost: Rs.${estCost.toFixed(2)}` : ''}`;
          } else {
            previewEl.style.background = '#fffbeb';
            previewEl.style.color = '#92400e';
            previewEl.style.border = '1px solid #fde68a';
            previewEl.textContent = `Enter Boxes, Strips, or ${med.baseUnitName}s (> 0) to add stock.`;
          }
        };

        buyBoxInput?.addEventListener('input', () => {
          const boxCost = Math.max(0, Number(buyBoxInput.value) || 0);
          if (buyPcInput) buyPcInput.value = String(roundMoney(boxCost / Math.max(1, med.piecesPerBox)));
          updatePreview();
        });
        buyPcInput?.addEventListener('input', () => {
          const pcCost = Math.max(0, Number(buyPcInput.value) || 0);
          if (buyBoxInput) buyBoxInput.value = String(roundMoney(pcCost * Math.max(1, med.piecesPerBox)));
          updatePreview();
        });
        [bInput, sInput, pInput].forEach((el) => el?.addEventListener('input', updatePreview));
        updatePreview();

        root.querySelector('#add-batch-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const bno = (root.querySelector('#ab-no') as HTMLInputElement).value.trim() || defaultBatchNo;
          const bQty = Number(bInput?.value || 0);
          const sQty = Number(sInput?.value || 0);
          const pQty = Number(pInput?.value || 0);
          const pcs = calculatePurchasePieces(med, bQty, sQty, pQty);
          if (pcs <= 0) {
            showToast('Enter quantity greater than 0 (Boxes / Strips / Pieces)', 'err');
            return;
          }
          const exp = (root.querySelector('#ab-exp') as HTMLInputElement).value || expDef;
          const mfg = (root.querySelector('#ab-mfg') as HTMLInputElement).value || today;
          const buyPcVal = roundMoney(Number(buyPcInput?.value || 0) || med.purchasePricePiece);
          const rackVal = (root.querySelector('#ab-rack') as HTMLInputElement).value.trim() || med.rackNumber;
          const nowIso = new Date().toISOString();

          const existingBatch = medBatches.find(
            (b) => b.batchNumber.trim().toLowerCase() === bno.toLowerCase()
          );

          const batch: MedicineBatch = existingBatch
            ? {
                ...existingBatch,
                mfgDate: mfg || existingBatch.mfgDate,
                expiryDate: exp || existingBatch.expiryDate,
                purchasePricePiece: buyPcVal || existingBatch.purchasePricePiece,
                sellingPricePiece: med.piecePrice || existingBatch.sellingPricePiece,
                mrp: med.mrp || existingBatch.mrp,
                totalPieces: existingBatch.totalPieces + pcs,
                initialPieces: existingBatch.initialPieces + pcs,
                rackNumber: rackVal,
                status: daysUntilDate(exp, today) <= 0 ? 'expired' : 'active',
                updatedAt: nowIso,
                version: (existingBatch.version || 1) + 1,
              }
            : {
                id: generateId('bat'),
                medicineId: med.id,
                batchNumber: bno,
                mfgDate: mfg,
                expiryDate: exp,
                purchasePricePiece: buyPcVal,
                sellingPricePiece: med.piecePrice,
                mrp: med.mrp,
                totalPieces: pcs,
                initialPieces: pcs,
                rackNumber: rackVal,
                supplierId: med.supplierId,
                supplierName: med.supplierName,
                status: daysUntilDate(exp, today) <= 0 ? 'expired' : 'active',
                createdAt: nowIso,
                updatedAt: nowIso,
                version: 1,
              };

          await db.put('batches', batch);
          await enqueueSyncRecord('batches', batch.id, batch);

          if (buyPcVal > 0 && buyPcVal !== med.purchasePricePiece) {
            const updatedMed: Medicine = {
              ...med,
              purchasePricePiece: buyPcVal,
              purchasePriceBox: roundMoney(buyPcVal * Math.max(1, med.piecesPerBox)),
              updatedAt: nowIso,
              version: (med.version || 1) + 1,
            };
            await db.put('medicines', updatedMed);
            await enqueueSyncRecord('medicines', updatedMed.id, updatedMed);
          }

          await appendAuditLog({
            entityType: 'batch',
            entityId: batch.id,
            action: existingBatch ? 'ADD_BATCH_STOCK' : 'ADD_BATCH',
            summary: `${existingBatch ? 'Added stock to' : 'Created'} batch ${batch.batchNumber} (+${pcs} pcs) for ${med.name}`,
            beforeData: existingBatch,
            afterData: batch,
            user,
          });
          close();
          showToast(`Stock added! +${pcs} ${med.baseUnitName}s (Batch ${batch.batchNumber})`, 'ok');
          await reload();
        });
      },
    });
  };

  const renderList = () => {
    const q = query.trim().toLowerCase();
    const today = formatAdDate();
    const statsEl = container.querySelector('#med-stats') as HTMLElement | null;
    if (statsEl) {
      let inStockCount = 0;
      let outStockCount = 0;
      for (const m of medicines) {
        const pcs = batches.filter((b) => b.medicineId === m.id).reduce((s, b) => s + Math.max(0, b.totalPieces), 0);
        if (pcs > 0) inStockCount++;
        else outStockCount++;
      }
      statsEl.innerHTML = `
        <span class="badge badge-pink">Items: ${medicines.length}</span>
        <span class="badge badge-green">In Stock: ${inStockCount}</span>
        ${outStockCount > 0 ? `<span class="badge badge-red">0 Stock: ${outStockCount}</span>` : ''}
      `;
    }
    const filtered = medicines.filter((m) => {
      if (category && m.category !== category) return false;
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
    });

    if (filtered.length === 0) {
      tableHost.innerHTML = `<div style="text-align:center;padding:36px;color:#64748b;font-size:13px;">${
        lang === 'ne' ? 'कुनै औषधि भेटिएन। माथिबाट नयाँ औषधि थप्नुहोस्।' : 'No medicines found. Click "+ Add Medicine" above.'
      }</div>`;
      return;
    }

    tableHost.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Medicine / Generic</th>
              <th>Company / Type</th>
              <th>Box / Strip / Piece</th>
              <th>Prices (Rs.)</th>
              <th>Item Profit</th>
              <th>Stock</th>
              <th>Rack / Flags</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map((m) => {
                const mb = batches.filter((b) => b.medicineId === m.id);
                const totalPcs = mb.reduce((s, b) => s + Math.max(0, b.totalPieces), 0);
                const decomp = decomposeStockPieces(totalPcs, m);
                const isLow = totalPcs <= m.minStockPieces;
                const activeBatchWithStock = mb
                  .filter((b) => b.totalPieces > 0)
                  .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))[0];
                const buyPerPc =
                  activeBatchWithStock?.purchasePricePiece ||
                  mb[0]?.purchasePricePiece ||
                  m.purchasePricePiece ||
                  0;
                const profitPc = roundMoney(m.piecePrice - buyPerPc);
                const marginPct = m.piecePrice > 0 ? roundMoney((profitPc / m.piecePrice) * 100) : 0;
                const profitStrip = m.hasStrip ? roundMoney(m.stripPrice - buyPerPc * m.piecesPerStrip) : 0;
                const profitBox = m.hasBox ? roundMoney(m.boxPrice - buyPerPc * m.piecesPerBox) : 0;
                const profitColor = profitPc > 0 ? '#047857' : profitPc < 0 ? '#be123c' : '#64748b';
                const hasExp = mb.some((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today) <= 0);
                const hasNear = mb.some(
                  (b) =>
                    b.totalPieces > 0 &&
                    daysUntilDate(b.expiryDate, today) > 0 &&
                    daysUntilDate(b.expiryDate, today) <= settings.nearExpiryAlertDays
                );
                const medNameNe = (m.nameNe || '').trim() || romanizedToNepali(m.name);
                return `<tr>
                  <td>
                    <div style="font-weight:800;color:#0f172a;">${escHtml(m.name)} <span style="color:#be185d;">${escHtml(m.strength)}</span></div>
                    ${medNameNe && medNameNe !== m.name ? `<div style="font-size:11.5px;font-weight:700;color:#831843;">${escHtml(medNameNe)}</div>` : ''}
                    <div style="font-size:11px;color:#64748b;">${escHtml(m.genericName || '—')} ${m.barcode ? `• #${escHtml(m.barcode)}` : ''}</div>
                  </td>
                  <td>
                    <div style="font-weight:600;">${escHtml(m.companyName || m.brandName || '—')}</div>
                    <div style="font-size:11px;color:#64748b;">${escHtml(m.category)} • ${escHtml(m.medicineType)}</div>
                  </td>
                  <td style="font-size:11.5px;font-weight:700;color:#831843;">
                    ${m.hasBox ? `1 Box = ${m.hasStrip ? `${m.stripsPerBox} Strip = ` : ''}${m.piecesPerBox} ${escHtml(m.baseUnitName)}` : m.hasStrip ? `1 Strip = ${m.piecesPerStrip} ${escHtml(m.baseUnitName)}` : `Per ${escHtml(m.baseUnitName)}`}
                  </td>
                  <td class="tabular-nums">
                    <div style="display:flex;flex-wrap:wrap;gap:4px;">
                      ${m.hasBox ? `<span class="badge badge-pink">Box ${m.boxPrice}</span>` : ''}
                      ${m.hasStrip ? `<span class="badge badge-pink">Strip ${m.stripPrice}</span>` : ''}
                      <span class="badge" style="background:#f1f5f9;color:#334155;">${escHtml(m.baseUnitName)} ${m.piecePrice}</span>
                    </div>
                  </td>
                  <td class="tabular-nums">
                    <div style="font-weight:800;font-size:12px;color:${profitColor};">
                      ${buyPerPc > 0 ? `${profitPc >= 0 ? '+' : ''}${profitPc.toFixed(2)}/${escHtml(m.baseUnitName)} (${marginPct.toFixed(1)}%)` : '—'}
                    </div>
                    <div style="font-size:10.5px;color:#64748b;margin-top:2px;">
                      ${
                        buyPerPc > 0
                          ? `Buy ${buyPerPc.toFixed(2)}${m.hasStrip ? ` • Strip ${profitStrip >= 0 ? '+' : ''}${profitStrip.toFixed(2)}` : ''}${m.hasBox ? ` • Box ${profitBox >= 0 ? '+' : ''}${profitBox.toFixed(2)}` : ''}`
                          : 'Set purchase cost'
                      }
                    </div>
                  </td>
                  <td>
                    <div class="tabular-nums" style="font-weight:800;color:${isLow ? '#be123c' : '#047857'};">${escHtml(decomp.formatted)}</div>
                    <div style="display:flex;flex-wrap:wrap;gap:3px;margin-top:3px;">
                      ${totalPcs === 0 ? `<span class="badge badge-red">OUT</span>` : isLow ? `<span class="badge badge-amber">LOW</span>` : ''}
                      ${hasExp ? `<span class="badge badge-solid-red">EXPIRED</span>` : ''}
                      ${hasNear ? `<span class="badge badge-amber">NEAR EXP</span>` : ''}
                    </div>
                  </td>
                  <td>
                    <div style="font-weight:700;">${escHtml(m.rackNumber || '—')}</div>
                    <div style="display:flex;gap:3px;margin-top:2px;">
                      ${m.prescriptionRequired ? `<span class="badge badge-solid-pink">Rx</span>` : ''}
                      ${m.vatApplicable ? `<span class="badge badge-pink">VAT</span>` : ''}
                    </div>
                  </td>
                  <td style="text-align:right;white-space:nowrap;">
                    <button type="button" class="btn btn-outline btn-sm" data-bc="${m.id}" title="Print Barcode Label">🏷</button>
                    <button type="button" class="btn ${totalPcs === 0 ? 'btn-primary' : 'btn-soft'} btn-sm" data-bat="${m.id}">+ ${totalPcs === 0 ? 'Add Stock' : `Stock (${mb.length})`}</button>
                    ${user.permissions.manageMedicines ? `<button type="button" class="btn btn-outline btn-sm" data-edit="${m.id}">Edit</button>` : ''}
                    ${user.permissions.deleteMedicines ? `<button type="button" class="btn btn-danger-soft btn-sm" data-del="${m.id}">Del</button>` : ''}
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;

    tableHost.querySelectorAll<HTMLButtonElement>('[data-bc]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = medicines.find((x) => x.id === b.dataset.bc);
        if (!m) return;
        const latestBatch = batches
          .filter((bt) => bt.medicineId === m.id)
          .sort((a, b2) => (b2.updatedAt || b2.expiryDate).localeCompare(a.updatedAt || a.expiryDate))[0];
        openBarcodePrintModal({
          items: [
            medicineToLabelItem(m, {
              batchNumber: latestBatch?.batchNumber,
              expiryDate: latestBatch?.expiryDate,
              // Always print the latest updated medicine prices & cost code (never stale old batch prices)
              mrp: m.mrp || latestBatch?.mrp,
              piecePrice: m.piecePrice || latestBatch?.sellingPricePiece,
              stripPrice: m.stripPrice,
              boxPrice: m.boxPrice,
              purchasePricePiece: m.purchasePricePiece || latestBatch?.purchasePricePiece,
              purchasePriceBox: m.purchasePriceBox,
              defaultCopies: 1,
            }),
          ],
          settings,
          lang,
          user,
        });
      });
    });
    tableHost.querySelectorAll<HTMLButtonElement>('[data-bat]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = medicines.find((x) => x.id === b.dataset.bat);
        if (m) openBatchesModal(m);
      });
    });
    tableHost.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = medicines.find((x) => x.id === b.dataset.edit);
        if (m) openMedicineFormModal(m);
      });
    });
    tableHost.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = medicines.find((x) => x.id === b.dataset.del);
        if (!m) return;
        openModal({
          title: 'Confirm Delete Medicine',
          size: 'sm',
          bodyHtml: `<p style="font-size:13px;">Remove <strong>${escHtml(m.name)}</strong>? Past bills and audit records are safely preserved.</p>`,
          footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="button" class="btn btn-danger" data-ok>Delete</button>`,
          onMount(root, close) {
            root.querySelector('[data-c]')?.addEventListener('click', close);
            root.querySelector('[data-ok]')?.addEventListener('click', async () => {
              const archived: Medicine = { ...m, active: false, updatedAt: new Date().toISOString(), version: (m.version || 1) + 1 };
              await db.put('medicines', archived);
              await enqueueSyncRecord('medicines', archived.id, archived);
              await appendAuditLog({
                entityType: 'medicine',
                entityId: archived.id,
                action: 'ARCHIVE_MEDICINE',
                summary: `Archived medicine "${archived.name}"`,
                beforeData: m,
                user,
              });
              close();
              showToast(`Removed ${m.name}`, 'ok');
              await reload();
            });
          },
        });
      });
    });
  };

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    renderList();
  });
  catSelect.addEventListener('change', () => {
    category = catSelect.value;
    renderList();
  });
  container.querySelector('#btn-add-med')?.addEventListener('click', () => openMedicineFormModal());
  container.querySelector('#btn-print-all-bc')?.addEventListener('click', () => {
    const q = query.trim().toLowerCase();
    const filtered = medicines.filter((m) => {
      if (category && m.category !== category) return false;
      if (!q) return true;
      const mNe = ((m.nameNe || '').trim() || romanizedToNepali(m.name)).toLowerCase();
      return (
        m.name.toLowerCase().includes(q) ||
        mNe.includes(q) ||
        m.genericName.toLowerCase().includes(q) ||
        m.brandName.toLowerCase().includes(q) ||
        m.companyName.toLowerCase().includes(q) ||
        m.barcode.toLowerCase().includes(q)
      );
    });
    const labelItems = filtered.map((m) => {
      const latestBatch = batches
        .filter((bt) => bt.medicineId === m.id)
        .sort((a, b2) => (b2.updatedAt || b2.expiryDate).localeCompare(a.updatedAt || a.expiryDate))[0];
      return medicineToLabelItem(m, {
        batchNumber: latestBatch?.batchNumber,
        expiryDate: latestBatch?.expiryDate,
        mrp: m.mrp || latestBatch?.mrp,
        piecePrice: m.piecePrice || latestBatch?.sellingPricePiece,
        stripPrice: m.stripPrice,
        boxPrice: m.boxPrice,
        purchasePricePiece: m.purchasePricePiece || latestBatch?.purchasePricePiece,
        purchasePriceBox: m.purchasePriceBox,
        defaultCopies: 1,
      });
    });
    openBarcodePrintModal({
      items: labelItems,
      settings,
      lang,
      user,
      title: `🏷 Print Barcodes (${labelItems.length} items)`,
    });
  });

  await reload();
}
