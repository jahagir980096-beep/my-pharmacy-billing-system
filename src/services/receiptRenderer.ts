// Bilingual (Nepali + English) Nepal Classic Pink Bill Pad (matching user's reference photo-1.png)
// + 58mm / 80mm Thermal Receipt Renderer + Real ESC/POS Bluetooth, USB & LAN TCP 9100 Printing + PDF Export!

import type { BillPrintLanguage, Invoice, ShopSettings } from '../types';
import { formatAdSlash, toNepaliDigits } from '../utils/bsCalendar';
import { formatNepalAddress } from '../utils/nepalAddress';
import { numberToEnglishWords, numberToNepaliWords } from '../utils/numberToWords';
import { romanizedToNepali } from '../utils/nepaliTransliterate';
import { downloadTextPdf } from './pdfAndQr';

export function escHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function lbl(lang: BillPrintLanguage, ne: string, en: string): string {
  if (lang === 'ne') return ne;
  if (lang === 'en') return en;
  return `${ne} / ${en}`;
}

function splitRsPs(amount: number): { rs: string; ps: string } {
  const fixed = Math.abs(amount).toFixed(2);
  const [rs, ps] = fixed.split('.');
  return { rs, ps };
}

function renderDigitBoxes(numStr: string, count = 9): string {
  const clean = (numStr || '').replace(/\s+/g, '');
  const chars = Array.from({ length: count }, (_, i) => clean[i] || '');
  return `<span class="pan-boxes">${chars.map((c) => `<span class="pan-box">${escHtml(c)}</span>`).join('')}</span>`;
}

