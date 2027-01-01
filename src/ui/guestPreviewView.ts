import { computeInvoiceTotals, createDefaultShopSettings } from '../db/database';
import { generateCode128Svg } from '../services/barcodePrinter';
import { escHtml, exportInvoicePdf, renderInvoiceHtml } from '../services/receiptRenderer';
import type { BillPrintLanguage, Invoice, InvoiceItem, Language, SaleUnitMode, ShopSettings } from '../types';
import { getNepalFiscalYear, getTodayDualDate } from '../utils/bsCalendar';
import { romanizedToNepali } from '../utils/nepaliTransliterate';
import { DEFAULT_PRICE_CODE_CIPHER, encodePriceCode, normalizePriceCodeCipher } from '../utils/priceCode';
import { calculateSaleUnits, roundMoney } from '../utils/unitConversion';
import { showToast } from './helpers';

interface DemoMedicine {
  id: string;
  name: string;
  nameNe: string;
  genericName: string;
  strength: string;
  barcode: string;
  batchNumber: string;
  expiryDate: string;
  baseUnitName: string;
  hasBox: boolean;
  hasStrip: boolean;
  stripsPerBox: number;
  piecesPerStrip: number;
  piecesPerBox: number;
  boxPrice: number;
  stripPrice: number;
  piecePrice: number;
  purchasePricePiece: number;
  stockPieces: number;
  vatApplicable: boolean;
  prescriptionRequired?: boolean;
}

const DEMO_MEDICINES: DemoMedicine[] = [
  {
    id: 'demo_para',
    name: 'PARACETAMOL 500 MG',
    nameNe: romanizedToNepali('PARACETAMOL 500 MG'),
    genericName: 'Acetaminophen',
    strength: '500 mg',
    barcode: '8901000010011',
    batchNumber: 'P-2601',
    expiryDate: '2028-06-30',
    baseUnitName: 'Tablet',
    hasBox: true,
    hasStrip: true,
    stripsPerBox: 10,
    piecesPerStrip: 10,
    piecesPerBox: 100,
    boxPrice: 200,
    stripPrice: 22,
    piecePrice: 2.5,
    purchasePricePiece: 1.5,
    stockPieces: 450,
    vatApplicable: false,
  },
  {
    id: 'demo_amox',
    name: 'AMOXICILLIN 500 MG',
    nameNe: romanizedToNepali('AMOXICILLIN 500 MG'),
    genericName: 'Amoxicillin Trihydrate',
    strength: '500 mg',
    barcode: '8901000010028',
    batchNumber: 'AM-2604',
    expiryDate: '2028-03-15',
    baseUnitName: 'Capsule',
    hasBox: true,
    hasStrip: true,
    stripsPerBox: 10,
    piecesPerStrip: 10,
    piecesPerBox: 100,
    boxPrice: 950,
    stripPrice: 100,
    piecePrice: 11,
    purchasePricePiece: 7.2,
    stockPieces: 220,
    vatApplicable: false,
    prescriptionRequired: true,
  },
  {
    id: 'demo_pantop',
    name: 'PANTOP 40 MG',
    nameNe: romanizedToNepali('PANTOP 40 MG'),
    genericName: 'Pantoprazole',
    strength: '40 mg',
    barcode: '8901000010035',
    batchNumber: 'PT-2611',
    expiryDate: '2028-09-20',
    baseUnitName: 'Tablet',
    hasBox: true,
    hasStrip: true,
    stripsPerBox: 10,
    piecesPerStrip: 10,
    piecesPerBox: 100,
    boxPrice: 820,
    stripPrice: 85,
    piecePrice: 9,
    purchasePricePiece: 6,
    stockPieces: 310,
    vatApplicable: false,
  },
  {
    id: 'demo_cough',
    name: 'COUGH SYRUP 100 ML',
    nameNe: romanizedToNepali('COUGH SYRUP 100 ML'),
    genericName: 'Ambroxol + Guaifenesin',
    strength: '100 ml',
    barcode: '8901000010042',
    batchNumber: 'CS-2609',
    expiryDate: '2027-12-31',
    baseUnitName: 'Bottle',
    hasBox: true,
    hasStrip: false,
    stripsPerBox: 1,
    piecesPerStrip: 1,
    piecesPerBox: 12,
    boxPrice: 1320,
    stripPrice: 0,
    piecePrice: 115,
    purchasePricePiece: 82,
    stockPieces: 48,
    vatApplicable: true,
  },
  {
    id: 'demo_ors',
    name: 'ORS JEEVANJAL',
    nameNe: romanizedToNepali('ORS JEEVANJAL'),
    genericName: 'Oral Rehydration Salts',
    strength: '21 gm',
    barcode: '8901000010059',
    batchNumber: 'OR-2602',
    expiryDate: '2028-11-10',
    baseUnitName: 'Sachet',
    hasBox: true,
    hasStrip: false,
    stripsPerBox: 1,
    piecesPerStrip: 1,
    piecesPerBox: 50,
    boxPrice: 680,
    stripPrice: 0,
    piecePrice: 15,
    purchasePricePiece: 10,
    stockPieces: 160,
    vatApplicable: false,
  },
  {
    id: 'demo_cet',
    name: 'CETIRIZINE 10 MG',
    nameNe: romanizedToNepali('CETIRIZINE 10 MG'),
    genericName: 'Cetirizine HCl',
    strength: '10 mg',
    barcode: '8901000010066',
    batchNumber: 'CT-2605',
    expiryDate: '2028-07-01',
    baseUnitName: 'Tablet',
    hasBox: true,
    hasStrip: true,
    stripsPerBox: 10,
    piecesPerStrip: 10,
    piecesPerBox: 100,
    boxPrice: 360,
    stripPrice: 40,
    piecePrice: 4.5,
    purchasePricePiece: 2.5,
    stockPieces: 500,
    vatApplicable: false,
  },
];

