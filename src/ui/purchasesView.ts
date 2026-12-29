import {
  appendAuditLog,
  createPurchaseTransaction,
  db,
  enqueueSyncRecord,
  recordSupplierPaymentTransaction,
} from '../db/database';
import { t } from '../i18n/translations';
import { escHtml } from '../services/receiptRenderer';
import type { Medicine, Purchase, PurchaseItem, Supplier, SupplierPayment } from '../types';
import { formatAdDate, getTodayDualDate } from '../utils/bsCalendar';
import { generateId } from '../utils/crypto';
import { calculatePurchasePieces, roundMoney } from '../utils/unitConversion';
import { openModal, showToast, type AppContext } from './helpers';
import { mountDualDatePicker } from './pickers';

export async function renderPurchasesView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user } = ctx;
  const cur = t(lang, 'currency');
  let activeTab: 'new_purchase' | 'history' | 'suppliers' = 'new_purchase';
  let historyFilter: 'all' | 'cash' | 'credit' | 'partial' = 'all';
  let paymentMode: 'cash' | 'credit' | 'partial' = 'cash';
  let draftSupId = '';
  let draftInvNo = '';
  let draftPaidStr = '';
  let suppliers: Supplier[] = [];
  let medicines: Medicine[] = [];
  let purchases: Purchase[] = [];
  let payments: SupplierPayment[] = [];
  let draftItems: PurchaseItem[] = [];
  const today = getTodayDualDate();
  let purDateAd = today.ad;
  let purDateBs = today.bs;

  const loadAll = async () => {
    const [s, m, p, sp] = await Promise.all([
      db.getAll('suppliers'),
      db.getAll('medicines'),
      db.getAll('purchases'),
      db.getAll('supplierPayments'),
    ]);
    suppliers = s.sort((a, b) => a.name.localeCompare(b.name));
    medicines = m.filter((x) => x.active).sort((a, b) => a.name.localeCompare(b.name));
    purchases = p.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    payments = sp.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
          showToast(`Supplier "${sup.name}" saved!`, 'ok');
          await loadAll();
        });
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
      const expDef = formatAdDate(new Date(Date.now() + 730 * 86400000));
      const grandTotal = roundMoney(draftItems.reduce((s, i) => s + i.lineTotal, 0));
      const effPaid =
        paymentMode === 'cash'
          ? grandTotal
          : paymentMode === 'credit'
          ? 0
          : draftPaidStr === ''
          ? 0
          : roundMoney(Math.max(0, Math.min(grandTotal, Number(draftPaidStr) || 0)));
      const dueAmt = roundMoney(Math.max(0, grandTotal - effPaid));

      body.innerHTML = `
        <div class="grid" style="gap:12px;">
          <div class="card grid" style="gap:12px;">
            <div class="grid grid-3">
              <div class="field"><label>Supplier *</label>
                <select id="pe-sup" class="select">
                  <option value="">-- Select Supplier --</option>
                  ${suppliers.map((s) => `<option value="${s.id}" ${draftSupId === s.id ? 'selected' : ''}>${escHtml(s.name)} (${escHtml(s.phone)})</option>`).join('')}
                </select>
              </div>
              <div class="field"><label>Purchase Invoice No. *</label><input id="pe-inv" class="input mono" value="${escHtml(draftInvNo)}" placeholder="SUP-INV-001" /></div>
              <div class="field">
                <label>${lang === 'ne' ? 'भुक्तानी प्रकार (Payment Mode)' : 'Payment Mode'}</label>
                <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                  <button type="button" class="btn btn-sm ${paymentMode === 'cash' ? 'btn-primary' : 'btn-outline'}" data-pmode="cash">💵 ${lang === 'ne' ? 'नगद' : 'Cash'}</button>
                  <button type="button" class="btn btn-sm ${paymentMode === 'credit' ? 'btn-primary' : 'btn-outline'}" data-pmode="credit">📋 ${lang === 'ne' ? 'उधारो' : 'Credit'}</button>
                  <button type="button" class="btn btn-sm ${paymentMode === 'partial' ? 'btn-primary' : 'btn-outline'}" data-pmode="partial">🌗 ${lang === 'ne' ? 'आंशिक' : 'Partial'}</button>
                </div>
              </div>
            </div>
            <div class="card-pink" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:10px 12px;">
              <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
                <div class="field" style="width:170px;">
                  <label>${lang === 'ne' ? 'अहिले तिरेको (Paid Rs.)' : 'Paid Now (Rs.)'}</label>
                  <input id="pe-paid" type="number" step="0.01" min="0" class="input tabular-nums" value="${effPaid.toFixed(2)}" ${paymentMode !== 'partial' ? 'readonly style="background:#f8fafc;"' : ''} />
                </div>
                <div>
                  <div style="font-size:11px;color:#64748b;font-weight:700;">${lang === 'ne' ? 'सप्लायर बाँकी (Due)' : 'Due Balance'}</div>
                  <div id="pe-due-val" class="tabular-nums" style="font-size:15px;font-weight:900;color:${dueAmt > 0 ? '#be123c' : '#047857'};">${cur} ${dueAmt.toFixed(2)}</div>
                </div>
              </div>
              <span id="pe-mode-badge" class="badge ${paymentMode === 'cash' ? 'badge-green' : paymentMode === 'credit' ? 'badge-red' : 'badge-amber'}">
                ${
                  paymentMode === 'cash'
                    ? lang === 'ne'
                      ? 'CASH — पूरा नगद'
                      : 'CASH — Paid in Full'
                    : paymentMode === 'credit'
                    ? lang === 'ne'
                      ? 'CREDIT — पूरा उधारो (Supplier Due)'
                      : 'CREDIT — Full Supplier Due'
                    : lang === 'ne'
                    ? 'PARTIAL — आंशिक भुक्तानी'
                    : 'PARTIAL — Split Payment'
                }
              </span>
            </div>
            <div id="pe-date-host"></div>
          </div>

          <div class="card grid" style="gap:10px;">
            <strong style="font-size:13px;color:#831843;">+ Add Medicine Line to Purchase (Auto-converts Box/Strip/Piece to Stock)</strong>
            <div class="grid grid-4">
              <div class="field"><label>Medicine *</label>
                <select id="pi-med" class="select">
                  <option value="">-- Select Medicine --</option>
                  ${medicines.map((m) => `<option value="${m.id}">${escHtml(m.name)} (${escHtml(m.strength)})</option>`).join('')}
                </select>
              </div>
              <div class="field"><label>Batch No *</label><input id="pi-bno" class="input" placeholder="B-2026" /></div>
              <div class="field"><label>Mfg Date</label><input id="pi-mfg" type="date" class="input" value="${today.ad}" /></div>
              <div class="field"><label>Expiry Date *</label><input id="pi-exp" type="date" class="input" value="${expDef}" /></div>
              <div class="field"><label>Boxes</label><input id="pi-b" type="number" min="0" class="input" value="1" /></div>
              <div class="field"><label>Strips</label><input id="pi-s" type="number" min="0" class="input" value="0" /></div>
              <div class="field"><label>Pieces</label><input id="pi-p" type="number" min="0" class="input" value="0" /></div>
              <div class="field"><label>Buy Price / Piece (Rs.)</label><input id="pi-cost" type="number" step="0.01" min="0" class="input" value="0" /></div>
              <div class="field"><label>Discount (Rs.)</label><input id="pi-disc" type="number" step="0.01" min="0" class="input" value="0" /></div>
              <div class="field"><label>Tax / VAT (Rs.)</label><input id="pi-tax" type="number" step="0.01" min="0" class="input" value="0" /></div>
              <div class="field"><label>Rack No.</label><input id="pi-rack" class="input" placeholder="A-1" /></div>
              <div class="field" style="justify-content:flex-end;"><button type="button" id="pi-add" class="btn btn-soft">+ Add Line</button></div>
            </div>
          </div>

          <div class="card">
            <div class="section-head">
              <h3 class="section-title">Purchase Items (${draftItems.length})</h3>
              <strong class="tabular-nums" style="color:#be185d;font-size:15px;">Grand Total: ${cur} ${grandTotal.toFixed(2)}</strong>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Medicine</th><th>Batch / Exp</th><th>Qty (Total Pcs)</th><th>Buy/Pc</th><th>Disc / Tax</th><th>Line Total</th><th></th></tr></thead>
                <tbody>
                  ${
                    draftItems.length === 0
                      ? `<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:20px;">Add medicines above to record purchase</td></tr>`
                      : draftItems
                          .map(
                            (it) => `<tr>
                              <td><strong>${escHtml(it.medicineName)}</strong></td>
                              <td class="mono">${escHtml(it.batchNumber)} • ${escHtml(it.expiryDate)}</td>
                              <td class="tabular-nums">${it.boxQty}B + ${it.stripQty}S + ${it.pieceQty}P = <strong>${it.totalPieces} pcs</strong></td>
                              <td class="tabular-nums">${cur} ${it.purchasePricePerPiece.toFixed(2)}</td>
                              <td class="tabular-nums">-${it.discountAmount.toFixed(2)} / +${it.taxAmount.toFixed(2)}</td>
                              <td class="tabular-nums"><strong>${cur} ${it.lineTotal.toFixed(2)}</strong></td>
                              <td><button type="button" class="btn btn-danger-soft btn-sm" data-rml="${it.lineId}">✕</button></td>
                            </tr>`
                          )
                          .join('')
                  }
                </tbody>
              </table>
            </div>
            <div style="margin-top:12px;display:flex;justify-content:flex-end;">
              <button type="button" id="pe-save" class="btn btn-primary" ${draftItems.length === 0 ? 'disabled' : ''}>
                ✓ ${lang === 'ne' ? 'खरिद सेभ गर्नुहोस् (स्टक स्वतः बढ्छ)' : 'Save Purchase & Auto-Add Stock'}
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

      body.querySelector('#pe-sup')?.addEventListener('change', (e) => {
        draftSupId = (e.target as HTMLSelectElement).value;
      });
      body.querySelector('#pe-inv')?.addEventListener('input', (e) => {
        draftInvNo = (e.target as HTMLInputElement).value;
      });
      body.querySelectorAll<HTMLButtonElement>('[data-pmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          paymentMode = btn.dataset.pmode as typeof paymentMode;
          if (paymentMode === 'cash') draftPaidStr = grandTotal.toFixed(2);
          else if (paymentMode === 'credit') draftPaidStr = '0';
          paint();
        });
      });
      body.querySelector('#pe-paid')?.addEventListener('input', (e) => {
        if (paymentMode !== 'partial') return;
        draftPaidStr = (e.target as HTMLInputElement).value;
        const paidNow = roundMoney(Math.max(0, Math.min(grandTotal, Number(draftPaidStr) || 0)));
        const nextDue = roundMoney(Math.max(0, grandTotal - paidNow));
        const dueEl = body.querySelector<HTMLElement>('#pe-due-val');
        if (dueEl) {
          dueEl.textContent = `${cur} ${nextDue.toFixed(2)}`;
          dueEl.style.color = nextDue > 0 ? '#be123c' : '#047857';
        }
      });

      body.querySelector('#pi-med')?.addEventListener('change', (e) => {
        const m = medicines.find((x) => x.id === (e.target as HTMLSelectElement).value);
        if (m) {
          (body.querySelector('#pi-cost') as HTMLInputElement).value = String(m.purchasePricePiece || 0);
          (body.querySelector('#pi-rack') as HTMLInputElement).value = m.rackNumber || '';
        }
      });

      body.querySelector('#pi-add')?.addEventListener('click', () => {
        const medId = (body.querySelector('#pi-med') as HTMLSelectElement).value;
        const med = medicines.find((m) => m.id === medId);
        const bno = (body.querySelector('#pi-bno') as HTMLInputElement).value.trim();
        if (!med || !bno) {
          showToast('Select medicine and enter Batch Number', 'err');
          return;
        }
        const b = Number((body.querySelector('#pi-b') as HTMLInputElement).value) || 0;
        const s = Number((body.querySelector('#pi-s') as HTMLInputElement).value) || 0;
        const p = Number((body.querySelector('#pi-p') as HTMLInputElement).value) || 0;
        const totalPcs = calculatePurchasePieces(med, b, s, p);
        if (totalPcs <= 0) {
          showToast('Total pieces must be > 0', 'err');
          return;
        }
        const costPc = roundMoney(Number((body.querySelector('#pi-cost') as HTMLInputElement).value) || 0);
        const disc = roundMoney(Number((body.querySelector('#pi-disc') as HTMLInputElement).value) || 0);
        const tax = roundMoney(Number((body.querySelector('#pi-tax') as HTMLInputElement).value) || 0);
        const lineTotal = roundMoney(Math.max(0, totalPcs * costPc - disc + tax));

        draftItems.push({
          lineId: generateId('pl'),
          medicineId: med.id,
          medicineName: med.name,
          batchNumber: bno,
          mfgDate: (body.querySelector('#pi-mfg') as HTMLInputElement).value || today.ad,
          expiryDate: (body.querySelector('#pi-exp') as HTMLInputElement).value || expDef,
          boxQty: b,
          stripQty: s,
          pieceQty: p,
          totalPieces: totalPcs,
          purchasePricePerPiece: costPc,
          purchasePricePerBox: roundMoney(costPc * med.piecesPerBox),
          sellingPricePiece: med.piecePrice,
          mrp: med.mrp,
          discountAmount: disc,
          taxAmount: tax,
          lineTotal,
          rackNumber: (body.querySelector('#pi-rack') as HTMLInputElement).value.trim() || med.rackNumber,
        });
        paint();
      });

      body.querySelectorAll<HTMLButtonElement>('[data-rml]').forEach((b) => {
        b.addEventListener('click', () => {
          draftItems = draftItems.filter((x) => x.lineId !== b.dataset.rml);
          paint();
        });
      });

      body.querySelector('#pe-save')?.addEventListener('click', async () => {
        const supId = (body.querySelector('#pe-sup') as HTMLSelectElement).value;
        const invNo = (body.querySelector('#pe-inv') as HTMLInputElement).value.trim();
        const paidAmt =
          paymentMode === 'cash'
            ? grandTotal
            : paymentMode === 'credit'
            ? 0
            : Math.max(0, Number((body.querySelector('#pe-paid') as HTMLInputElement).value) || 0);
        if (!supId || !invNo) {
          showToast('Select Supplier and enter Purchase Invoice Number', 'err');
          return;
        }
        try {
          await createPurchaseTransaction({
            supplierId: supId,
            purchaseInvoiceNumber: invNo,
            dateAd: purDateAd,
            dateBs: purDateBs,
            items: draftItems,
            paidAmount: paidAmt,
            notes: paymentMode === 'credit' ? 'Credit purchase' : paymentMode === 'cash' ? 'Cash purchase' : 'Partial payment purchase',
            user,
          });
          draftItems = [];
          draftInvNo = '';
          draftPaidStr = '';
          paymentMode = 'cash';
          showToast(
            paidAmt <= 0
              ? 'Credit Purchase saved! Full amount added to Supplier Due.'
              : paidAmt >= grandTotal
              ? 'Cash Purchase saved & Stock updated!'
              : 'Partial Purchase saved & Due updated!',
            'ok'
          );
          activeTab = 'history';
          await loadAll();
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
              <thead><tr><th>Purchase Inv</th><th>Supplier</th><th>BS / AD Date</th><th>Items</th><th>Total</th><th>Paid</th><th>Due</th><th>Mode</th></tr></thead>
              <tbody>
                ${
                  filteredPurchases.length === 0
                    ? `<tr><td colspan="8" style="text-align:center;color:#94a3b8;padding:26px;">No purchases found</td></tr>`
                    : filteredPurchases
                        .map(
                          (p) => `<tr>
                            <td class="mono" style="font-weight:800;color:#be185d;">${escHtml(p.purchaseInvoiceNumber)}</td>
                            <td><strong>${escHtml(p.supplierName)}</strong></td>
                            <td class="tabular-nums">${escHtml(p.dateBs)} BS<div style="font-size:10.5px;color:#64748b;">${escHtml(p.dateAd)}</div></td>
                            <td>${p.items.length} lines</td>
                            <td class="tabular-nums"><strong>${cur} ${p.grandTotal.toFixed(2)}</strong></td>
                            <td class="tabular-nums">${cur} ${p.paidAmount.toFixed(2)}</td>
                            <td class="tabular-nums" style="color:${p.dueAmount > 0 ? '#be123c' : '#047857'};font-weight:700;">${cur} ${p.dueAmount.toFixed(2)}</td>
                            <td><span class="badge ${
                              p.paymentStatus === 'paid'
                                ? 'badge-green'
                                : p.paymentStatus === 'credit'
                                ? 'badge-red'
                                : 'badge-amber'
                            }">${p.paymentStatus === 'paid' ? 'CASH' : p.paymentStatus.toUpperCase()}</span></td>
                          </tr>`
                        )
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