// Render Classic Nepal Pink Bill Pad (exact match to user's attached reference image with BOTH Nepali & English!)
export function renderNepalBillPadHtml(
  invoice: Invoice,
  settings: ShopSettings,
  printLang: BillPrintLanguage = 'both'
): string {
  const shopNameEn = settings.pharmacyName || 'MY PHARMACY';
  const shopNameNe = (settings.pharmacyNameNe || '').trim() || romanizedToNepali(shopNameEn);
  const addrEn = formatNepalAddress(settings.address, 'en');
  const addrNe = formatNepalAddress(settings.address, 'ne');

  const docTitle =
    invoice.invoiceType === 'CREDIT_NOTE'
      ? lbl(printLang, 'क्रेडिट नोट', 'CREDIT NOTE')
      : settings.vatRegistered
      ? lbl(printLang, 'कर बीजक', 'TAX INVOICE')
      : lbl(printLang, 'बिक्री बिल', 'SALES INVOICE');

  const headerNote =
    printLang === 'both'
      ? [settings.receiptHeaderNe, settings.receiptHeaderEn].filter(Boolean).join(' | ')
      : printLang === 'ne'
      ? settings.receiptHeaderNe
      : settings.receiptHeaderEn;

  const footerNote =
    printLang === 'both'
      ? [settings.receiptFooterNe, settings.receiptFooterEn].filter(Boolean).join(' | ')
      : printLang === 'ne'
      ? settings.receiptFooterNe
      : settings.receiptFooterEn;

  const wordsEn = numberToEnglishWords(invoice.grandTotal);
  const wordsNe = numberToNepaliWords(invoice.grandTotal);
  const inWordsHtml =
    printLang === 'both'
      ? `<div class="bw-line">${escHtml(wordsNe)}</div><div class="bw-line">${escHtml(wordsEn)}</div>`
      : printLang === 'ne'
      ? `<div class="bw-line">${escHtml(wordsNe)}</div>`
      : `<div class="bw-line">${escHtml(wordsEn)}</div>`;

  const rowsHtml = invoice.items
    .map((item, idx) => {
      const { rs, ps } = splitRsPs(item.lineTotal);
      const sn = printLang === 'ne' ? toNepaliDigits(idx + 1) : String(idx + 1);
      return `
      <tr>
        <td class="c-center">${sn}</td>
        <td>
          <div class="item-title">${escHtml(
            printLang === 'both' && item.medicineNameNe && item.medicineNameNe !== item.medicineName
              ? `${item.medicineName} (${item.medicineNameNe})`
              : printLang === 'ne' && item.medicineNameNe
              ? item.medicineNameNe
              : item.medicineName
          )}</div>
          ${
            settings.printer.showBatchExpiry
              ? `<div class="item-meta">Batch: ${escHtml(item.batchNumber)} | Exp: ${escHtml(item.expiryDate)}</div>`
              : ''
          }
          ${item.discountAmount > 0 ? `<div class="item-meta">Disc: -Rs.${item.discountAmount.toFixed(2)}</div>` : ''}
        </td>
        <td class="c-center">${escHtml(item.unitSummary)}</td>
        <td class="c-right tabular-nums">${item.displayRate.toFixed(2)}</td>
        <td class="c-right tabular-nums">${rs}</td>
        <td class="c-center tabular-nums">${ps}</td>
      </tr>`;
    })
    .join('');

  // Keep clean minimum pad rows for classic Nepal bill pad feel (at least 6 rows)
  const fillerCount = Math.max(0, 6 - invoice.items.length);
  const fillerRows = Array.from({ length: fillerCount }, () =>
    `<tr class="filler-row"><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td></tr>`
  ).join('');

  const sub = splitRsPs(invoice.subtotal);
  const disc = splitRsPs(invoice.totalDiscount);
  const taxable = splitRsPs(invoice.taxableAmount);
  const vat = splitRsPs(invoice.vatAmount);
  const grand = splitRsPs(invoice.grandTotal);
  const paid = splitRsPs(invoice.paidAmount);
  const due = splitRsPs(invoice.dueAmount);

  return `
  <div id="thermal-print-area" class="billpad-sheet">
    <div class="billpad-header">
      ${settings.printer.showLogo && settings.logoDataUrl ? `<img src="${settings.logoDataUrl}" class="billpad-logo" alt="Logo" />` : ''}
      ${
        printLang === 'both'
          ? `
            ${shopNameNe ? `<div class="billpad-shop-ne">${escHtml(shopNameNe)}</div>` : ''}
            <div class="billpad-shop-en">${escHtml(shopNameEn)}</div>
          `
          : `<div class="billpad-shop-en">${escHtml(printLang === 'ne' && shopNameNe ? shopNameNe : shopNameEn)}</div>`
      }
      ${
        printLang === 'both'
          ? `<div class="billpad-sub">${escHtml(addrNe && addrNe !== addrEn ? `${addrNe} | ${addrEn}` : addrEn)}</div>`
          : `<div class="billpad-sub">${escHtml(printLang === 'ne' ? addrNe || addrEn : addrEn)}</div>`
      }
      <div class="billpad-sub">
        ${settings.email ? `${lbl(printLang, 'इमेल', 'Email')}: ${escHtml(settings.email)}` : ''}
        ${settings.email && settings.phone ? ' • ' : ''}
        ${settings.phone ? `${lbl(printLang, 'फोन', 'Mobile')}: ${escHtml(settings.phone)}` : ''}
      </div>
      ${
        settings.registrationNumber || settings.licenseNumber
          ? `<div class="billpad-sub-sm">
              ${settings.registrationNumber ? `${lbl(printLang, 'दर्ता नं.', 'Reg No.')}: ${escHtml(settings.registrationNumber)}` : ''}
              ${settings.registrationNumber && settings.licenseNumber ? ' | ' : ''}
              ${settings.licenseNumber ? `${lbl(printLang, 'औषधि इजाजत नं.', 'DDA Lic.')}: ${escHtml(settings.licenseNumber)}` : ''}
            </div>`
          : ''
      }
      ${headerNote ? `<div class="billpad-tagline">${escHtml(headerNote)}</div>` : ''}
      <div class="billpad-doc-badge">
        ${escHtml(docTitle)}
        ${invoice.printCount > 0 ? ` (${lbl(printLang, 'प्रतिलिपि', 'REPRINT')} #${invoice.printCount})` : ''}
        ${invoice.status === 'cancelled' ? ' — *** VOID / रद्द ***' : ''}
      </div>
    </div>

    <div class="billpad-meta-grid">
      <div class="billpad-meta-row">
        <div class="meta-pan">
          <strong>${lbl(printLang, 'प्यान नं.', 'PAN NO.')}:</strong>
          ${renderDigitBoxes(settings.panNumber || '', 9)}
          ${
            settings.vatRegistered && settings.vatNumber
              ? `<span style="margin-left:8px;"><strong>${lbl(printLang, 'भ्याट नं.', 'VAT NO.')}:</strong> ${renderDigitBoxes(settings.vatNumber, 9)}</span>`
              : ''
          }
        </div>
        <div>
          <strong>${lbl(printLang, 'बिल नं.', 'Invoice No.')}:</strong>
          <span class="meta-val">${escHtml(invoice.invoiceNumber)}</span>
          <span class="meta-fy">(${lbl(printLang, 'आ.व.', 'FY')}: ${escHtml(invoice.fiscalYear)})</span>
        </div>
      </div>

      <div class="billpad-meta-row">
        <div class="meta-dots">
          <strong>${lbl(printLang, 'श्री', 'M/S')}:</strong>
          <span>${escHtml(invoice.customerName)}</span>
        </div>
        <div>
          <strong>${lbl(printLang, 'मिति', 'Date')}:</strong>
          <span class="tabular-nums">${escHtml(toNepaliDigits(invoice.dateBs))} वि.सं. (${escHtml(formatAdSlash(invoice.dateAd))} AD)</span>
        </div>
      </div>

      <div class="billpad-meta-row">
        <div class="meta-dots">
          <strong>${lbl(printLang, 'फोन / ठेगाना', 'Phone / Address')}:</strong>
          <span>${escHtml(invoice.customerPhone || '—')}</span>
        </div>
        <div>
          ${
            invoice.doctorName
              ? `<strong>${lbl(printLang, 'डाक्टर', 'Dr.')}:</strong> ${escHtml(invoice.doctorName)}${
                  invoice.prescriptionNumber ? ` (Rx: ${escHtml(invoice.prescriptionNumber)})` : ''
                }`
              : `<strong>${lbl(printLang, 'समय', 'Time')}:</strong> ${escHtml(invoice.timeStr)}`
          }
        </div>
      </div>
    </div>

    <table class="billpad-table">
      <thead>
        <tr>
          <th rowspan="2" style="width:9%;">${lbl(printLang, 'क्र.सं.', 'S.NO.')}</th>
          <th rowspan="2" style="width:43%;">${lbl(printLang, 'विवरण', 'Particulars')}</th>
          <th rowspan="2" style="width:16%;">${lbl(printLang, 'परिमाण', 'Qty.')}</th>
          <th rowspan="2" style="width:12%;">${lbl(printLang, 'दर', 'Rate')}</th>
          <th colspan="2" style="width:20%;">${lbl(printLang, 'रकम', 'Amount')}</th>
        </tr>
        <tr>
          <th style="width:14%;">${lbl(printLang, 'रु.', 'Rs.')}</th>
          <th style="width:6%;">${lbl(printLang, 'पै.', 'Ps.')}</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        ${fillerRows}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="2" rowspan="${settings.vatRegistered ? 6 : 5}" class="words-cell">
            <div class="words-label"><strong>${lbl(printLang, 'अक्षरमा रुपैयाँ', 'In words rupees')}:</strong></div>
            ${inWordsHtml}
            <div class="meta-pay-note">
              ${lbl(printLang, 'भुक्तानी माध्यम', 'Payment')}: <strong>${escHtml(invoice.paymentMethod.toUpperCase())}</strong>
              • ${lbl(printLang, 'क्यासियर', 'Cashier')}: ${escHtml(invoice.createdByName)}
            </div>
          </td>
          <td colspan="2" class="sum-label">${lbl(printLang, 'जम्मा', 'Sub Total')}</td>
          <td class="c-right tabular-nums">${sub.rs}</td>
          <td class="c-center tabular-nums">${sub.ps}</td>
        </tr>
        <tr>
          <td colspan="2" class="sum-label">${lbl(printLang, 'छुट', 'Discount')}</td>
          <td class="c-right tabular-nums">${disc.rs}</td>
          <td class="c-center tabular-nums">${disc.ps}</td>
        </tr>
        ${
          settings.vatRegistered
            ? `
            <tr>
              <td colspan="2" class="sum-label">${lbl(printLang, 'कर योग्य / भ्याट', 'Taxable / VAT')} (${invoice.vatRate}%)</td>
              <td class="c-right tabular-nums">${vat.rs}</td>
              <td class="c-center tabular-nums">${vat.ps}</td>
            </tr>`
            : ''
        }
        <tr class="grand-row">
          <td colspan="2" class="sum-label"><strong>${lbl(printLang, 'कुल जम्मा', 'Grand Total')}</strong></td>
          <td class="c-right tabular-nums"><strong>${grand.rs}</strong></td>
          <td class="c-center tabular-nums"><strong>${grand.ps}</strong></td>
        </tr>
        <tr>
          <td colspan="2" class="sum-label">${lbl(printLang, 'भुक्तानी', 'Paid')}</td>
          <td class="c-right tabular-nums">${paid.rs}</td>
          <td class="c-center tabular-nums">${paid.ps}</td>
        </tr>
        <tr>
          <td colspan="2" class="sum-label">${lbl(printLang, 'बाँकी (उधारो)', 'Due Balance')}</td>
          <td class="c-right tabular-nums">${due.rs}</td>
          <td class="c-center tabular-nums">${due.ps}</td>
        </tr>
      </tfoot>
    </table>

    <div class="billpad-footer">
      <div class="billpad-footer-note">
        ${footerNote ? `<div>${escHtml(footerNote)}</div>` : ''}
        ${settings.vatRegistered ? `<div class="tax-line">${lbl(printLang, 'कर योग्य रकम', 'Taxable Amt')}: Rs.${taxable.rs}.${taxable.ps} | ${lbl(printLang, 'कर मुक्त', 'Non-Taxable')}: Rs.${invoice.nonTaxableAmount.toFixed(2)}</div>` : ''}
      </div>
      <div class="billpad-sign">
        <div class="sign-line"></div>
        <div><strong>${lbl(printLang, 'दस्तखत / तर्फबाट', 'For')}:</strong> ${escHtml(shopNameEn)}</div>
      </div>
    </div>
  </div>`;
}

// Render 58mm or 80mm Locked Thermal Receipt (ALSO supports Both Nepali + English, Nepali Only, or English Only!)
export function renderThermalReceiptHtml(
  invoice: Invoice,
  settings: ShopSettings,
  printLang: BillPrintLanguage = 'both'
): string {
  const is58 = settings.printer.paperWidth === '58mm';
  const shopNameEn = settings.pharmacyName || 'MY PHARMACY';
  const shopNameNe = (settings.pharmacyNameNe || '').trim() || romanizedToNepali(shopNameEn);
  const addrEn = formatNepalAddress(settings.address, 'en');
  const addrNe = formatNepalAddress(settings.address, 'ne');
  const docTitle =
    invoice.invoiceType === 'CREDIT_NOTE'
      ? lbl(printLang, 'क्रेडिट नोट', 'CREDIT NOTE')
      : settings.vatRegistered
      ? lbl(printLang, 'कर बीजक', 'TAX INVOICE')
      : lbl(printLang, 'बिक्री बिल', 'SALES INVOICE');

  const itemsHtml = invoice.items
    .map(
      (it) => `
    <tr>
      <td>
        <div class="th-med">${escHtml(
          printLang === 'both' && it.medicineNameNe && it.medicineNameNe !== it.medicineName
            ? `${it.medicineName} (${it.medicineNameNe})`
            : printLang === 'ne' && it.medicineNameNe
            ? it.medicineNameNe
            : it.medicineName
        )}</div>
        ${settings.printer.showBatchExpiry ? `<div class="th-sub">B:${escHtml(it.batchNumber)} E:${escHtml(it.expiryDate)}</div>` : ''}
        <div class="th-sub">@${it.displayRate.toFixed(2)}${it.discountAmount > 0 ? ` (-${it.discountAmount.toFixed(2)})` : ''}</div>
      </td>
      <td class="c-right">${escHtml(it.unitSummary)}</td>
      <td class="c-right tabular-nums"><strong>${it.lineTotal.toFixed(2)}</strong></td>
    </tr>`
    )
    .join('');

  const footerNote =
    printLang === 'both'
      ? [settings.receiptFooterNe, settings.receiptFooterEn].filter(Boolean).join(' / ')
      : printLang === 'ne'
      ? settings.receiptFooterNe
      : settings.receiptFooterEn;

  return `
  <div id="thermal-print-area" class="thermal-sheet ${is58 ? 'thermal-58mm' : 'thermal-80mm'} thermal-font-${settings.printer.fontSize}" style="padding:${Math.max(2, settings.printer.marginMm || 2)}mm">
    <div class="th-center th-dash-bottom">
      ${settings.printer.showLogo && settings.logoDataUrl ? `<img src="${settings.logoDataUrl}" class="th-logo" alt="Logo" />` : ''}
      ${printLang !== 'en' && shopNameNe ? `<div class="th-title">${escHtml(shopNameNe)}</div>` : ''}
      ${printLang !== 'ne' ? `<div class="th-title">${escHtml(shopNameEn)}</div>` : ''}
      <div class="th-sub">${escHtml(printLang === 'ne' ? addrNe || addrEn : addrEn)}</div>
      ${settings.phone ? `<div class="th-sub">${lbl(printLang, 'फोन', 'Tel')}: ${escHtml(settings.phone)}</div>` : ''}
      ${
        settings.panNumber
          ? `<div class="th-sub"><strong>${lbl(printLang, 'प्यान', 'PAN')}: ${escHtml(settings.panNumber)}</strong>${
              settings.vatRegistered && settings.vatNumber ? ` | VAT: ${escHtml(settings.vatNumber)}` : ''
            }</div>`
          : ''
      }
      <div class="th-doc">${escHtml(docTitle)}${invoice.printCount > 0 ? ` (#${invoice.printCount})` : ''}</div>
      ${invoice.status === 'cancelled' ? `<div class="th-void">*** VOID / रद्द ***</div>` : ''}
    </div>

    <div class="th-meta th-dash-bottom">
      <div class="th-row"><span>${lbl(printLang, 'बिल नं.', 'Inv')}: <strong>${escHtml(invoice.invoiceNumber)}</strong></span><span>FY:${escHtml(invoice.fiscalYear)}</span></div>
      <div class="th-row tabular-nums"><span>BS: ${escHtml(invoice.dateBs)}</span><span>AD: ${escHtml(formatAdSlash(invoice.dateAd))}</span></div>
      <div class="th-row"><span>${lbl(printLang, 'ग्राहक', 'Cust')}: ${escHtml(invoice.customerName)}</span><span>${escHtml(invoice.timeStr)}</span></div>
      ${invoice.customerPhone ? `<div>${lbl(printLang, 'फोन', 'Ph')}: ${escHtml(invoice.customerPhone)}</div>` : ''}
      ${invoice.doctorName ? `<div>${lbl(printLang, 'डाक्टर', 'Dr')}: ${escHtml(invoice.doctorName)} ${invoice.prescriptionNumber ? `(Rx:${escHtml(invoice.prescriptionNumber)})` : ''}</div>` : ''}
      <div>${lbl(printLang, 'क्यासियर', 'Cashier')}: ${escHtml(invoice.createdByName)}</div>
    </div>

    <table class="th-table">
      <thead>
        <tr>
          <th>${lbl(printLang, 'विवरण', 'Item')}</th>
          <th class="c-right">${lbl(printLang, 'परिमाण', 'Qty')}</th>
          <th class="c-right">${lbl(printLang, 'रकम', 'Amt')}</th>
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>

    <div class="th-totals th-dash-top tabular-nums">
      <div class="th-row"><span>${lbl(printLang, 'जम्मा', 'Subtotal')}:</span><span>Rs.${invoice.subtotal.toFixed(2)}</span></div>
      ${invoice.totalDiscount > 0 ? `<div class="th-row"><span>${lbl(printLang, 'छुट', 'Discount')}:</span><span>-Rs.${invoice.totalDiscount.toFixed(2)}</span></div>` : ''}
      ${
        settings.vatRegistered
          ? `<div class="th-row"><span>${lbl(printLang, 'कर योग्य', 'Taxable')}:</span><span>Rs.${invoice.taxableAmount.toFixed(2)}</span></div>
             <div class="th-row"><span>${lbl(printLang, 'भ्याट', 'VAT')} (${invoice.vatRate}%):</span><span>Rs.${invoice.vatAmount.toFixed(2)}</span></div>`
          : ''
      }
      <div class="th-row th-grand"><span>${lbl(printLang, 'कुल जम्मा', 'TOTAL')}:</span><span>Rs.${invoice.grandTotal.toFixed(2)}</span></div>
      <div class="th-row"><span>${lbl(printLang, 'भुक्तानी', 'Paid')} (${escHtml(invoice.paymentMethod.toUpperCase())}):</span><span>Rs.${invoice.paidAmount.toFixed(2)}</span></div>
      ${invoice.changeAmount > 0 ? `<div class="th-row"><span>${lbl(printLang, 'फिर्ता', 'Change')}:</span><span>Rs.${invoice.changeAmount.toFixed(2)}</span></div>` : ''}
      ${invoice.dueAmount > 0 ? `<div class="th-row"><strong>${lbl(printLang, 'बाँकी', 'Due')}:</strong><strong>Rs.${invoice.dueAmount.toFixed(2)}</strong></div>` : ''}
    </div>

    <div class="th-words th-dash-top">
      ${printLang !== 'en' ? `<div>${escHtml(numberToNepaliWords(invoice.grandTotal))}</div>` : ''}
      ${printLang !== 'ne' ? `<div>${escHtml(numberToEnglishWords(invoice.grandTotal))}</div>` : ''}
    </div>

    <div class="th-center th-dash-top th-sub">
      ${footerNote ? `<div>${escHtml(footerNote)}</div>` : ''}
    </div>
  </div>`;
}

export function renderInvoiceHtml(
  invoice: Invoice,
  settings: ShopSettings,
  formatOverride?: 'billpad' | 'thermal',
  langOverride?: BillPrintLanguage
): string {
  const fmt = formatOverride || settings.printer.receiptFormat || 'billpad';
  const pl = langOverride || settings.printer.printLanguage || 'both';
  return fmt === 'thermal'
    ? renderThermalReceiptHtml(invoice, settings, pl)
    : renderNepalBillPadHtml(invoice, settings, pl);
}

// --- Real ESC/POS Binary Command Builder for 58mm / 80mm Bluetooth, USB, and LAN Thermal Printers ---
const ESC = 0x1b;
const GS = 0x1d;

function padCol(left: string, right: string, width: number): string {
  const maxL = Math.max(1, width - right.length - 1);
  const l = left.length > maxL ? left.slice(0, maxL) : left;
  return `${l}${' '.repeat(Math.max(1, width - l.length - right.length))}${right}`;
}

export function buildEscPosBytes(invoice: Invoice, settings: ShopSettings): Uint8Array {
  const cols = settings.printer.paperWidth === '58mm' ? 32 : 48;
  const hr = '-'.repeat(cols);
  const dbl = '='.repeat(cols);
  const chunks: number[] = [];
  const enc = new TextEncoder();
  const push = (...b: number[]) => chunks.push(...b);
  const line = (s: string) => {
    for (const byte of enc.encode(`${s}\n`)) chunks.push(byte);
  };

  push(ESC, 0x40, ESC, 0x61, 0x01, ESC, 0x45, 0x01, GS, 0x21, 0x11);
  line((settings.pharmacyName || 'MY PHARMACY').toUpperCase());
  push(GS, 0x21, 0x00, ESC, 0x45, 0x00);
  const addr = formatNepalAddress(settings.address, 'en');
  if (addr) line(addr);
  if (settings.phone) line(`Tel: ${settings.phone}`);
  if (settings.panNumber) line(`PAN: ${settings.panNumber}${settings.vatRegistered && settings.vatNumber ? ` | VAT: ${settings.vatNumber}` : ''}`);
  line(dbl);
  push(ESC, 0x45, 0x01);
  line(invoice.invoiceType === 'CREDIT_NOTE' ? 'CREDIT NOTE' : settings.vatRegistered ? 'TAX INVOICE' : 'SALES INVOICE');
  push(ESC, 0x45, 0x00);
  line(hr);

  push(ESC, 0x61, 0x00);
  line(padCol(`Inv: ${invoice.invoiceNumber}`, `FY:${invoice.fiscalYear}`, cols));
  line(padCol(`BS: ${invoice.dateBs}`, `AD:${formatAdSlash(invoice.dateAd)}`, cols));
  line(padCol(`Cust: ${invoice.customerName}`, invoice.timeStr, cols));
  if (invoice.customerPhone) line(`Ph: ${invoice.customerPhone}`);
  line(`Cashier: ${invoice.createdByName}`);
  line(hr);
  line(padCol('Particulars / Qty', 'Amt', cols));
  line(hr);

  for (const it of invoice.items) {
    line(it.medicineName.slice(0, cols));
    if (settings.printer.showBatchExpiry) line(` B:${it.batchNumber} E:${it.expiryDate}`);
    line(padCol(` ${it.unitSummary} @${it.displayRate.toFixed(2)}`, it.lineTotal.toFixed(2), cols));
  }
  line(hr);
  line(padCol('Sub Total:', invoice.subtotal.toFixed(2), cols));
  if (invoice.totalDiscount > 0) line(padCol('Discount:', `-${invoice.totalDiscount.toFixed(2)}`, cols));
  if (settings.vatRegistered) {
    line(padCol('Taxable:', invoice.taxableAmount.toFixed(2), cols));
    line(padCol(`VAT (${invoice.vatRate}%):`, invoice.vatAmount.toFixed(2), cols));
  }
  line(dbl);
  push(ESC, 0x45, 0x01);
  line(padCol('GRAND TOTAL:', `Rs.${invoice.grandTotal.toFixed(2)}`, cols));
  push(ESC, 0x45, 0x00);
  line(padCol(`Paid (${invoice.paymentMethod.toUpperCase()}):`, invoice.paidAmount.toFixed(2), cols));
  if (invoice.dueAmount > 0) line(padCol('Due:', invoice.dueAmount.toFixed(2), cols));
  line(hr);
  line(numberToEnglishWords(invoice.grandTotal));
  push(ESC, 0x61, 0x01);
  if (settings.receiptFooterEn) line(settings.receiptFooterEn);
  line('');
  line('');
  line('');
  push(GS, 0x56, 0x41, 0x10);
  return new Uint8Array(chunks);
}

const BLE_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
];

let cachedBtChar: { writeValue: (data: BufferSource) => Promise<void> } | null = null;

export async function connectBluetoothPrinter(): Promise<string> {
  const nav = navigator as Navigator & { bluetooth?: { requestDevice: (o: unknown) => Promise<any> } };
  if (!nav.bluetooth) throw new Error('Web Bluetooth requires Chrome on Android/Desktop or Capacitor APK.');
  const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_PRINTER_SERVICES });
  if (!device.gatt) throw new Error('No GATT server on Bluetooth printer');
  const server = await device.gatt.connect();
  for (const uuid of BLE_PRINTER_SERVICES) {
    try {
      const svc = await server.getPrimaryService(uuid);
      const chars = await svc.getCharacteristics();
      const writable = chars.find((c: any) => c.properties?.write || c.properties?.writeWithoutResponse);
      if (writable) {
        cachedBtChar = writable;
        return device.name || 'Bluetooth Thermal Printer';
      }
    } catch {
      // try next service
    }
  }
  throw new Error('No writable ESC/POS characteristic found on this Bluetooth device.');
}

export async function printInvoiceAction(invoice: Invoice, settings: ShopSettings): Promise<string> {
  const mode = settings.printer.connectionType;
  if (mode === 'bluetooth') {
    if (!cachedBtChar) await connectBluetoothPrinter();
    const bytes = buildEscPosBytes(invoice, settings);
    for (let i = 0; i < bytes.length; i += 100) {
      await cachedBtChar!.writeValue(bytes.slice(i, i + 100));
    }
    return 'Printed via Bluetooth ESC/POS Printer';
  }
  if (mode === 'usb') {
    const nav = navigator as Navigator & { usb?: { requestDevice: (o: unknown) => Promise<any> } };
    if (!nav.usb) throw new Error('WebUSB not supported in this browser.');
    const dev = await nav.usb.requestDevice({ filters: [] });
    await dev.open();
    await dev.selectConfiguration(1);
    const iface = dev.configuration.interfaces[0];
    await dev.claimInterface(iface.interfaceNumber);
    const outEp = iface.alternate.endpoints.find((e: any) => e.direction === 'out');
    await dev.transferOut(outEp.endpointNumber, buildEscPosBytes(invoice, settings));
    return 'Printed via USB ESC/POS Printer';
  }
  if (mode === 'lan') {
    const bytes = buildEscPosBytes(invoice, settings);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const resp = await fetch('/api/printer/lan-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: settings.printer.lanIp, port: settings.printer.lanPort, dataBase64: btoa(bin) }),
    });
    const json = await resp.json();
    if (!resp.ok || !json.ok) throw new Error(json.error || 'LAN printer failed');
    return `Sent to LAN Printer ${settings.printer.lanIp}:${settings.printer.lanPort}`;
  }
  window.print();
  return 'Opened System Print Dialog';
}

export function exportInvoicePdf(invoice: Invoice, settings: ShopSettings): void {
  const addr = formatNepalAddress(settings.address, 'en');
  const lines: string[] = [
    `${settings.pharmacyName || 'MY PHARMACY'}`,
    addr ? `Address: ${addr}` : '',
    `Phone: ${settings.phone || '-'} | PAN: ${settings.panNumber || '-'}${settings.vatRegistered ? ` | VAT: ${settings.vatNumber}` : ''}`,
    `Reg: ${settings.registrationNumber || '-'} | License: ${settings.licenseNumber || '-'}`,
    '------------------------------------------------------------------------',
    `Invoice No: ${invoice.invoiceNumber}     FY: ${invoice.fiscalYear}     Type: ${invoice.invoiceType}`,
    `BS Date: ${invoice.dateBs}     AD Date: ${formatAdSlash(invoice.dateAd)}     Time: ${invoice.timeStr}`,
    `M/S: ${invoice.customerName}     Phone: ${invoice.customerPhone || '-'}`,
    invoice.doctorName ? `Doctor: ${invoice.doctorName} | Rx: ${invoice.prescriptionNumber || '-'}` : '',
    `Cashier: ${invoice.createdByName}`,
    '------------------------------------------------------------------------',
    'SN  Particulars / Batch / Exp                  Qty               Amount',
    '------------------------------------------------------------------------',
    ...invoice.items.map(
      (it, i) =>
        `${String(i + 1).padEnd(4)}${`${it.medicineName} (B:${it.batchNumber} E:${it.expiryDate})`.slice(0, 42).padEnd(43)}${it.unitSummary.slice(0, 15).padEnd(16)}${it.lineTotal.toFixed(2).padStart(9)}`
    ),
    '------------------------------------------------------------------------',
    `Sub Total:                                             Rs. ${invoice.subtotal.toFixed(2).padStart(12)}`,
    `Discount:                                             -Rs. ${invoice.totalDiscount.toFixed(2).padStart(12)}`,
    ...(settings.vatRegistered
      ? [
          `Taxable Amount:                                        Rs. ${invoice.taxableAmount.toFixed(2).padStart(12)}`,
          `VAT (${invoice.vatRate}%):                                            Rs. ${invoice.vatAmount.toFixed(2).padStart(12)}`,
        ]
      : []),
    `GRAND TOTAL:                                           Rs. ${invoice.grandTotal.toFixed(2).padStart(12)}`,
    `Paid (${invoice.paymentMethod.toUpperCase()}):                                          Rs. ${invoice.paidAmount.toFixed(2).padStart(12)}`,
    `Due Balance:                                           Rs. ${invoice.dueAmount.toFixed(2).padStart(12)}`,
    '------------------------------------------------------------------------',
    `In Words: ${numberToEnglishWords(invoice.grandTotal)}`,
    '',
    settings.receiptFooterEn || 'Thank you for visiting!',
  ].filter((x) => x !== undefined);

  downloadTextPdf(`${invoice.invoiceNumber}.pdf`, `${settings.pharmacyName || 'MY PHARMACY'} - ${invoice.invoiceNumber}`, lines);
}