function buildDemoItem(
  med: DemoMedicine,
  mode: SaleUnitMode,
  boxQty: number,
  stripQty: number,
  pieceQty: number
): InvoiceItem {
  const res = calculateSaleUnits(
    {
      hasBox: med.hasBox,
      hasStrip: med.hasStrip,
      baseUnitName: med.baseUnitName,
      stripsPerBox: med.stripsPerBox,
      piecesPerStrip: med.piecesPerStrip,
      piecesPerBox: med.piecesPerBox,
      boxPrice: med.boxPrice,
      stripPrice: med.stripPrice,
      piecePrice: med.piecePrice,
    },
    { mode, boxQty, stripQty, pieceQty }
  );
  return {
    lineId: `demo_ln_${med.id}_${mode}_${Math.random().toString(36).slice(2, 6)}`,
    medicineId: med.id,
    batchId: `demo_bat_${med.id}`,
    medicineName: med.name,
    medicineNameNe: med.nameNe,
    genericName: med.genericName,
    batchNumber: med.batchNumber,
    expiryDate: med.expiryDate,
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
    discountPercent: 0,
    discountAmount: 0,
    vatApplicable: med.vatApplicable,
    taxableAmount: 0,
    vatAmount: 0,
    lineTotal: res.grossAmount,
    purchaseCostPiece: med.purchasePricePiece,
    purchaseCostTotal: roundMoney(res.totalPieces * med.purchasePricePiece),
  };
}

function makeDemoSettings(base: ShopSettings, vatOn: boolean, paperWidth: '58mm' | '80mm', billLang: BillPrintLanguage): ShopSettings {
  const def = createDefaultShopSettings();
  const hasRealName = Boolean(base.pharmacyName?.trim());
  return {
    ...def,
    ...base,
    pharmacyName: hasRealName ? base.pharmacyName : 'Shree Ganesh Pharmacy',
    pharmacyNameNe: (base.pharmacyNameNe || '').trim() || (hasRealName ? romanizedToNepali(base.pharmacyName) : 'श्री गणेश फार्मेसी'),
    phone: base.phone || '9800000000',
    panNumber: base.panNumber || '601234567',
    vatRegistered: vatOn,
    vatNumber: vatOn ? base.vatNumber || '601234567' : '',
    defaultVatRate: vatOn ? base.defaultVatRate || 13 : 0,
    registrationNumber: base.registrationNumber || 'DDA-1234/082',
    licenseNumber: base.licenseNumber || 'PH-8890',
    receiptHeaderEn: base.receiptHeaderEn || 'Quality Medicines • Trusted Service',
    receiptHeaderNe: base.receiptHeaderNe || 'गुणस्तरीय औषधि • भरपर्दो सेवा',
    receiptFooterEn: base.receiptFooterEn || 'Thank you! Get well soon.',
    receiptFooterNe: base.receiptFooterNe || 'धन्यवाद! शीघ्र स्वास्थ्यलाभको कामना।',
    address: base.address?.districtNameEn
      ? base.address
      : {
          provinceId: 3,
          provinceNameEn: 'Bagmati',
          provinceNameNe: 'बागमती',
          districtId: 27,
          districtNameEn: 'Kathmandu',
          districtNameNe: 'काठमाडौँ',
          localLevelId: 1,
          localLevelNameEn: 'Kathmandu',
          localLevelNameNe: 'काठमाडौँ',
          localLevelTypeEn: 'Metropolitan City',
          localLevelTypeNe: 'महानगरपालिका',
          wardNo: '10',
          tole: 'New Baneshwor',
          streetHouseNo: '',
        },
    printer: {
      ...def.printer,
      ...base.printer,
      paperWidth,
      printLanguage: billLang,
      showBatchExpiry: true,
    },
  };
}

