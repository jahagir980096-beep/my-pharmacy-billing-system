import { db, enqueueSyncRecord } from '../db/database';
import { exportInvoicePdf, escHtml, printInvoiceAction, renderInvoiceHtml } from '../services/receiptRenderer';
import type { BillPrintLanguage, CalculatorHistoryItem, Invoice, Language, ShopSettings, User } from '../types';
import { generateId } from '../utils/crypto';
import { roundMoney } from '../utils/unitConversion';

export interface AppContext {
  lang: Language;
  settings: ShopSettings;
  user: User;
  navigate: (route: string) => void;
  setLang: (lang: Language) => void;
  refreshSettings: () => Promise<void>;
  logout: () => void;
  toast: (text: string, type?: 'ok' | 'err') => void;
}

export function showToast(text: string, type: 'ok' | 'err' = 'ok'): void {
  const existing = document.getElementById('global-toast');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.id = 'global-toast';
  el.className = `toast-bar ${type}`;
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => {
    if (el.parentNode) el.remove();
  }, 3800);
}

export function openModal(opts: {
  title: string;
  bodyHtml: string;
  footerHtml?: string;
  size?: 'sm' | 'md' | 'lg';
  onMount?: (root: HTMLElement, close: () => void) => void;
}): () => void {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-box ${opts.size === 'sm' ? 'sm' : opts.size === 'lg' ? 'lg' : ''}">
      <div class="modal-head">
        <span>${escHtml(opts.title)}</span>
        <button type="button" class="btn btn-sm" data-close style="background:rgba(255,255,255,0.2);color:#fff;">✕</button>
      </div>
      <div class="modal-body">${opts.bodyHtml}</div>
      ${opts.footerHtml ? `<div class="modal-foot">${opts.footerHtml}</div>` : ''}
    </div>`;
  const close = () => {
    backdrop.remove();
    if (!document.querySelector('.modal-backdrop')) {
      document.body.classList.remove('scroll-locked');
    }
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('[data-close]')?.addEventListener('click', close);
  document.body.classList.add('scroll-locked');
  document.body.appendChild(backdrop);
  if (opts.onMount) opts.onMount(backdrop, close);
  return close;
}

// Reusable Invoice Preview & Print Modal (supports Classic Nepal Pink Bill Pad + 58mm/80mm Thermal, Both Nepali+English / Nepali / English!)
export function openInvoicePreviewModal(invoice: Invoice, settings: ShopSettings, onUpdated?: () => void): void {
  let currentFormat: 'billpad' | 'thermal' = settings.printer.receiptFormat || 'billpad';
  let currentLang: BillPrintLanguage = settings.printer.printLanguage || 'both';
  let invState = invoice;

  openModal({
    title: `Invoice Preview — ${invoice.invoiceNumber}`,
    size: 'lg',
    bodyHtml: `
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:12px;">
        <div class="tabs-bar" style="margin:0;">
          <button type="button" class="tab-btn" data-fmt="billpad">नेपाल बिल प्याड (Bill Pad)</button>
          <button type="button" class="tab-btn" data-fmt="thermal">Thermal (${settings.printer.paperWidth})</button>
        </div>
        <div class="tabs-bar" style="margin:0;">
          <button type="button" class="tab-btn" data-blang="both">नेपाली + English दुवै</button>
          <button type="button" class="tab-btn" data-blang="ne">नेपाली मात्र</button>
          <button type="button" class="tab-btn" data-blang="en">English Only</button>
        </div>
      </div>
      <div id="invoice-preview-host" style="background:#fdf2f8;padding:12px;border-radius:14px;overflow-x:auto;"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-soft" data-pdf>⬇ PDF Download</button>
      <button type="button" class="btn btn-primary" data-print>🖨 Print (${escHtml(settings.printer.connectionType.toUpperCase())})</button>
    `,
    onMount(root) {
      const host = root.querySelector('#invoice-preview-host') as HTMLElement;
      const syncUi = () => {
        root.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((b) => {
          b.classList.toggle('active', b.dataset.fmt === currentFormat);
        });
        root.querySelectorAll<HTMLButtonElement>('[data-blang]').forEach((b) => {
          b.classList.toggle('active', b.dataset.blang === currentLang);
        });
        host.innerHTML = renderInvoiceHtml(invState, settings, currentFormat, currentLang);
      };

      root.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((b) => {
        b.addEventListener('click', () => {
          currentFormat = b.dataset.fmt as 'billpad' | 'thermal';
          syncUi();
        });
      });
      root.querySelectorAll<HTMLButtonElement>('[data-blang]').forEach((b) => {
        b.addEventListener('click', () => {
          currentLang = b.dataset.blang as BillPrintLanguage;
          syncUi();
        });
      });
      root.querySelector('[data-pdf]')?.addEventListener('click', () => {
        exportInvoicePdf(invState, settings);
        showToast('PDF invoice downloaded!', 'ok');
      });
      root.querySelector('[data-print]')?.addEventListener('click', async () => {
        try {
          const msg = await printInvoiceAction(invState, settings);
          invState = { ...invState, printCount: (invState.printCount || 0) + 1, updatedAt: new Date().toISOString() };
          await db.put('invoices', invState);
          await enqueueSyncRecord('invoices', invState.id, invState);
          syncUi();
          if (onUpdated) onUpdated();
          showToast(msg, 'ok');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Print failed', 'err');
        }
      });

      syncUi();
    },
  });
}

// Non-destructive POS Calculator Modal with persistent IndexedDB history
export function openCalculatorModal(lang: Language, defaultVatRate = 13): void {
  let mode: 'standard' | 'discount' | 'vat' = 'standard';
  let expr = '';
  let display = '0';

  openModal({
    title: lang === 'ne' ? 'फार्मेसी क्याल्कुलेटर तथा हिस्ट्री' : 'Pharmacy Calculator & History',
    size: 'md',
    bodyHtml: `
      <div class="grid grid-2">
        <div>
          <div class="tabs-bar">
            <button type="button" class="tab-btn active" data-cmode="standard">${lang === 'ne' ? 'सामान्य' : 'Standard'}</button>
            <button type="button" class="tab-btn" data-cmode="discount">${lang === 'ne' ? 'छुट (%)' : 'Discount'}</button>
            <button type="button" class="tab-btn" data-cmode="vat">VAT</button>
          </div>
          <div class="card-pink" style="text-align:right;margin-bottom:10px;">
            <div id="calc-expr" class="mono" style="font-size:11.5px;min-height:17px;color:#be185d;">&nbsp;</div>
            <div id="calc-disp" class="mono tabular-nums" style="font-size:24px;font-weight:900;">0</div>
          </div>
          <div id="calc-panel-standard">
            <div class="calc-grid">
              <button type="button" class="calc-key op" style="grid-column:span 2;" data-ck="AC">AC</button>
              <button type="button" class="calc-key op" data-ck="BK">⌫</button>
              <button type="button" class="calc-key op" data-ck="CP">Copy</button>
              ${['7','8','9','÷','4','5','6','×','1','2','3','-','0','.','%','+']
                .map((k) => `<button type="button" class="calc-key ${['÷','×','-','+','%'].includes(k) ? 'op' : ''}" data-ck="${k}">${k}</button>`)
                .join('')}
              <button type="button" class="calc-key eq" style="grid-column:span 4;" data-ck="=">= ${lang === 'ne' ? 'हिसाब गर्नुहोस्' : 'Calculate'}</button>
            </div>
          </div>
          <div id="calc-panel-discount" style="display:none;" class="grid">
            <div class="field"><label>Amount (Rs.)</label><input id="cd-amt" type="number" class="input" placeholder="1000" /></div>
            <div class="field"><label>Discount (%)</label><input id="cd-pct" type="number" class="input" placeholder="10" /></div>
            <button type="button" id="cd-run" class="btn btn-primary">${lang === 'ne' ? 'छुट गणना' : 'Calculate Discount'}</button>
          </div>
          <div id="calc-panel-vat" style="display:none;" class="grid">
            <div class="field"><label>Amount (Rs.)</label><input id="cv-amt" type="number" class="input" placeholder="500" /></div>
            <div class="field"><label>VAT Rate (%)</label><input id="cv-rate" type="number" class="input" value="${defaultVatRate || 13}" /></div>
            <div class="grid grid-2">
              <button type="button" id="cv-add" class="btn btn-primary">+ Add VAT</button>
              <button type="button" id="cv-ext" class="btn btn-soft">Extract VAT</button>
            </div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:13px;color:#831843;">${lang === 'ne' ? 'हिसाब हिस्ट्री' : 'History'}</strong>
            <button type="button" id="calc-clear-hist" class="btn btn-danger-soft btn-sm">${lang === 'ne' ? 'खाली गर्नुहोस्' : 'Clear'}</button>
          </div>
          <div id="calc-hist-list" style="flex:1;max-height:330px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;"></div>
        </div>
      </div>
    `,
    onMount(root) {
      const exprEl = root.querySelector('#calc-expr') as HTMLElement;
      const dispEl = root.querySelector('#calc-disp') as HTMLElement;
      const histEl = root.querySelector('#calc-hist-list') as HTMLElement;

      const updateDisp = () => {
        exprEl.textContent = expr || ' ';
        dispEl.textContent = display;
      };

      const loadHistory = async () => {
        const list = (await db.getAll('calculatorHistory')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
        if (!list.length) {
          histEl.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;padding:24px;">No calculations yet</div>`;
          return;
        }
        histEl.innerHTML = list
          .map(
            (h) => `
          <div class="card-pink" style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:8px 10px;">
            <div style="min-width:0;flex:1;">
              <div style="font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(h.expression)}</div>
              <div class="mono" style="font-size:13.5px;font-weight:900;color:#831843;">${escHtml(h.result)}</div>
            </div>
            <button type="button" class="btn btn-outline btn-sm" data-copy="${escHtml(h.result)}">Copy</button>
          </div>`
          )
          .join('');
        histEl.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => {
          b.addEventListener('click', () => {
            navigator.clipboard?.writeText((b.dataset.copy || '').replace(/^Rs\./, '').trim()).catch(() => {});
            showToast(`Copied: ${b.dataset.copy}`, 'ok');
          });
        });
      };

      const saveHist = async (expression: string, result: string, m: CalculatorHistoryItem['mode']) => {
        await db.put('calculatorHistory', {
          id: generateId('calc'),
          expression,
          result,
          mode: m,
          createdAt: new Date().toISOString(),
        });
        await loadHistory();
      };

      root.querySelectorAll<HTMLButtonElement>('[data-cmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mode = btn.dataset.cmode as typeof mode;
          root.querySelectorAll<HTMLButtonElement>('[data-cmode]').forEach((b) => b.classList.toggle('active', b === btn));
          (root.querySelector('#calc-panel-standard') as HTMLElement).style.display = mode === 'standard' ? 'block' : 'none';
          (root.querySelector('#calc-panel-discount') as HTMLElement).style.display = mode === 'discount' ? 'grid' : 'none';
          (root.querySelector('#calc-panel-vat') as HTMLElement).style.display = mode === 'vat' ? 'grid' : 'none';
        });
      });

      root.querySelectorAll<HTMLButtonElement>('[data-ck]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const k = btn.dataset.ck!;
          if (k === 'AC') {
            expr = '';
            display = '0';
            updateDisp();
          } else if (k === 'BK') {
            expr = expr.slice(0, -1);
            display = expr || '0';
            updateDisp();
          } else if (k === 'CP') {
            navigator.clipboard?.writeText(display.replace(/^Rs\./, '').trim()).catch(() => {});
            showToast(`Copied ${display}`, 'ok');
          } else if (k === '=') {
            if (!expr.trim()) return;
            try {
              const san = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/(\d+(\.\d+)?)%/g, '($1/100)');
              if (!/^[0-9+\-*/().\s]+$/.test(san)) throw new Error('Invalid');
              const v = Function(`"use strict"; return (${san});`)();
              if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('NaN');
              const res = String(roundMoney(v));
              const oldExpr = expr;
              display = res;
              expr = res;
              updateDisp();
              await saveHist(oldExpr, res, 'standard');
            } catch {
              display = 'Error';
              updateDisp();
            }
          } else {
            expr += k;
            display = expr;
            updateDisp();
          }
        });
      });

      root.querySelector('#cd-run')?.addEventListener('click', async () => {
        const p = Number((root.querySelector('#cd-amt') as HTMLInputElement).value);
        const d = Number((root.querySelector('#cd-pct') as HTMLInputElement).value);
        if (Number.isNaN(p) || Number.isNaN(d)) return;
        const disc = roundMoney((p * d) / 100);
        const net = roundMoney(p - disc);
        expr = `Rs.${p} - ${d}% (Disc Rs.${disc})`;
        display = `Rs.${net}`;
        updateDisp();
        await saveHist(expr, display, 'discount');
      });

      const runVat = async (add: boolean) => {
        const base = Number((root.querySelector('#cv-amt') as HTMLInputElement).value);
        const r = Number((root.querySelector('#cv-rate') as HTMLInputElement).value);
        if (Number.isNaN(base) || Number.isNaN(r)) return;
        if (add) {
          const vat = roundMoney((base * r) / 100);
          const tot = roundMoney(base + vat);
          expr = `Rs.${base} + ${r}% VAT (VAT Rs.${vat})`;
          display = `Rs.${tot}`;
        } else {
          const taxable = roundMoney(base / (1 + r / 100));
          const vat = roundMoney(base - taxable);
          expr = `Extract ${r}% VAT from Rs.${base} (Taxable Rs.${taxable})`;
          display = `VAT Rs.${vat}`;
        }
        updateDisp();
        await saveHist(expr, display, 'vat');
      };

      root.querySelector('#cv-add')?.addEventListener('click', () => runVat(true));
      root.querySelector('#cv-ext')?.addEventListener('click', () => runVat(false));
      root.querySelector('#calc-clear-hist')?.addEventListener('click', async () => {
        await db.clear('calculatorHistory');
        await loadHistory();
      });

      loadHistory();
    },
  });
}
