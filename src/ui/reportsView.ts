import { db, recordCustomerPaymentTransaction, recordSupplierPaymentTransaction } from '../db/database';
import { t } from '../i18n/translations';
import { downloadTextPdf } from '../services/pdfAndQr';
import { escHtml } from '../services/receiptRenderer';
import { buildXlsxBytes, triggerFileDownload } from '../services/zipAndExcel';
import type { Customer, Supplier } from '../types';
import { daysUntilDate, formatAdDate, getTodayDualDate } from '../utils/bsCalendar';
import { decomposeStockPieces, roundMoney } from '../utils/unitConversion';
import { openModal, showToast, type AppContext } from './helpers';

type ReportId =
  | 'daily_sales'
  | 'monthly_sales'
  | 'yearly_sales'
  | 'purchase'
  | 'profit'
  | 'stock'
  | 'medicine_sales'
  | 'batch_stock'
  | 'expiry'
  | 'vat'
  | 'pan_sales'
  | 'customer_due'
  | 'supplier_due'
  | 'cash_closing';

const REPORT_LIST: Array<{ id: ReportId; en: string; ne: string }> = [
  { id: 'daily_sales', en: 'Daily Sales Report', ne: 'दैनिक बिक्री रिपोर्ट' },
  { id: 'monthly_sales', en: 'Monthly Sales Report', ne: 'मासिक बिक्री रिपोर्ट' },
  { id: 'yearly_sales', en: 'Yearly Sales Report', ne: 'वार्षिक बिक्री रिपोर्ट' },
  { id: 'purchase', en: 'Purchase Report', ne: 'खरिद रिपोर्ट' },
  { id: 'profit', en: 'Profit Report', ne: 'नाफा रिपोर्ट' },
  { id: 'stock', en: 'Stock Valuation Report', ne: 'स्टक रिपोर्ट' },
  { id: 'medicine_sales', en: 'Item Sales & Profit', ne: 'आइटम बिक्री र नाफा' },
  { id: 'batch_stock', en: 'Batch-wise Stock', ne: 'ब्याच अनुसार स्टक' },
  { id: 'expiry', en: 'Expiry Report', ne: 'म्याद रिपोर्ट (Expiry)' },
  { id: 'vat', en: 'VAT Report', ne: 'भ्याट (VAT) रिपोर्ट' },
  { id: 'pan_sales', en: 'PAN Sales Register', ne: 'प्यान बिक्री रजिस्टर' },
  { id: 'customer_due', en: 'Customer Due Report', ne: 'ग्राहक उधारो रिपोर्ट' },
  { id: 'supplier_due', en: 'Supplier Due Report', ne: 'सप्लायर बाँकी रिपोर्ट' },
  { id: 'cash_closing', en: 'Cash Closing Report', ne: 'दैनिक नगद क्लोजिङ' },
];

