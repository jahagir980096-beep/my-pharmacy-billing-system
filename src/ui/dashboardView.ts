import { db } from '../db/database';
import { t } from '../i18n/translations';
import { escHtml } from '../services/receiptRenderer';
import { daysUntilDate, getTodayDualDate } from '../utils/bsCalendar';
import { roundMoney } from '../utils/unitConversion';
import { romanizedToNepali } from '../utils/nepaliTransliterate';
import type { AppContext } from './helpers';
import { openUpdateModal } from './updatePanel';

export async function renderDashboardView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings } = ctx;
  const today = getTodayDualDate();
  const cur = t(lang, 'currency');

  const [medicines, batches, invoices, purchases, customers, suppliers, devices] = await Promise.all([
    db.getAll('medicines'),
    db.getAll('batches'),
    db.getAll('invoices'),
    db.getAll('purchases'),
    db.getAll('customers'),
    db.getAll('suppliers'),
    db.getAll('syncDevices'),
  ]);

  invoices.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  purchases.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const validSales = invoices.filter((i) => i.invoiceType === 'SALE' && i.status !== 'cancelled');
  const creditNotes = invoices.filter((i) => i.invoiceType === 'CREDIT_NOTE');

  const todaySalesList = validSales.filter((i) => i.dateAd === today.ad);
  const todayCredits = creditNotes.filter((i) => i.dateAd === today.ad).reduce((s, x) => s + x.grandTotal, 0);
  const todaySales = roundMoney(todaySalesList.reduce((s, x) => s + x.grandTotal, 0) - todayCredits);
  const todayPurchase = roundMoney(purchases.filter((p) => p.dateAd === today.ad).reduce((s, x) => s + x.grandTotal, 0));

  const stockByMed = new Map<string, number>();
  let totalStockPieces = 0;
  let stockValuation = 0;
  let expiringSoon = 0;
  let expiredCount = 0;

  for (const b of batches) {
    if (b.totalPieces > 0) {
      totalStockPieces += b.totalPieces;
      stockValuation = roundMoney(stockValuation + b.totalPieces * b.purchasePricePiece);
      stockByMed.set(b.medicineId, (stockByMed.get(b.medicineId) || 0) + b.totalPieces);
      const d = daysUntilDate(b.expiryDate, today.ad);
      if (d <= 0) expiredCount++;
      else if (d <= (settings.nearExpiryAlertDays || 90)) expiringSoon++;
    }
  }

  const activeMeds = medicines.filter((m) => m.active);
  const lowStockCount = activeMeds.filter((m) => (stockByMed.get(m.id) || 0) <= m.minStockPieces).length;

  let totalProfit = 0;
  let todayProfit = 0;
  const itemProfitMap = new Map<string, { name: string; pcs: number; sales: number; cost: number; profit: number }>();

  for (const inv of validSales) {
    const revExVat = inv.grandTotal - inv.vatAmount;
    const cogs = inv.items.reduce((s, it) => s + it.purchaseCostTotal, 0);
    totalProfit += revExVat - cogs;
    if (inv.dateAd === today.ad) todayProfit += revExVat - cogs;
    for (const it of inv.items) {
      const curItem = itemProfitMap.get(it.medicineId) || {
        name: it.medicineName,
        pcs: 0,
        sales: 0,
        cost: 0,
        profit: 0,
      };
      const itRev = it.lineTotal - it.vatAmount;
      curItem.pcs += it.totalPieces;
      curItem.sales = roundMoney(curItem.sales + itRev);
      curItem.cost = roundMoney(curItem.cost + it.purchaseCostTotal);
      curItem.profit = roundMoney(curItem.profit + (itRev - it.purchaseCostTotal));
      itemProfitMap.set(it.medicineId, curItem);
    }
  }
  for (const cn of creditNotes) {
    const revExVat = cn.grandTotal - cn.vatAmount;
    const cogs = cn.items.reduce((s, it) => s + it.purchaseCostTotal, 0);
    totalProfit -= revExVat - cogs;
    if (cn.dateAd === today.ad) todayProfit -= revExVat - cogs;
    for (const it of cn.items) {
      const curItem = itemProfitMap.get(it.medicineId) || {
        name: it.medicineName,
        pcs: 0,
        sales: 0,
        cost: 0,
        profit: 0,
      };
      const itRev = it.lineTotal - it.vatAmount;
      curItem.pcs -= it.totalPieces;
      curItem.sales = roundMoney(curItem.sales - itRev);
      curItem.cost = roundMoney(curItem.cost - it.purchaseCostTotal);
      curItem.profit = roundMoney(curItem.profit - (itRev - it.purchaseCostTotal));
      itemProfitMap.set(it.medicineId, curItem);
    }
  }
  totalProfit = roundMoney(totalProfit);
  todayProfit = roundMoney(todayProfit);
  const topItemProfits = Array.from(itemProfitMap.values())
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 8);

  const customerDue = roundMoney(customers.reduce((s, c) => s + Math.max(0, c.dueAmount), 0));
  const supplierDue = roundMoney(suppliers.reduce((s, sp) => s + Math.max(0, sp.dueAmount), 0));

  const fmt = (n: number) => `${cur} ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  container.innerHTML = `
    <div class="grid" style="gap:14px;">
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <h2 style="margin:0;font-size:18px;font-weight:900;color:#500724;">
            ${escHtml(settings.pharmacyName)}
            ${(() => {
              const neName = (settings.pharmacyNameNe || '').trim() || romanizedToNepali(settings.pharmacyName || '');
              return neName && neName !== settings.pharmacyName
                ? `<span style="color:#be185d;font-weight:800;margin-left:8px;font-size:15.5px;">(${escHtml(neName)})</span>`
                : '';
            })()}
          </h2>
          <div style="font-size:12px;color:#64748b;margin-top:2px;" class="tabular-nums">
            ${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="button" class="btn btn-primary" data-go="pos">🛒 ${escHtml(t(lang, 'quickBill'))}</button>
          <button type="button" class="btn btn-soft" data-go="medicines">💊 ${escHtml(t(lang, 'medicines'))}</button>
          <button type="button" class="btn btn-outline" data-go="purchases">📦 ${escHtml(t(lang, 'purchases'))}</button>
          <button type="button" class="btn btn-outline" data-go="reports">📊 ${escHtml(t(lang, 'reports'))}</button>
          <button type="button" class="btn btn-soft" id="dash-update-btn">🔄 ${escHtml(t(lang, 'appUpdate'))}</button>
        </div>
      </div>

      <div class="grid grid-5">
        <button type="button" class="kpi-card highlight" data-go="bills">
          <div class="kpi-label">${escHtml(t(lang, 'todaysSales'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(todaySales))}</div>
          <div class="kpi-sub">${todaySalesList.length} ${lang === 'ne' ? 'बिल' : 'bills today'}</div>
        </button>
        <button type="button" class="kpi-card" data-go="purchases">
          <div class="kpi-label">${escHtml(t(lang, 'todaysPurchase'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(todayPurchase))}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'आजको खरिद' : 'Today purchase'}</div>
        </button>
        <button type="button" class="kpi-card good" data-go="reports">
          <div class="kpi-label">${escHtml(t(lang, 'totalProfit'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(totalProfit))}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'आजको नाफा' : 'Today'}: ${escHtml(fmt(todayProfit))}</div>
        </button>
        <button type="button" class="kpi-card" data-go="medicines">
          <div class="kpi-label">${escHtml(t(lang, 'totalMedicines'))}</div>
          <div class="kpi-val tabular-nums">${activeMeds.length}</div>
          <div class="kpi-sub">${totalStockPieces.toLocaleString()} pcs total</div>
        </button>
        <button type="button" class="kpi-card" data-go="alerts">
          <div class="kpi-label">${escHtml(t(lang, 'totalStock'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(stockValuation))}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'स्टक मूल्याङ्कन' : 'Stock cost value'}</div>
        </button>
        <button type="button" class="kpi-card ${lowStockCount > 0 ? 'warn' : ''}" data-go="alerts">
          <div class="kpi-label">${escHtml(t(lang, 'lowStock'))}</div>
          <div class="kpi-val tabular-nums">${lowStockCount}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'न्यूनतम भन्दा कम' : 'At/below minimum'}</div>
        </button>
        <button type="button" class="kpi-card ${expiringSoon > 0 ? 'warn' : ''}" data-go="alerts">
          <div class="kpi-label">${escHtml(t(lang, 'expiringSoon'))}</div>
          <div class="kpi-val tabular-nums">${expiringSoon}</div>
          <div class="kpi-sub">≤ ${settings.nearExpiryAlertDays} days</div>
        </button>
        <button type="button" class="kpi-card ${expiredCount > 0 ? 'danger' : ''}" data-go="alerts">
          <div class="kpi-label">${escHtml(t(lang, 'expiredMedicines'))}</div>
          <div class="kpi-val tabular-nums">${expiredCount}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'बिक्री रोकिएको ब्याच' : 'Blocked from sale'}</div>
        </button>
        <button type="button" class="kpi-card" data-go="reports">
          <div class="kpi-label">${escHtml(t(lang, 'customerDue'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(customerDue))}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'ग्राहक उधारो बाँकी' : 'Customer receivable'}</div>
        </button>
        <button type="button" class="kpi-card" data-go="purchases">
          <div class="kpi-label">${escHtml(t(lang, 'supplierDue'))}</div>
          <div class="kpi-val tabular-nums">${escHtml(fmt(supplierDue))}</div>
          <div class="kpi-sub">${lang === 'ne' ? 'सप्लायर तिर्न बाँकी' : 'Supplier payable'}</div>
        </button>
      </div>

      <div class="grid grid-2-1">
        <div class="card">
          <div class="section-head">
            <h3 class="section-title">${escHtml(t(lang, 'recentBills'))}</h3>
            <button type="button" class="btn btn-soft btn-sm" data-go="bills">${lang === 'ne' ? 'सबै हेर्नुहोस् →' : 'View All →'}</button>
          </div>
          ${
            invoices.length === 0
              ? `<div style="text-align:center;color:#94a3b8;padding:28px;font-size:12.5px;">${escHtml(t(lang, 'noDataYet'))}</div>`
              : `<div class="table-wrap"><table class="data-table">
                  <thead><tr><th>Invoice</th><th>Customer</th><th>BS Date</th><th>Total</th><th>Status</th></tr></thead>
                  <tbody>
                    ${invoices
                      .slice(0, 8)
                      .map(
                        (b) => `<tr>
                          <td class="mono" style="font-weight:800;color:#be185d;">${escHtml(b.invoiceNumber)}</td>
                          <td>${escHtml(b.customerName)}</td>
                          <td class="tabular-nums">${escHtml(b.dateBs)}</td>
                          <td class="tabular-nums" style="font-weight:800;">${cur} ${b.grandTotal.toFixed(2)}</td>
                          <td><span class="badge ${
                            b.status === 'cancelled'
                              ? 'badge-red'
                              : b.invoiceType === 'CREDIT_NOTE'
                              ? 'badge-amber'
                              : 'badge-green'
                          }">${escHtml(b.invoiceType === 'CREDIT_NOTE' ? 'CREDIT NOTE' : b.status.toUpperCase())}</span></td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table></div>`
          }
        </div>

        <div class="grid" style="align-content:start;">
          <div class="card">
            <div class="section-head">
              <h3 class="section-title">${escHtml(t(lang, 'recentPurchases'))}</h3>
              <button type="button" class="btn btn-soft btn-sm" data-go="purchases">All →</button>
            </div>
            ${
              purchases.length === 0
                ? `<div style="text-align:center;color:#94a3b8;padding:18px;font-size:12px;">${escHtml(t(lang, 'noDataYet'))}</div>`
                : purchases
                    .slice(0, 5)
                    .map(
                      (p) => `<div class="card-pink" style="display:flex;justify-content:space-between;margin-bottom:6px;padding:8px 10px;">
                        <div>
                          <div style="font-weight:800;font-size:12px;">${escHtml(p.supplierName)}</div>
                          <div style="font-size:11px;color:#64748b;">#${escHtml(p.purchaseInvoiceNumber)} • ${escHtml(p.dateBs)}</div>
                        </div>
                        <strong class="tabular-nums" style="color:#be185d;font-size:12.5px;">${cur} ${p.grandTotal.toFixed(2)}</strong>
                      </div>`
                    )
                    .join('')
            }
          </div>

          <div class="card">
            <div class="section-head">
              <h3 class="section-title">📶 ${escHtml(t(lang, 'connectedDevices'))}</h3>
              <button type="button" class="btn btn-soft btn-sm" data-go="sync">Sync →</button>
            </div>
            ${
              devices.length === 0
                ? `<div style="text-align:center;color:#94a3b8;padding:16px;font-size:12px;">${
                    lang === 'ne' ? 'अफलाइन मोड (कुनै डिभाइस पेयर छैन)' : 'Offline Mode (No paired Wi-Fi devices yet)'
                  }</div>`
                : devices
                    .map(
                      (d) => `<div class="card-pink" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;padding:8px 10px;">
                        <div>
                          <div style="font-weight:800;font-size:12px;">${escHtml(d.deviceName)}</div>
                          <div class="mono" style="font-size:10.5px;color:#64748b;">${escHtml(d.ipAddress)}</div>
                        </div>
                        <span class="badge badge-green">${escHtml(d.status)}</span>
                      </div>`
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
      <div class="card">
        <div class="section-head">
          <h3 class="section-title">💰 ${lang === 'ne' ? 'आइटम अनुसार नाफा (Item Profit)' : 'Item Profit Breakdown'}</h3>
          <button type="button" class="btn btn-soft btn-sm" data-go="reports">${lang === 'ne' ? 'सबै रिपोर्ट →' : 'Full Report →'}</button>
        </div>
        ${
          topItemProfits.length === 0
            ? `<div style="text-align:center;color:#94a3b8;padding:20px;font-size:12.5px;">${escHtml(t(lang, 'noDataYet'))}</div>`
            : `<div class="table-wrap"><table class="data-table">
                <thead>
                  <tr>
                    <th>${lang === 'ne' ? 'औषधि / आइटम' : 'Medicine / Item'}</th>
                    <th>${lang === 'ne' ? 'बिक्री Qty' : 'Qty Sold (Pcs)'}</th>
                    <th>${lang === 'ne' ? 'बिक्री रकम' : 'Net Sales'}</th>
                    <th>${lang === 'ne' ? 'खरिद लागत' : 'Buy Cost'}</th>
                    <th>${lang === 'ne' ? 'नाफा (Profit)' : 'Item Profit'}</th>
                    <th>${lang === 'ne' ? 'मार्जिन %' : 'Margin %'}</th>
                  </tr>
                </thead>
                <tbody>
                  ${topItemProfits
                    .map((it) => {
                      const pct = it.sales > 0 ? roundMoney((it.profit / it.sales) * 100) : 0;
                      const col = it.profit > 0 ? '#047857' : it.profit < 0 ? '#be123c' : '#64748b';
                      return `<tr>
                        <td style="font-weight:800;color:#0f172a;">${escHtml(it.name)}</td>
                        <td class="tabular-nums">${it.pcs}</td>
                        <td class="tabular-nums">${cur} ${it.sales.toFixed(2)}</td>
                        <td class="tabular-nums" style="color:#64748b;">${cur} ${it.cost.toFixed(2)}</td>
                        <td class="tabular-nums" style="font-weight:900;color:${col};">${it.profit >= 0 ? '+' : ''}${cur} ${it.profit.toFixed(2)}</td>
                        <td class="tabular-nums"><span class="badge ${it.profit >= 0 ? 'badge-green' : 'badge-red'}">${pct.toFixed(1)}%</span></td>
                      </tr>`;
                    })
                    .join('')}
                </tbody>
              </table></div>`
        }
      </div>
    </div>`;

  container.querySelectorAll<HTMLElement>('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.navigate(btn.dataset.go!));
  });
  container.querySelector('#dash-update-btn')?.addEventListener('click', () => openUpdateModal(lang));
}