/**
 * 100% Isolated, Read-Only Guest Preview Mode.
 * Never reads/writes IndexedDB, never modifies license state, and never creates any account or backup.
 */
export function renderGuestPreview(params: {
  container: HTMLElement;
  settings: ShopSettings;
  lang: Language;
  onExit: () => void;
  onLangChange: (l: Language) => void;
}): void {
  const { container, settings: baseSettings, lang, onExit, onLangChange } = params;
  const today = getTodayDualDate();
  const fiscalYear = getNepalFiscalYear(today.ad);

  let activeTab: 'bill' | 'pos' | 'barcode' | 'overview' = 'bill';
  let billFormat: 'billpad' | 'thermal' = baseSettings.printer?.receiptFormat || 'billpad';
  let paperWidth: '58mm' | '80mm' = baseSettings.printer?.paperWidth || '80mm';
  let printLang: BillPrintLanguage = 'both';
  let vatMode = true;
  let customerName = 'Sita Sharma / सीता शर्मा';
  let customerPhone = '9841000000';
  let discPct = 0;

  let demoCart: InvoiceItem[] = [
    buildDemoItem(DEMO_MEDICINES[0], 'strip', 0, 2, 0),
    buildDemoItem(DEMO_MEDICINES[1], 'strip', 0, 1, 0),
    buildDemoItem(DEMO_MEDICINES[3], 'piece', 0, 0, 1),
    buildDemoItem(DEMO_MEDICINES[4], 'piece', 0, 0, 3),
  ];

  const buildDemoInvoice = (): Invoice => {
    const demoSettings = makeDemoSettings(baseSettings, vatMode, paperWidth, printLang);
    const totals = computeInvoiceTotals(
      demoCart,
      discPct,
      0,
      demoSettings.vatRegistered,
      demoSettings.defaultVatRate
    );
    return {
      id: 'guest_demo_inv',
      transactionId: 'guest-demo-tx',
      invoiceNumber: 'DEMO-083/84-0001',
      fiscalYear,
      invoiceType: 'SALE',
      dateAd: today.ad,
      dateBs: today.bs,
      timeStr: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      customerName: customerName.trim() || 'Walk-in Customer',
      customerPhone: customerPhone.trim(),
      doctorName: 'Dr. R. K. Adhikari',
      prescriptionNumber: 'RX-2026-041',
      items: totals.items,
      subtotal: totals.subtotal,
      billDiscountPercent: discPct,
      billDiscountAmount: totals.billDiscountAmount,
      totalDiscount: totals.totalDiscount,
      taxableAmount: totals.taxableAmount,
      nonTaxableAmount: totals.nonTaxableAmount,
      vatRate: demoSettings.vatRegistered ? demoSettings.defaultVatRate : 0,
      vatAmount: totals.vatAmount,
      grandTotal: totals.grandTotal,
      paidAmount: totals.grandTotal,
      changeAmount: 0,
      dueAmount: 0,
      paymentMethod: 'cash',
      paymentBreakdown: { cash: totals.grandTotal, card: 0, qr: 0 },
      status: 'completed',
      printCount: 0,
      createdByUserId: 'guest_preview',
      createdByName: 'Guest Preview',
      deviceId: 'DEMO',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };
  };

  const paint = (resetScroll = false) => {
    const prevScrollEl = container.querySelector<HTMLElement>('#gp-scroll-root');
    const prevScrollTop = resetScroll ? 0 : prevScrollEl?.scrollTop || 0;
    const demoSettings = makeDemoSettings(baseSettings, vatMode, paperWidth, printLang);
    const inv = buildDemoInvoice();
    const totalCost = roundMoney(inv.items.reduce((s, it) => s + it.purchaseCostTotal, 0));
    const totalProfit = roundMoney(inv.grandTotal - inv.vatAmount - totalCost);
    const marginPct = inv.subtotal > 0 ? roundMoney((totalProfit / (inv.grandTotal - inv.vatAmount || 1)) * 100) : 0;

    container.innerHTML = `
      <div id="gp-scroll-root" style="height:100%;max-height:100dvh;width:100%;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;background:linear-gradient(180deg,#fdf2f8 0%,#fff 45%);padding:12px 14px 36px;box-sizing:border-box;">
        <div style="max-width:1180px;margin:0 auto;display:grid;gap:12px;">
          <!-- Guest Mode Top Banner -->
          <div class="card" style="background:linear-gradient(135deg,#831843,#db2777);color:#fff;border:none;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:12px 16px;">
            <div>
              <div style="font-size:15px;font-weight:900;">👁 Guest Preview Mode — ${lang === 'ne' ? 'बिल र सफ्टवेयर हेर्नुहोस्' : 'बिल और सॉफ्टवेयर डेमो देखें'}</div>
              <div style="font-size:11.5px;opacity:0.92;margin-top:2px;">
                ${
                  lang === 'ne'
                    ? 'यो सिर्फ हेर्नको लागि हो — कुनै पनि रियल डाटा सेभ वा डिलिट हुँदैन।'
                    : 'सिर्फ देखने के लिए है — कोई भी असली डेटा सेव या डिलीट नहीं होगा।'
                }
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <button type="button" id="gp-lang-btn" class="btn btn-sm" style="background:rgba(255,255,255,0.2);color:#fff;border:1px solid rgba(255,255,255,0.35);">${lang === 'ne' ? 'English' : 'नेपाली'}</button>
              <button type="button" id="gp-exit-btn" class="btn btn-sm" style="background:#fff;color:#831843;font-weight:900;">← ${lang === 'ne' ? 'बाहिर निस्कनुहोस् / Login' : 'Back to Login / Create ID'}</button>
            </div>
          </div>

          <!-- Navigation Tabs -->
          <div class="card" style="padding:8px 10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
            <div class="tabs-bar" style="margin:0;flex-wrap:wrap;">
              <button type="button" class="tab-btn ${activeTab === 'bill' ? 'active' : ''}" data-gt="bill">🧾 Bill Preview (${lang === 'ne' ? 'बिल कस्तो हुन्छ' : 'बिल कैसा होगा'})</button>
              <button type="button" class="tab-btn ${activeTab === 'pos' ? 'active' : ''}" data-gt="pos">🛒 Demo POS (${demoCart.length} items)</button>
              <button type="button" class="tab-btn ${activeTab === 'barcode' ? 'active' : ''}" data-gt="barcode">🏷 Barcode (52×25mm)</button>
              <button type="button" class="tab-btn ${activeTab === 'overview' ? 'active' : ''}" data-gt="overview">📊 Features & Profit</button>
            </div>
            <span class="badge badge-pink">SAMPLE DATA ONLY</span>
          </div>

          <div id="gp-body"></div>
        </div>
      </div>`;

    container.querySelector('#gp-exit-btn')?.addEventListener('click', onExit);
    container.querySelector('#gp-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
    container.querySelectorAll<HTMLButtonElement>('[data-gt]').forEach((b) => {
      b.addEventListener('click', () => {
        activeTab = b.dataset.gt as typeof activeTab;
        paint(true);
      });
    });

    const restoreScroll = () => {
      const scrollEl = container.querySelector<HTMLElement>('#gp-scroll-root');
      if (scrollEl && prevScrollTop > 0) {
        scrollEl.scrollTop = prevScrollTop;
      }
    };

    const body = container.querySelector('#gp-body') as HTMLElement;

    if (activeTab === 'bill') {
      body.innerHTML = `
        <div class="grid" style="gap:12px;">
          <div class="card" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:12px 14px;">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <div class="tabs-bar" style="margin:0;">
                <button type="button" class="tab-btn ${billFormat === 'billpad' ? 'active' : ''}" data-bfmt="billpad">📄 Nepal Bill Pad (A4)</button>
                <button type="button" class="tab-btn ${billFormat === 'thermal' ? 'active' : ''}" data-bfmt="thermal">🧾 Thermal (${paperWidth})</button>
              </div>
              ${
                billFormat === 'thermal'
                  ? `<div class="tabs-bar" style="margin:0;">
                      <button type="button" class="tab-btn ${paperWidth === '80mm' ? 'active' : ''}" data-pw="80mm">80mm</button>
                      <button type="button" class="tab-btn ${paperWidth === '58mm' ? 'active' : ''}" data-pw="58mm">58mm</button>
                    </div>`
                  : ''
              }
              <div class="tabs-bar" style="margin:0;">
                <button type="button" class="tab-btn ${printLang === 'both' ? 'active' : ''}" data-pl="both">नेपाली + Eng</button>
                <button type="button" class="tab-btn ${printLang === 'ne' ? 'active' : ''}" data-pl="ne">नेपाली</button>
                <button type="button" class="tab-btn ${printLang === 'en' ? 'active' : ''}" data-pl="en">English</button>
              </div>
              <label style="display:flex;align-items:center;gap:5px;font-size:12px;font-weight:800;color:#831843;cursor:pointer;">
                <input type="checkbox" id="gp-vat-toggle" ${vatMode ? 'checked' : ''} style="accent-color:#db2777;" />
                VAT (13%)
              </label>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:7px;">
              <button type="button" id="gp-pdf-btn" class="btn btn-soft btn-sm">⬇ Sample PDF</button>
              <button type="button" id="gp-print-btn" class="btn btn-primary btn-sm">🖨 Print Sample Bill</button>
            </div>
          </div>

          <div class="card" style="background:#f1f5f9;padding:16px;overflow-x:auto;display:flex;justify-content:center;">
            <div style="width:100%;max-width:${billFormat === 'thermal' ? (paperWidth === '58mm' ? '300px' : '380px') : '820px'};">
              ${renderInvoiceHtml(inv, demoSettings, billFormat, printLang)}
            </div>
          </div>

          <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:10px 14px;background:#ecfdf5;border:1px solid #a7f3d0;">
            <div class="tabular-nums" style="font-size:12.5px;font-weight:800;color:#065f46;">
              Sample Bill Profit View: Sale Rs. ${inv.grandTotal.toFixed(2)} • Cost Rs. ${totalCost.toFixed(2)} • Profit +Rs. ${totalProfit.toFixed(2)} (${marginPct.toFixed(1)}%)
            </div>
            <button type="button" id="gp-try-pos" class="btn btn-primary btn-sm">🛒 खुद Demo Bill बनाकर देखें →</button>
          </div>
        </div>`;

      body.querySelectorAll<HTMLButtonElement>('[data-bfmt]').forEach((b) => {
        b.addEventListener('click', () => {
          billFormat = b.dataset.bfmt as 'billpad' | 'thermal';
          paint();
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-pw]').forEach((b) => {
        b.addEventListener('click', () => {
          paperWidth = b.dataset.pw as '58mm' | '80mm';
          paint();
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-pl]').forEach((b) => {
        b.addEventListener('click', () => {
          printLang = b.dataset.pl as BillPrintLanguage;
          paint();
        });
      });
      body.querySelector('#gp-vat-toggle')?.addEventListener('change', (e) => {
        vatMode = (e.target as HTMLInputElement).checked;
        paint();
      });
      body.querySelector('#gp-pdf-btn')?.addEventListener('click', () => {
        exportInvoicePdf(inv, demoSettings);
        showToast('Sample PDF downloaded!', 'ok');
      });
      body.querySelector('#gp-print-btn')?.addEventListener('click', () => {
        const html = renderInvoiceHtml(inv, demoSettings, billFormat, printLang);
        const frame = document.createElement('iframe');
        frame.style.position = 'fixed';
        frame.style.right = '0';
        frame.style.bottom = '0';
        frame.style.width = '0';
        frame.style.height = '0';
        frame.style.border = '0';
        document.body.appendChild(frame);
        const doc = frame.contentDocument || frame.contentWindow?.document;
        if (doc) {
          const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
            .map((el) => el.outerHTML)
            .join('\n');
          doc.open();
          doc.write(`<!doctype html><html><head><title>Sample Bill</title>${styles}<style>body{margin:0;padding:12px;background:#fff;}</style></head><body>${html}</body></html>`);
          doc.close();
          setTimeout(() => {
            try {
              frame.contentWindow?.focus();
              frame.contentWindow?.print();
            } finally {
              setTimeout(() => frame.remove(), 1200);
            }
          }, 250);
        } else {
          frame.remove();
          showToast('Print preview not available in this browser view', 'err');
        }
      });
      body.querySelector('#gp-try-pos')?.addEventListener('click', () => {
        activeTab = 'pos';
        paint(true);
      });
      restoreScroll();
      return;
    }

    if (activeTab === 'pos') {
      body.innerHTML = `
        <div class="grid grid-2" style="gap:12px;align-items:start;">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <strong style="font-size:13.5px;color:#500724;">Sample Medicines (English + Auto नेपाली)</strong>
              <span class="badge badge-pink">Tap to Add</span>
            </div>
            <div class="grid" style="gap:8px;">
              ${DEMO_MEDICINES.map(
                (m) => `
                <div class="card-pink" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:9px 11px;">
                  <div style="min-width:160px;flex:1;">
                    <div style="font-weight:800;font-size:12.5px;color:#0f172a;">${escHtml(m.name)}</div>
                    <div style="font-size:11.5px;font-weight:700;color:#831843;">${escHtml(m.nameNe)}</div>
                    <div style="font-size:10.5px;color:#64748b;">B:${escHtml(m.batchNumber)} • Exp:${escHtml(m.expiryDate)} • Stock: ${m.stockPieces} ${escHtml(m.baseUnitName)}s</div>
                  </div>
                  <div style="display:flex;flex-wrap:wrap;gap:5px;">
                    ${m.hasBox ? `<button type="button" class="btn btn-outline btn-sm" data-dadd="${m.id}" data-dmode="box">+ Box (${m.boxPrice})</button>` : ''}
                    ${m.hasStrip ? `<button type="button" class="btn btn-soft btn-sm" data-dadd="${m.id}" data-dmode="strip">+ Strip (${m.stripPrice})</button>` : ''}
                    <button type="button" class="btn btn-primary btn-sm" data-dadd="${m.id}" data-dmode="piece">+ ${escHtml(m.baseUnitName)} (${m.piecePrice})</button>
                  </div>
                </div>`
              ).join('')}
            </div>
          </div>

          <div class="card grid" style="gap:10px;">
            <strong style="font-size:13.5px;color:#500724;">Demo Cart (कुछ भी DB में सेव नहीं होगा)</strong>
            <div class="grid grid-2" style="gap:8px;">
              <div class="field"><label>Customer Name</label><input id="gp-cname" class="input" value="${escHtml(customerName)}" /></div>
              <div class="field"><label>Phone</label><input id="gp-cphone" class="input" value="${escHtml(customerPhone)}" /></div>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto;">
              ${
                demoCart.length === 0
                  ? `<div style="text-align:center;color:#94a3b8;padding:24px;border:1.5px dashed #fbcfe8;border-radius:12px;">Cart खाली है — बाईं तरफ से दवा जोड़ें</div>`
                  : inv.items
                      .map(
                        (it) => `
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;background:#fffafd;border:1px solid #fce7f3;border-radius:10px;">
                        <div>
                          <div style="font-weight:800;font-size:12px;">${escHtml(it.medicineName)}</div>
                          <div style="font-size:11px;font-weight:700;color:#831843;">${escHtml(it.medicineNameNe || '')}</div>
                          <div style="font-size:10.5px;color:#64748b;">${escHtml(it.unitSummary)} • ${it.totalPieces} ${escHtml(it.baseUnitName)}s</div>
                        </div>
                        <div style="text-align:right;white-space:nowrap;">
                          <div class="tabular-nums" style="font-weight:900;font-size:12.5px;">Rs. ${it.lineTotal.toFixed(2)}</div>
                          <button type="button" class="btn btn-danger-soft btn-sm" style="padding:2px 6px;margin-top:3px;" data-drm="${it.lineId}">✕</button>
                        </div>
                      </div>`
                      )
                      .join('')
              }
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
              <div class="field" style="width:120px;"><label>Discount %</label><input id="gp-disc" type="number" min="0" max="50" step="0.5" class="input" value="${discPct}" /></div>
              <div style="text-align:right;" class="tabular-nums">
                <div style="font-size:11px;color:#64748b;">Sub: Rs. ${inv.subtotal.toFixed(2)} ${inv.vatAmount > 0 ? `• VAT: Rs. ${inv.vatAmount.toFixed(2)}` : ''}</div>
                <div style="font-size:19px;font-weight:900;color:#500724;">Rs. ${inv.grandTotal.toFixed(2)}</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" id="gp-clear-cart" class="btn btn-outline btn-sm">Clear</button>
              <button type="button" id="gp-view-bill" class="btn btn-primary" style="flex:1;" ${demoCart.length === 0 ? 'disabled' : ''}>👁 बिल देखें (Open Live Bill Preview)</button>
            </div>
          </div>
        </div>`;

      body.querySelector('#gp-cname')?.addEventListener('input', (e) => {
        customerName = (e.target as HTMLInputElement).value;
      });
      body.querySelector('#gp-cphone')?.addEventListener('input', (e) => {
        customerPhone = (e.target as HTMLInputElement).value;
      });
      body.querySelector('#gp-disc')?.addEventListener('input', (e) => {
        discPct = Math.min(50, Math.max(0, Number((e.target as HTMLInputElement).value) || 0));
      });
      body.querySelectorAll<HTMLButtonElement>('[data-dadd]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const med = DEMO_MEDICINES.find((x) => x.id === btn.dataset.dadd);
          const mode = btn.dataset.dmode as SaleUnitMode;
          if (!med) return;
          demoCart.push(
            buildDemoItem(
              med,
              mode,
              mode === 'box' ? 1 : 0,
              mode === 'strip' ? 1 : 0,
              mode === 'piece' ? 1 : 0
            )
          );
          showToast(`Added ${med.name} (${mode}) to Demo Cart`, 'ok');
          paint();
        });
      });
      body.querySelectorAll<HTMLButtonElement>('[data-drm]').forEach((btn) => {
        btn.addEventListener('click', () => {
          demoCart = demoCart.filter((x) => x.lineId !== btn.dataset.drm);
          paint();
        });
      });
      body.querySelector('#gp-clear-cart')?.addEventListener('click', () => {
        demoCart = [];
        paint();
      });
      body.querySelector('#gp-view-bill')?.addEventListener('click', () => {
        activeTab = 'bill';
        paint(true);
      });
      restoreScroll();
      return;
    }

    if (activeTab === 'barcode') {
      const shopEn = demoSettings.pharmacyName;
      const shopNe = demoSettings.pharmacyNameNe;
      const activeCipher = normalizePriceCodeCipher(demoSettings.priceCodeCipher || DEFAULT_PRICE_CODE_CIPHER);
      body.innerHTML = `
        <div class="card grid" style="gap:12px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <strong style="font-size:14px;color:#500724;">Zebra GC420t Barcode Label Preview (52×25 mm)</strong>
              <div style="font-size:11.5px;color:#64748b;">English + नेपाली नाम, Batch/Expiry, एक साइड में MRP और उसके लास्ट में Secret Price Code</div>
            </div>
            <span class="badge badge-green">100% Offline Code-128</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:14px;justify-content:center;padding:18px;background:#fdf2f8;border-radius:14px;">
            ${DEMO_MEDICINES.slice(0, 4)
              .map((m) => {
                const secretCode = encodePriceCode(m.purchasePricePiece, activeCipher);
                return `
              <div style="width:240px;min-height:115px;background:#fff;border:1.5px solid #cbd5e1;border-radius:6px;padding:6px 8px;display:flex;flex-direction:column;justify-content:space-between;box-shadow:0 2px 6px rgba(0,0,0,0.06);">
                <div style="font-size:9px;font-weight:800;color:#0f172a;text-align:center;line-height:1.15;border-bottom:1px solid #e2e8f0;padding-bottom:2px;">
                  ${escHtml(shopEn)} • ${escHtml(shopNe)}
                </div>
                <div style="font-size:10px;font-weight:800;color:#0f172a;text-align:center;line-height:1.2;margin-top:2px;">
                  ${escHtml(m.name)}
                </div>
                <div style="font-size:9.5px;font-weight:700;color:#831843;text-align:center;line-height:1.15;">
                  ${escHtml(m.nameNe)}
                </div>
                <div style="margin:2px 0;">${generateCode128Svg(m.barcode, { height: 30, quietZone: 4 })}</div>
                <div class="mono" style="font-size:8.5px;text-align:center;letter-spacing:0.6px;">${escHtml(m.barcode)}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:8.2px;font-weight:800;color:#0f172a;white-space:nowrap;">
                  <span style="font-family:monospace;color:#334155;">B:${escHtml(m.batchNumber)} E:${escHtml(m.expiryDate.slice(2, 7))}</span>
                  <span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                    <strong style="color:#000;">MRP Rs.${m.piecePrice.toFixed(2)}</strong>
                    ${secretCode ? `<span class="mono" style="font-size:7.6px;font-weight:900;color:#000;">${escHtml(secretCode)}</span>` : ''}
                  </span>
                </div>
              </div>`;
              })
              .join('')}
          </div>
        </div>`;
      restoreScroll();
      return;
    }

    // Features & Profit Overview tab
    body.innerHTML = `
      <div class="grid" style="gap:12px;">
        <div class="grid grid-4">
          <div class="card-pink">
            <div style="font-size:11px;font-weight:700;color:#831843;">Sample Today Sale</div>
            <div class="tabular-nums" style="font-size:20px;font-weight:900;color:#500724;">Rs. 14,850.00</div>
          </div>
          <div class="card" style="background:#f8fafc;">
            <div style="font-size:11px;font-weight:700;color:#475569;">Sample Purchase Cost</div>
            <div class="tabular-nums" style="font-size:20px;font-weight:900;color:#334155;">Rs. 10,420.00</div>
          </div>
          <div class="card" style="background:#ecfdf5;border:1px solid #a7f3d0;">
            <div style="font-size:11px;font-weight:700;color:#065f46;">Sample Net Profit</div>
            <div class="tabular-nums" style="font-size:20px;font-weight:900;color:#047857;">+Rs. 4,430.00</div>
          </div>
          <div class="card" style="background:#eff6ff;border:1px solid #bfdbfe;">
            <div style="font-size:11px;font-weight:700;color:#1e40af;">Profit Margin</div>
            <div class="tabular-nums" style="font-size:20px;font-weight:900;color:#1d4ed8;">29.8%</div>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:8px;">✓ मुख्य फीचर्स (Included)</h3>
            <ul style="margin:0;padding-left:18px;font-size:12.5px;line-height:1.8;color:#334155;">
              <li><strong>English + Auto नेपाली नाम</strong> (बिना इंटरनेट अपने आप लिखता है)</li>
              <li><strong>Box / Strip / Tablet</strong> अलग-अलग रेट और सटीक स्टॉक कटौती</li>
              <li><strong>Unlimited Bulk Purchase</strong> — एक बार में जितने चाहें सामान जोड़ें</li>
              <li><strong>Classic Nepal Bill Pad (A4) + 58mm / 80mm Thermal</strong></li>
              <li><strong>Zebra GC420t 52×25mm Barcode Print</strong> + कैमरा स्कैनर</li>
              <li><strong>Wi-Fi QR SQLite Sync</strong> — PC और Android बिना इंटरनेट सिंक</li>
              <li><strong>1-Month Free Trial</strong> — फिर 1 Month / 1 Year / Unlimited Key</li>
            </ul>
          </div>
          <div class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
            <div>
              <h3 class="section-title" style="margin-bottom:8px;">🔒 आपका डेटा 100% सुरक्षित</h3>
              <p style="font-size:12.5px;color:#475569;line-height:1.6;margin:0;">
                Guest Preview मोड में आप सिर्फ <strong>बिल, बारकोड और फीचर्स देख</strong> सकते हैं।
                असली बिलिंग, स्टॉक, ऑटो बैकअप और Wi-Fi सिंक इस्तेमाल करने के लिए वापस जाकर अपना अकाउंट बनाएं या लॉगिन करें।
              </p>
            </div>
            <button type="button" id="gp-go-start" class="btn btn-primary" style="width:100%;padding:12px;">
              ← वापस जाएं और खाता बनाएं / Login करें
            </button>
          </div>
        </div>
      </div>`;
    body.querySelector('#gp-go-start')?.addEventListener('click', onExit);
    restoreScroll();
  };

  paint(true);
}