export async function renderReportsView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const cur = t(lang, 'currency');
  const today = getTodayDualDate();
  let selectedReport: ReportId = 'daily_sales';
  let filterDate = today.ad;

  const paint = async () => {
    const [invoices, purchases, medicines, batches, customers, suppliers, custPays, supPays] = await Promise.all([
      db.getAll('invoices'),
      db.getAll('purchases'),
      db.getAll('medicines'),
      db.getAll('batches'),
      db.getAll('customers'),
      db.getAll('suppliers'),
      db.getAll('customerPayments'),
      db.getAll('supplierPayments'),
    ]);

    const medMap = new Map(medicines.map((m) => [m.id, m]));
    const activeSales = invoices.filter((i) => i.invoiceType === 'SALE' && i.status !== 'cancelled');
    const creditNotes = invoices.filter((i) => i.invoiceType === 'CREDIT_NOTE');

    let headers: string[] = [];
    let rows: (string | number)[][] = [];
    let summaryText = '';
    let actionColType: 'customer' | 'supplier' | null = null;
    let actionIds: string[] = [];

    const reportMeta = REPORT_LIST.find((r) => r.id === selectedReport)!;
    const title = lang === 'ne' ? `${reportMeta.ne} (${reportMeta.en})` : reportMeta.en;

    if (selectedReport === 'daily_sales') {
      headers = ['Invoice No', 'BS Date', 'Customer', 'Method', 'Subtotal', 'Discount', 'VAT', 'Grand Total', 'Paid', 'Due'];
      const daySales = activeSales.filter((i) => i.dateAd === filterDate);
      rows = daySales.map((i) => [
        i.invoiceNumber, i.dateBs, i.customerName, i.paymentMethod.toUpperCase(),
        i.subtotal, i.totalDiscount, i.vatAmount, i.grandTotal, i.paidAmount, i.dueAmount,
      ]);
      const sum = roundMoney(daySales.reduce((s, i) => s + i.grandTotal, 0));
      summaryText = `Date: ${filterDate} AD | Bills: ${daySales.length} | Total Sales: ${cur} ${sum.toFixed(2)}`;
    } else if (selectedReport === 'monthly_sales') {
      const ym = filterDate.slice(0, 7);
      const map = new Map<string, { bs: string; bills: number; total: number; vat: number; due: number }>();
      for (const i of activeSales.filter((x) => x.dateAd.startsWith(ym))) {
        const curDay = map.get(i.dateAd) || { bs: i.dateBs, bills: 0, total: 0, vat: 0, due: 0 };
        curDay.bills++;
        curDay.total = roundMoney(curDay.total + i.grandTotal);
        curDay.vat = roundMoney(curDay.vat + i.vatAmount);
        curDay.due = roundMoney(curDay.due + i.dueAmount);
        map.set(i.dateAd, curDay);
      }
      headers = ['AD Date', 'BS Date', 'Bills', 'VAT', 'Total Sales', 'Due'];
      rows = Array.from(map.entries()).map(([ad, d]) => [ad, d.bs, d.bills, d.vat, d.total, d.due]);
      const tot = roundMoney(rows.reduce((s, r) => s + Number(r[4]), 0));
      summaryText = `Month: ${ym} | Monthly Sales: ${cur} ${tot.toFixed(2)}`;
    } else if (selectedReport === 'yearly_sales') {
      const yr = filterDate.slice(0, 4);
      const map = new Map<string, { bills: number; total: number; vat: number }>();
      for (const i of activeSales.filter((x) => x.dateAd.startsWith(yr))) {
        const mKey = i.dateAd.slice(0, 7);
        const curM = map.get(mKey) || { bills: 0, total: 0, vat: 0 };
        curM.bills++;
        curM.total = roundMoney(curM.total + i.grandTotal);
        curM.vat = roundMoney(curM.vat + i.vatAmount);
        map.set(mKey, curM);
      }
      headers = ['Month', 'Bills', 'VAT Collected', 'Total Sales'];
      rows = Array.from(map.entries()).map(([m, d]) => [m, d.bills, d.vat, d.total]);
      const tot = roundMoney(rows.reduce((s, r) => s + Number(r[3]), 0));
      summaryText = `Year: ${yr} | Yearly Sales: ${cur} ${tot.toFixed(2)}`;
    } else if (selectedReport === 'purchase') {
      headers = ['Purchase Inv', 'BS Date', 'Supplier', 'Subtotal', 'Discount', 'Tax', 'Grand Total', 'Paid', 'Due'];
      rows = purchases.map((p) => [
        p.purchaseInvoiceNumber, p.dateBs, p.supplierName, p.subtotal, p.discountAmount, p.taxAmount, p.grandTotal, p.paidAmount, p.dueAmount,
      ]);
      const tot = roundMoney(purchases.reduce((s, p) => s + p.grandTotal, 0));
      summaryText = `Total Purchases: ${purchases.length} | Value: ${cur} ${tot.toFixed(2)}`;
    } else if (selectedReport === 'profit') {
      headers = ['Invoice No', 'BS Date', 'Customer', 'Net Revenue (Ex-VAT)', 'Purchase Cost (COGS)', 'Gross Profit'];
      rows = activeSales.map((i) => {
        const rev = roundMoney(i.grandTotal - i.vatAmount);
        const cogs = roundMoney(i.items.reduce((s, it) => s + it.purchaseCostTotal, 0));
        return [i.invoiceNumber, i.dateBs, i.customerName, rev, cogs, roundMoney(rev - cogs)];
      });
      const netProfit = roundMoney(rows.reduce((s, r) => s + Number(r[5]), 0));
      summaryText = `Total Estimated Profit (Ex-VAT): ${cur} ${netProfit.toFixed(2)}`;
    } else if (selectedReport === 'stock') {
      headers = ['Medicine', 'Generic', 'Category', 'Available Stock', 'Total Pcs', 'Purchase Valuation', 'Selling Valuation'];
      rows = medicines
        .filter((m) => m.active)
        .map((m) => {
          const mb = batches.filter((b) => b.medicineId === m.id && b.totalPieces > 0);
          const pcs = mb.reduce((s, b) => s + b.totalPieces, 0);
          const buyVal = roundMoney(mb.reduce((s, b) => s + b.totalPieces * b.purchasePricePiece, 0));
          const sellVal = roundMoney(pcs * m.piecePrice);
          return [m.name, m.genericName, m.category, decomposeStockPieces(pcs, m).formatted, pcs, buyVal, sellVal];
        });
      const totalCost = roundMoney(rows.reduce((s, r) => s + Number(r[5]), 0));
      summaryText = `Active Medicines: ${rows.length} | Stock Cost Valuation: ${cur} ${totalCost.toFixed(2)}`;
    } else if (selectedReport === 'medicine_sales') {
      const agg = new Map<string, { name: string; pcs: number; cost: number; revenue: number; profit: number }>();
      for (const inv of activeSales) {
        for (const it of inv.items) {
          const curM = agg.get(it.medicineId) || { name: it.medicineName, pcs: 0, cost: 0, revenue: 0, profit: 0 };
          const rev = it.lineTotal - it.vatAmount;
          curM.pcs += it.totalPieces;
          curM.cost = roundMoney(curM.cost + it.purchaseCostTotal);
          curM.revenue = roundMoney(curM.revenue + rev);
          curM.profit = roundMoney(curM.profit + (rev - it.purchaseCostTotal));
          agg.set(it.medicineId, curM);
        }
      }
      for (const cn of creditNotes) {
        for (const it of cn.items) {
          const curM = agg.get(it.medicineId) || { name: it.medicineName, pcs: 0, cost: 0, revenue: 0, profit: 0 };
          const rev = it.lineTotal - it.vatAmount;
          curM.pcs -= it.totalPieces;
          curM.cost = roundMoney(curM.cost - it.purchaseCostTotal);
          curM.revenue = roundMoney(curM.revenue - rev);
          curM.profit = roundMoney(curM.profit - (rev - it.purchaseCostTotal));
          agg.set(it.medicineId, curM);
        }
      }
      headers = ['Item / Medicine', 'Qty Sold (Pcs)', 'Buy Cost', 'Net Sales (Ex-VAT)', 'Item Profit', 'Margin %'];
      rows = Array.from(agg.values())
        .sort((a, b) => b.profit - a.profit)
        .map((x) => {
          const pct = x.revenue > 0 ? roundMoney((x.profit / x.revenue) * 100) : 0;
          return [x.name, x.pcs, x.cost, x.revenue, x.profit, `${pct.toFixed(1)}%`];
        });
      const totalItemProfit = roundMoney(Array.from(agg.values()).reduce((s, x) => s + x.profit, 0));
      summaryText = `Unique Items Sold: ${rows.length} | Total Item Profit (Ex-VAT): ${cur} ${totalItemProfit.toFixed(2)}`;
    } else if (selectedReport === 'batch_stock') {
      headers = ['Medicine', 'Batch No', 'Mfg Date', 'Expiry Date', 'Stock (Pcs)', 'Buy/Pc', 'Cost Value', 'Rack'];
      rows = batches
        .filter((b) => b.totalPieces > 0)
        .map((b) => [
          medMap.get(b.medicineId)?.name || 'Unknown',
          b.batchNumber, b.mfgDate, b.expiryDate, b.totalPieces, b.purchasePricePiece,
          roundMoney(b.totalPieces * b.purchasePricePiece), b.rackNumber,
        ]);
      summaryText = `Active Stock Batches: ${rows.length}`;
    } else if (selectedReport === 'expiry') {
      headers = ['Medicine', 'Batch No', 'Expiry Date', 'Status / Days', 'Stock (Pcs)', 'Cost Loss Risk', 'Supplier'];
      rows = batches
        .filter((b) => b.totalPieces > 0 && daysUntilDate(b.expiryDate, today.ad) <= (settings.nearExpiryAlertDays || 90))
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))
        .map((b) => {
          const d = daysUntilDate(b.expiryDate, today.ad);
          return [
            medMap.get(b.medicineId)?.name || 'Unknown',
            b.batchNumber, b.expiryDate,
            d <= 0 ? `EXPIRED (${Math.abs(d)}d ago)` : `Expires in ${d}d`,
            b.totalPieces, roundMoney(b.totalPieces * b.purchasePricePiece), b.supplierName || '-',
          ];
        });
      const riskVal = roundMoney(rows.reduce((s, r) => s + Number(r[5]), 0));
      summaryText = `Expiring / Expired Batches: ${rows.length} | Value at Risk: ${cur} ${riskVal.toFixed(2)}`;
    } else if (selectedReport === 'vat') {
      const salesVat = roundMoney(activeSales.reduce((s, i) => s + i.vatAmount, 0));
      const cnVat = roundMoney(creditNotes.reduce((s, i) => s + i.vatAmount, 0));
      const purVat = roundMoney(purchases.reduce((s, p) => s + p.taxAmount, 0));
      headers = ['Invoice / Ref', 'Type', 'BS Date', 'Party', 'Taxable Amt', 'Non-Taxable', 'VAT Rate %', 'VAT Amount'];
      rows = [
        ...activeSales.map((i) => [i.invoiceNumber, 'SALE', i.dateBs, i.customerName, i.taxableAmount, i.nonTaxableAmount, i.vatRate, i.vatAmount]),
        ...creditNotes.map((c) => [c.invoiceNumber, 'CREDIT NOTE', c.dateBs, c.customerName, -c.taxableAmount, -c.nonTaxableAmount, c.vatRate, -c.vatAmount]),
      ];
      summaryText = `Sales VAT: ${cur} ${roundMoney(salesVat - cnVat).toFixed(2)} | Purchase Tax: ${cur} ${purVat.toFixed(2)} | Net VAT Payable: ${cur} ${roundMoney(salesVat - cnVat - purVat).toFixed(2)}`;
    } else if (selectedReport === 'pan_sales') {
      headers = ['BS Date', 'AD Date', 'Invoice No', 'Buyer Name', 'Subtotal', 'Discount', 'Taxable', 'VAT', 'Total Sales', 'Status'];
      rows = invoices.map((i) => [
        i.dateBs, i.dateAd, i.invoiceNumber, i.customerName, i.subtotal, i.totalDiscount, i.taxableAmount, i.vatAmount,
        i.invoiceType === 'CREDIT_NOTE' ? -i.grandTotal : i.grandTotal,
        i.status.toUpperCase(),
      ]);
      summaryText = `PAN: ${settings.panNumber || 'Not Set'} | Total Register Entries: ${rows.length}`;
    } else if (selectedReport === 'customer_due') {
      actionColType = 'customer';
      const dueCusts = customers.filter((c) => c.dueAmount > 0).sort((a, b) => b.dueAmount - a.dueAmount);
      actionIds = dueCusts.map((c) => c.id);
      headers = ['Customer Name', 'Phone', 'Total Purchased', 'Total Paid', 'Due Balance'];
      rows = dueCusts.map((c) => [c.name, c.phone || '-', c.totalPurchased, c.totalPaid, c.dueAmount]);
      const sumDue = roundMoney(dueCusts.reduce((s, c) => s + c.dueAmount, 0));
      summaryText = `Customers with Due: ${dueCusts.length} | Total Customer Udhar: ${cur} ${sumDue.toFixed(2)}`;
    } else if (selectedReport === 'supplier_due') {
      actionColType = 'supplier';
      const dueSups = suppliers.filter((s) => s.dueAmount > 0).sort((a, b) => b.dueAmount - a.dueAmount);
      actionIds = dueSups.map((s) => s.id);
      headers = ['Supplier Name', 'Phone', 'PAN/VAT', 'Total Purchased', 'Total Paid', 'Due Payable'];
      rows = dueSups.map((s) => [s.name, s.phone, s.panVatNumber || '-', s.totalPurchased, s.totalPaid, s.dueAmount]);
      const sumDue = roundMoney(dueSups.reduce((s, x) => s + x.dueAmount, 0));
      summaryText = `Suppliers with Due: ${dueSups.length} | Total Payable: ${cur} ${sumDue.toFixed(2)}`;
    } else if (selectedReport === 'cash_closing') {
      const daySales = activeSales.filter((i) => i.dateAd === filterDate);
      const dayCN = creditNotes.filter((i) => i.dateAd === filterDate);
      const dayCPay = custPays.filter((p) => p.dateAd === filterDate);
      const daySPay = supPays.filter((p) => p.dateAd === filterDate);

      const cashSales = roundMoney(daySales.reduce((s, i) => s + (i.paymentBreakdown?.cash || (i.paymentMethod === 'cash' ? Math.min(i.paidAmount, i.grandTotal) : 0)), 0));
      const qrSales = roundMoney(daySales.reduce((s, i) => s + (i.paymentBreakdown?.qr || (i.paymentMethod === 'qr' ? Math.min(i.paidAmount, i.grandTotal) : 0)), 0));
      const cardSales = roundMoney(daySales.reduce((s, i) => s + (i.paymentBreakdown?.card || (i.paymentMethod === 'card' ? Math.min(i.paidAmount, i.grandTotal) : 0)), 0));
      const creditGiven = roundMoney(daySales.reduce((s, i) => s + i.dueAmount, 0));
      const dueCollectedCash = roundMoney(dayCPay.filter((p) => p.paymentMethod === 'cash').reduce((s, p) => s + p.amount, 0));
      const cashReturns = roundMoney(dayCN.reduce((s, c) => s + c.grandTotal, 0));
      const cashSupPaid = roundMoney(daySPay.filter((p) => p.paymentMethod === 'cash').reduce((s, p) => s + p.amount, 0));
      const netCashDrawer = roundMoney(cashSales + dueCollectedCash - cashReturns - cashSupPaid);

      headers = ['Cash Closing Head', 'Amount (NPR)'];
      rows = [
        ['Cash Sales Received', cashSales],
        ['QR Payment Sales', qrSales],
        ['Card Payment Sales', cardSales],
        ['Credit / Udhar Issued Today', creditGiven],
        ['Customer Udhar Cash Collected', dueCollectedCash],
        ['Less: Cash Returns / Credit Notes', -cashReturns],
        ['Less: Cash Paid to Suppliers', -cashSupPaid],
        ['NET CASH IN DRAWER', netCashDrawer],
      ];
      summaryText = `Date: ${filterDate} AD | Net Cash in Drawer: ${cur} ${netCashDrawer.toFixed(2)}`;
    }

    let kpiCardsHtml = '';
    if (selectedReport === 'profit' || selectedReport === 'medicine_sales') {
      const revIdx = selectedReport === 'profit' ? 3 : 3;
      const costIdx = selectedReport === 'profit' ? 4 : 2;
      const profIdx = selectedReport === 'profit' ? 5 : 4;
      const sumRev = roundMoney(rows.reduce((s, r) => s + Number(r[revIdx] || 0), 0));
      const sumCost = roundMoney(rows.reduce((s, r) => s + Number(r[costIdx] || 0), 0));
      const sumProf = roundMoney(rows.reduce((s, r) => s + Number(r[profIdx] || 0), 0));
      const margin = sumRev > 0 ? roundMoney((sumProf / sumRev) * 100) : 0;
      kpiCardsHtml = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px;">
          <div class="card-pink" style="padding:10px 12px;">
            <div style="font-size:10.5px;color:#64748b;font-weight:700;">Total Sale (Ex-VAT)</div>
            <div class="tabular-nums" style="font-size:17px;font-weight:900;color:#500724;">${cur} ${sumRev.toFixed(2)}</div>
          </div>
          <div class="card" style="padding:10px 12px;background:#f8fafc;">
            <div style="font-size:10.5px;color:#64748b;font-weight:700;">Total Cost (खरिद लागत)</div>
            <div class="tabular-nums" style="font-size:17px;font-weight:900;color:#475569;">${cur} ${sumCost.toFixed(2)}</div>
          </div>
          <div class="card" style="padding:10px 12px;background:${sumProf >= 0 ? '#ecfdf5' : '#fef2f2'};border:1px solid ${sumProf >= 0 ? '#a7f3d0' : '#fecaca'};">
            <div style="font-size:10.5px;color:${sumProf >= 0 ? '#065f46' : '#991b1b'};font-weight:700;">Net Profit (कुल नाफा)</div>
            <div class="tabular-nums" style="font-size:17px;font-weight:900;color:${sumProf >= 0 ? '#047857' : '#be123c'};">${sumProf >= 0 ? '+' : ''}${cur} ${sumProf.toFixed(2)}</div>
          </div>
          <div class="card" style="padding:10px 12px;background:#f0f9ff;border:1px solid #bae6fd;">
            <div style="font-size:10.5px;color:#075985;font-weight:700;">Avg Margin %</div>
            <div class="tabular-nums" style="font-size:17px;font-weight:900;color:#0369a1;">${margin.toFixed(1)}%</div>
          </div>
        </div>`;
    }

    container.innerHTML = `
      <div class="grid" style="gap:12px;">
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <select id="rep-select" class="select" style="width:auto;min-width:230px;font-weight:800;">
                ${REPORT_LIST.map((r) => `<option value="${r.id}" ${selectedReport === r.id ? 'selected' : ''}>${escHtml(lang === 'ne' ? `${r.ne} — ${r.en}` : r.en)}</option>`).join('')}
              </select>
              <input id="rep-date" type="date" class="input" style="width:auto;" value="${filterDate}" />
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:7px;">
              <button type="button" id="rep-xlsx" class="btn btn-soft btn-sm">📊 ${escHtml(t(lang, 'exportExcel'))} (.xlsx)</button>
              <button type="button" id="rep-pdf" class="btn btn-soft btn-sm">📄 ${escHtml(t(lang, 'exportPdf'))} (.pdf)</button>
              <button type="button" id="rep-print" class="btn btn-primary btn-sm">🖨 ${escHtml(t(lang, 'print'))}</button>
            </div>
          </div>
        </div>

        <div id="report-print-area" class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #fce7f3;padding-bottom:10px;margin-bottom:12px;">
            <div>
              <div style="font-size:16px;font-weight:900;color:#500724;">${escHtml(settings.pharmacyName || 'MY PHARMACY')}</div>
              <div style="font-size:13.5px;font-weight:800;color:#be185d;">${escHtml(title)}</div>
              <div style="font-size:11.5px;color:#64748b;margin-top:2px;">${escHtml(summaryText)}</div>
            </div>
            <div style="font-size:11px;color:#64748b;text-align:right;" class="tabular-nums">
              Generated: ${escHtml(today.bs)} BS (${escHtml(today.ad)} AD)
            </div>
          </div>
          ${kpiCardsHtml}

          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  ${headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}
                  ${actionColType ? `<th style="text-align:right;">Action</th>` : ''}
                </tr>
              </thead>
              <tbody>
                ${
                  rows.length === 0
                    ? `<tr><td colspan="${headers.length + (actionColType ? 1 : 0)}" style="text-align:center;color:#94a3b8;padding:28px;">No records for this report</td></tr>`
                    : rows
                        .map(
                          (row, idx) => `<tr>
                            ${row
                              .map((cell) =>
                                typeof cell === 'number'
                                  ? `<td class="tabular-nums" style="font-weight:700;">${Number.isInteger(cell) ? cell : cell.toFixed(2)}</td>`
                                  : `<td>${escHtml(cell)}</td>`
                              )
                              .join('')}
                            ${
                              actionColType === 'customer'
                                ? `<td style="text-align:right;"><button type="button" class="btn btn-primary btn-sm" data-rcust="${actionIds[idx]}">Receive Pay</button></td>`
                                : actionColType === 'supplier'
                                ? `<td style="text-align:right;"><button type="button" class="btn btn-primary btn-sm" data-rsup="${actionIds[idx]}">Pay Due</button></td>`
                                : ''
                            }
                          </tr>`
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>`;

    container.querySelector('#rep-select')?.addEventListener('change', (e) => {
      selectedReport = (e.target as HTMLSelectElement).value as ReportId;
      paint();
    });
    container.querySelector('#rep-date')?.addEventListener('change', (e) => {
      filterDate = (e.target as HTMLInputElement).value || today.ad;
      paint();
    });

    container.querySelector('#rep-xlsx')?.addEventListener('click', () => {
      const bytes = buildXlsxBytes([{ name: reportMeta.en.slice(0, 31), headers, rows }]);
      triggerFileDownload(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `${selectedReport}_${filterDate}.xlsx`
      );
      showToast('Excel report (.xlsx) exported!', 'ok');
    });

    container.querySelector('#rep-pdf')?.addEventListener('click', () => {
      const lines = [
        `${settings.pharmacyName || 'MY PHARMACY'}`,
        `Report: ${reportMeta.en}`,
        summaryText,
        `Generated: ${today.bs} BS (${today.ad} AD)`,
        '------------------------------------------------------------------------------',
        headers.join(' | '),
        '------------------------------------------------------------------------------',
        ...rows.map((r) => r.map((c) => (typeof c === 'number' ? (Number.isInteger(c) ? String(c) : c.toFixed(2)) : String(c))).join(' | ')),
      ];
      downloadTextPdf(`${selectedReport}_${filterDate}.pdf`, reportMeta.en, lines);
      showToast('PDF report downloaded!', 'ok');
    });

    container.querySelector('#rep-print')?.addEventListener('click', () => window.print());

    container.querySelectorAll<HTMLButtonElement>('[data-rcust]').forEach((b) => {
      b.addEventListener('click', () => {
        const c = customers.find((x) => x.id === b.dataset.rcust) as Customer | undefined;
        if (!c) return;
        openModal({
          title: `Receive Udhar Payment — ${c.name} (Due: ${cur} ${c.dueAmount.toFixed(2)})`,
          size: 'sm',
          bodyHtml: `
            <form id="cp-form" class="grid">
              <div class="field"><label>Amount (Rs.)</label><input id="cp-amt" type="number" step="0.01" min="1" class="input" value="${c.dueAmount.toFixed(2)}" required /></div>
              <div class="field"><label>Method</label><select id="cp-m" class="select"><option value="cash">Cash</option><option value="qr">QR</option><option value="card">Card</option></select></div>
              <div class="field"><label>Notes</label><input id="cp-n" class="input" /></div>
            </form>`,
          footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="cp-form" class="btn btn-primary">Record Receipt</button>`,
          onMount(root, close) {
            root.querySelector('[data-c]')?.addEventListener('click', close);
            root.querySelector('#cp-form')?.addEventListener('submit', async (e) => {
              e.preventDefault();
              await recordCustomerPaymentTransaction({
                customerId: c.id,
                amount: Number((root.querySelector('#cp-amt') as HTMLInputElement).value),
                paymentMethod: (root.querySelector('#cp-m') as HTMLSelectElement).value as 'cash' | 'qr' | 'card',
                notes: (root.querySelector('#cp-n') as HTMLInputElement).value,
                user,
              });
              close();
              showToast('Customer payment recorded!', 'ok');
              paint();
            });
          },
        });
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-rsup]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = suppliers.find((x) => x.id === b.dataset.rsup) as Supplier | undefined;
        if (!s) return;
        openModal({
          title: `Pay Supplier — ${s.name} (Due: ${cur} ${s.dueAmount.toFixed(2)})`,
          size: 'sm',
          bodyHtml: `
            <form id="sp2-form" class="grid">
              <div class="field"><label>Amount (Rs.)</label><input id="sp2-amt" type="number" step="0.01" min="1" class="input" value="${s.dueAmount.toFixed(2)}" required /></div>
              <div class="field"><label>Method</label><select id="sp2-m" class="select"><option value="cash">Cash</option><option value="bank">Bank</option><option value="qr">QR</option><option value="cheque">Cheque</option></select></div>
              <div class="field"><label>Notes</label><input id="sp2-n" class="input" /></div>
            </form>`,
          footerHtml: `<button type="button" class="btn btn-outline" data-c>Cancel</button><button type="submit" form="sp2-form" class="btn btn-primary">Record Payment</button>`,
          onMount(root, close) {
            root.querySelector('[data-c]')?.addEventListener('click', close);
            root.querySelector('#sp2-form')?.addEventListener('submit', async (e) => {
              e.preventDefault();
              await recordSupplierPaymentTransaction({
                supplierId: s.id,
                amount: Number((root.querySelector('#sp2-amt') as HTMLInputElement).value),
                paymentMethod: (root.querySelector('#sp2-m') as HTMLSelectElement).value as 'cash' | 'bank' | 'qr' | 'cheque',
                notes: (root.querySelector('#sp2-n') as HTMLInputElement).value,
                user,
              });
              close();
              showToast('Supplier payment recorded!', 'ok');
              paint();
            });
          },
        });
      });
    });
  };

  await paint();
}
