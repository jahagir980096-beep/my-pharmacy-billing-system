import { appendAuditLog, db, enqueueSyncRecord, getRoleDefaultPermissions } from '../db/database';
import { connectBluetoothPrinter, escHtml } from '../services/receiptRenderer';
import type { AuditLog, BillPrintLanguage, ShopSettings, User, UserRole } from '../types';
import {
  buildLicenseActivation,
  generateId,
  generateSalt,
  hashSecret,
} from '../utils/crypto';
import {
  activateDeviceLicenseKey,
  buildJahagirWhatsAppUrl,
  evaluateAppLicense,
} from '../utils/licenseService';
import { attachNepaliInput, romanizedToNepali } from '../utils/nepaliTransliterate';
import {
  DEFAULT_PRICE_CODE_CIPHER,
  encodePriceCode,
  formatPriceCodeLegend,
  isValidPriceCodeCipher,
  normalizePriceCodeCipher,
} from '../utils/priceCode';
import { openModal, showToast, type AppContext } from './helpers';
import { mountDualDatePicker, mountNepalAddressPicker } from './pickers';
import { mountUpdatePanel } from './updatePanel';

// 1. SHOP SETTINGS & PRINTER CONFIGURATION
export async function renderSettingsView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const form: ShopSettings = structuredClone(settings);
  const licStatus = await evaluateAppLicense();
  const waUrl = buildJahagirWhatsAppUrl(licStatus.deviceCode, settings.pharmacyName);
  const licExpiryText =
    licStatus.plan === 'unlimited'
      ? lang === 'ne'
        ? 'असीमित (Unlimited Lifetime)'
        : 'Unlimited Lifetime'
      : `${lang === 'ne' ? licStatus.labelNe : licStatus.label} • ${lang === 'ne' ? 'बाँकी:' : 'Days left:'} ${licStatus.daysLeft ?? 0} (${
          licStatus.expiresAt ? new Date(licStatus.expiresAt).toLocaleDateString() : '—'
        })`;

  container.innerHTML = `
    <form id="shop-settings-form" class="grid" style="gap:14px;max-width:1020px;margin:0 auto;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h2 class="section-title" style="font-size:17px;">⚙ ${lang === 'ne' ? 'पसल सेटिङ, कर (PAN/VAT) र प्रिन्टर कन्फिगरेसन' : 'Shop Settings, PAN/VAT & Printer Configuration'}</h2>
          <div style="font-size:12px;color:#64748b;">Nepal Bill Pad, 58mm/80mm Thermal, Bluetooth/USB/LAN, Header/Footer</div>
        </div>
        <button type="submit" class="btn btn-primary">💾 ${lang === 'ne' ? 'सेटिङ सेभ गर्नुहोस्' : 'Save Settings'}</button>
      </div>

      <div id="ss-update-host"></div>

      <div class="card grid" style="gap:12px;">
        <strong style="font-size:13.5px;color:#831843;">1. Pharmacy & Registration Details</strong>
        <div class="grid grid-3">
          <div class="field"><label>Pharmacy Name (English)</label><input id="ss-name" class="input" value="${escHtml(form.pharmacyName)}" required /></div>
          <div class="field">
            <label style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span>फार्मेसीको नाम (नेपाली)</span>
              <button type="button" id="ss-auto-ne" class="ne-toggle-pill on" style="cursor:pointer;">अ Auto</button>
            </label>
            <input id="ss-namene" class="input" value="${escHtml(form.pharmacyNameNe)}" placeholder="English मा लेख्नुहोस् → नेपाली बन्छ" />
          </div>
          <div class="field"><label>Owner Name</label><input id="ss-owner" class="input" value="${escHtml(form.ownerName)}" /></div>
          <div class="field"><label>PAN Number (9 digits)</label><input id="ss-pan" class="input mono" value="${escHtml(form.panNumber)}" /></div>
          <div class="field"><label>Registration Number</label><input id="ss-reg" class="input" value="${escHtml(form.registrationNumber)}" /></div>
          <div class="field"><label>DDA / Pharmacy License No.</label><input id="ss-lic" class="input" value="${escHtml(form.licenseNumber)}" /></div>
          <div class="field"><label>Phone Number</label><input id="ss-phone" class="input" value="${escHtml(form.phone)}" /></div>
          <div class="field"><label>Email</label><input id="ss-email" type="email" class="input" value="${escHtml(form.email)}" /></div>
          <div class="field"><label>Shop Logo</label><input id="ss-logo" type="file" accept="image/*" class="input" style="padding:5px;" /></div>
        </div>

        <div class="card-pink" style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:800;">
            <input type="checkbox" id="ss-vaton" ${form.vatRegistered ? 'checked' : ''} style="accent-color:#db2777;" />
            VAT Registered (Apply VAT on taxable items)
          </label>
          <input id="ss-vatno" class="input mono" style="width:170px;" value="${escHtml(form.vatNumber)}" placeholder="VAT Number" />
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;font-weight:700;">VAT %:<input id="ss-vatrate" type="number" step="0.5" class="input" style="width:80px;padding:5px;" value="${form.defaultVatRate}" /></label>
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;font-weight:700;">Inv Prefix:<input id="ss-pref" class="input mono" style="width:80px;padding:5px;" value="${escHtml(form.invoicePrefix)}" /></label>
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;font-weight:700;">Expiry Alert (Days):<input id="ss-expdays" type="number" class="input" style="width:80px;padding:5px;" value="${form.nearExpiryAlertDays}" /></label>
        </div>

        <div id="ss-addr-host"></div>
        <div id="ss-date-host"></div>
      </div>

      <div class="card grid" style="gap:10px;">
        <strong style="font-size:13.5px;color:#831843;">2. Editable Receipt Header & Footer (नेपाली & English)</strong>
        <div class="grid grid-2">
          <div class="field"><label>Header (English)</label><textarea id="ss-hen" rows="2" class="textarea">${escHtml(form.receiptHeaderEn)}</textarea></div>
          <div class="field"><label>Header (नेपाली)</label><textarea id="ss-hne" rows="2" class="textarea">${escHtml(form.receiptHeaderNe)}</textarea></div>
          <div class="field"><label>Footer (English)</label><textarea id="ss-fen" rows="2" class="textarea">${escHtml(form.receiptFooterEn)}</textarea></div>
          <div class="field"><label>Footer (नेपाली)</label><textarea id="ss-fne" rows="2" class="textarea">${escHtml(form.receiptFooterNe)}</textarea></div>
        </div>
      </div>

      <div class="card grid" style="gap:10px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:13.5px;color:#831843;">3. Bill Format & Thermal Printer (58mm / 80mm / Bluetooth / USB / LAN)</strong>
          <button type="button" id="ss-bt-btn" class="btn btn-soft btn-sm">🔵 Pair Bluetooth Printer</button>
        </div>
        <div class="grid grid-4">
          <div class="field"><label>Default Bill Layout</label>
            <select id="ss-fmt" class="select">
              <option value="billpad" ${form.printer.receiptFormat === 'billpad' ? 'selected' : ''}>Classic Nepal Pink Bill Pad</option>
              <option value="thermal" ${form.printer.receiptFormat === 'thermal' ? 'selected' : ''}>Thermal Receipt (58mm / 80mm)</option>
            </select>
          </div>
          <div class="field"><label>Bill Print Language</label>
            <select id="ss-plang" class="select">
              <option value="both" ${form.printer.printLanguage === 'both' ? 'selected' : ''}>नेपाली + English दुवै (Both)</option>
              <option value="ne" ${form.printer.printLanguage === 'ne' ? 'selected' : ''}>नेपाली मात्र (Nepali Only)</option>
              <option value="en" ${form.printer.printLanguage === 'en' ? 'selected' : ''}>English Only</option>
            </select>
          </div>
          <div class="field"><label>Thermal Paper Width</label>
            <select id="ss-pw" class="select">
              <option value="58mm" ${form.printer.paperWidth === '58mm' ? 'selected' : ''}>58mm Thermal</option>
              <option value="80mm" ${form.printer.paperWidth === '80mm' ? 'selected' : ''}>80mm Thermal</option>
            </select>
          </div>
          <div class="field"><label>Printer Connection</label>
            <select id="ss-conn" class="select">
              <option value="browser" ${form.printer.connectionType === 'browser' ? 'selected' : ''}>System / OS Print</option>
              <option value="bluetooth" ${form.printer.connectionType === 'bluetooth' ? 'selected' : ''}>Android / Web Bluetooth ESC/POS</option>
              <option value="usb" ${form.printer.connectionType === 'usb' ? 'selected' : ''}>USB ESC/POS</option>
              <option value="lan" ${form.printer.connectionType === 'lan' ? 'selected' : ''}>LAN / Wi-Fi TCP 9100</option>
            </select>
          </div>
          <div class="field"><label>Thermal Font Size</label>
            <select id="ss-fs" class="select">
              <option value="small" ${form.printer.fontSize === 'small' ? 'selected' : ''}>Small</option>
              <option value="normal" ${form.printer.fontSize === 'normal' ? 'selected' : ''}>Normal (Locked)</option>
              <option value="large" ${form.printer.fontSize === 'large' ? 'selected' : ''}>Large</option>
            </select>
          </div>
          <div class="field"><label>Margin (mm)</label><input id="ss-mg" type="number" min="0" max="8" class="input" value="${form.printer.marginMm}" /></div>
          <div class="field"><label>LAN Printer IP</label><input id="ss-lanip" class="input mono" value="${escHtml(form.printer.lanIp)}" /></div>
          <div class="field"><label>LAN Port</label><input id="ss-lanport" type="number" class="input mono" value="${form.printer.lanPort}" /></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:16px;font-size:12px;font-weight:700;padding-top:4px;">
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="ss-autopr" ${form.printer.autoPrint ? 'checked' : ''} style="accent-color:#db2777;" /> Auto Print on Save</label>
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="ss-shlogo" ${form.printer.showLogo ? 'checked' : ''} style="accent-color:#db2777;" /> Show Logo on Bill</label>
          <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="ss-shbat" ${form.printer.showBatchExpiry ? 'checked' : ''} style="accent-color:#db2777;" /> Show Batch & Expiry on Bill</label>
        </div>
      </div>

      <div class="card grid" style="gap:10px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:13.5px;color:#831843;">4. 🔑 Secret Cost Price Code (बारकोड गुप्त प्राइस कोड — 10 अक्षर)</strong>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;">
            <input type="checkbox" id="ss-show-pcode" ${form.showPriceCodeOnLabel !== false ? 'checked' : ''} style="accent-color:#db2777;" />
            Show Price Code on Barcode Label
          </label>
        </div>
        <div style="font-size:11.5px;color:#64748b;line-height:1.45;">
          ग्राहक को बारकोड पर सिर्फ <strong>Selling Price</strong> दिखेगा — Cost की जगह आपका यह <strong>10-अक्षर वाला गुप्त कोड</strong> छपेगा। (उदाहरण: <code>ABCDEFGHIJ</code> या <code>BLACKHORSE</code>)
        </div>
        <div class="grid grid-2" style="gap:10px;align-items:center;">
          <div class="field">
            <label>10-Letter Code (Digits 1 2 3 4 5 6 7 8 9 0)</label>
            <input id="ss-pricecode" class="input mono" maxlength="10" style="text-transform:uppercase;font-weight:900;letter-spacing:2px;font-size:15px!important;" value="${escHtml(normalizePriceCodeCipher(form.priceCodeCipher || DEFAULT_PRICE_CODE_CIPHER))}" placeholder="ABCDEFGHIJ" />
          </div>
          <div class="card-pink" style="padding:8px 12px;font-size:11.5px;">
            <div id="ss-pcode-legend" class="mono" style="font-weight:800;color:#831843;">${escHtml(formatPriceCodeLegend(form.priceCodeCipher))}</div>
            <div id="ss-pcode-sample" style="color:#475569;margin-top:4px;font-weight:700;">Sample: Cost Rs.125 → <strong class="mono">${escHtml(encodePriceCode(125, form.priceCodeCipher))}</strong> • Cost Rs.450 → <strong class="mono">${escHtml(encodePriceCode(450, form.priceCodeCipher))}</strong></div>
          </div>
        </div>
      </div>

      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <strong style="font-size:14px;color:#831843;">ℹ️ ${lang === 'ne' ? 'लाइसेंस र एपको बारेमा (License & About)' : 'License & About'}</strong>
          <div style="font-size:13px;color:#334155;margin-top:4px;">
            ${lang === 'ne' ? 'बनाउने:' : 'Created by'} <strong>Jahagir</strong> • <a href="tel:+9779800961009" class="mono" style="color:#db2777;font-weight:700;text-decoration:none;">+9779800961009</a>
          </div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">
            🔐 ${lang === 'ne' ? 'लाइसेंस:' : 'License:'} <strong style="color:${licStatus.expired ? '#be123c' : licStatus.plan === 'free_trial' ? '#b45309' : '#15803d'};">${escHtml(licExpiryText)}</strong>
          </div>
          <div style="font-size:12px;color:#64748b;margin-top:3px;">
            📱 ${lang === 'ne' ? 'डिभाइस कोड (1 Key = 1 Device):' : 'Device Code (1 Key = 1 Device):'}
            <strong class="mono" style="color:#be185d;background:#fdf2f8;padding:2px 7px;border-radius:6px;border:1px solid #fbcfe8;">${escHtml(licStatus.deviceCode)}</strong>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <button type="button" id="ss-copy-devcode" class="btn btn-soft btn-sm">📋 ${lang === 'ne' ? 'कोड कपी' : 'Copy Code'}</button>
          <a href="${escHtml(waUrl)}" target="_blank" rel="noopener" class="btn btn-success btn-sm" style="text-decoration:none;">💬 WhatsApp</a>
          <button type="button" id="ss-renew-lic" class="btn btn-primary btn-sm">🔑 ${lang === 'ne' ? 'Activate / Upgrade Key' : 'Activate / Upgrade Key'}</button>
        </div>
      </div>
    </form>`;

  mountNepalAddressPicker(container.querySelector('#ss-addr-host') as HTMLElement, form.address, lang, (a) => {
    form.address = a;
  });
  mountDualDatePicker(
    container.querySelector('#ss-date-host') as HTMLElement,
    lang === 'ne' ? 'पसल खुलेको मिति (Opening Date)' : 'Shop Opening Date (BS & AD)',
    form.openingDateAd,
    lang,
    (ad, bs) => {
      form.openingDateAd = ad;
      form.openingDateBs = bs;
    }
  );

  const settingsUpdateHost = container.querySelector<HTMLElement>('#ss-update-host');
  if (settingsUpdateHost) {
    mountUpdatePanel(settingsUpdateHost, lang, {
      title: lang === 'ne' ? '४. एप अपडेट' : '4. App Updates',
      showDescription: true,
    });
  }

  container.querySelector('#ss-copy-devcode')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(licStatus.deviceCode).catch(() => {});
    showToast(`Copied Device Code: ${licStatus.deviceCode}`, 'ok');
  });

  container.querySelector('#ss-renew-lic')?.addEventListener('click', () => {
    openModal({
      title: lang === 'ne' ? '🔐 डिभाइस लाइसेंस सक्रिय / अपग्रेड' : '🔐 Activate / Upgrade Device License',
      size: 'sm',
      bodyHtml: `
        <form id="lic-modal-form" class="grid" style="gap:10px;">
          <div style="font-size:12px;color:#475569;">${escHtml(licExpiryText)}</div>
          <div class="card-pink" style="text-align:center;padding:8px 10px;">
            <div style="font-size:10.5px;font-weight:800;color:#831843;">${lang === 'ne' ? 'यो डिभाइसको कोड' : 'This Device Code'}</div>
            <div class="mono" style="font-size:17px;font-weight:900;color:#be185d;">${escHtml(licStatus.deviceCode)}</div>
          </div>
          <div id="lic-modal-err" style="display:none;padding:8px 10px;border-radius:10px;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:11.5px;font-weight:700;"></div>
          <div class="field">
            <label>${lang === 'ne' ? 'Activation Key (1 Month / 1 Year / Unlimited)' : 'Activation Key (1 Month / 1 Year / Unlimited)'}</label>
            <textarea id="lic-modal-key" rows="3" class="textarea mono" style="font-size:12px!important;" autocomplete="off" placeholder="MPBS-1Y-..." required></textarea>
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;">✓ ${lang === 'ne' ? 'सक्रिय गर्नुहोस्' : 'Activate Key'}</button>
        </form>`,
      onMount(root, close) {
        root.querySelector('#lic-modal-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const errBox = root.querySelector('#lic-modal-err') as HTMLElement;
          errBox.style.display = 'none';
          const rawKey = (root.querySelector('#lic-modal-key') as HTMLTextAreaElement).value;
          const result = await activateDeviceLicenseKey(rawKey);
          if (!result.ok) {
            errBox.textContent = result.error;
            errBox.style.display = 'block';
            return;
          }
          const nowIso = new Date().toISOString();
          const current = (await db.get('shopSettings', 'default')) || settings;
          const updated: ShopSettings = {
            ...current,
            ...buildLicenseActivation(result.matched.plan, nowIso, {
              deviceCode: licStatus.deviceCode,
              licenseKey: rawKey.trim().replace(/\s+/g, ''),
              expiresAtOverride: result.matched.expiresAt,
            }),
            updatedAt: nowIso,
            version: (current.version || 1) + 1,
          };
          await db.put('shopSettings', updated);
          await enqueueSyncRecord('shopSettings', updated.id, updated);
          await appendAuditLog({
            entityType: 'settings',
            entityId: 'default',
            action: 'LICENSE_ACTIVATED',
            summary: `Activated device-locked ${result.matched.label} for ${licStatus.deviceCode}`,
            user,
          });
          await ctx.refreshSettings();
          close();
          showToast(`${result.matched.label} activated for this device!`, 'ok');
          await renderSettingsView(container, ctx);
        });
      },
    });
  });

  container.querySelector('#ss-logo')?.addEventListener('change', (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      if (typeof r.result === 'string') form.logoDataUrl = r.result;
    };
    r.readAsDataURL(f);
  });

  container.querySelector('#ss-bt-btn')?.addEventListener('click', async () => {
    try {
      const name = await connectBluetoothPrinter();
      form.printer.bluetoothDeviceName = name;
      (container.querySelector('#ss-conn') as HTMLSelectElement).value = 'bluetooth';
      showToast(`Connected Bluetooth Printer: ${name}`, 'ok');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bluetooth connection failed', 'err');
    }
  });

  const ssNameEn = container.querySelector('#ss-name') as HTMLInputElement;
  const ssNameNe = container.querySelector('#ss-namene') as HTMLInputElement;
  const ssHne = container.querySelector('#ss-hne') as HTMLTextAreaElement;
  const ssFne = container.querySelector('#ss-fne') as HTMLTextAreaElement;
  let ssManualNameNe = Boolean(form.pharmacyNameNe.trim());

  const ssNameNeCtrl = attachNepaliInput(ssNameNe, { defaultEnabled: true, lang });
  const ssHneCtrl = attachNepaliInput(ssHne, { defaultEnabled: true, lang });
  const ssFneCtrl = attachNepaliInput(ssFne, { defaultEnabled: true, lang });

  ssNameNe?.addEventListener('input', () => {
    ssManualNameNe = Boolean(ssNameNe.value.trim());
  });
  ssNameEn?.addEventListener('input', () => {
    if (!ssManualNameNe) {
      ssNameNe.value = romanizedToNepali(ssNameEn.value);
    }
  });
  container.querySelector('#ss-auto-ne')?.addEventListener('click', () => {
    const src = ssNameEn.value.trim() || ssNameNe.value.trim();
    ssNameNe.value = romanizedToNepali(src);
    ssManualNameNe = false;
    ssNameNeCtrl.setEnabled(true);
  });

  const pcodeInp = container.querySelector('#ss-pricecode') as HTMLInputElement | null;
  const pcodeLegend = container.querySelector('#ss-pcode-legend') as HTMLElement | null;
  const pcodeSample = container.querySelector('#ss-pcode-sample') as HTMLElement | null;
  pcodeInp?.addEventListener('input', () => {
    const clean = pcodeInp.value.toUpperCase().replace(/[^A-Z0-9!@#$%&*]/g, '').slice(0, 10);
    pcodeInp.value = clean;
    if (isValidPriceCodeCipher(clean)) {
      if (pcodeLegend) pcodeLegend.textContent = formatPriceCodeLegend(clean);
      if (pcodeSample) {
        pcodeSample.innerHTML = `Sample: Cost Rs.125 → <strong class="mono">${escHtml(encodePriceCode(125, clean))}</strong> • Cost Rs.450 → <strong class="mono">${escHtml(encodePriceCode(450, clean))}</strong>`;
      }
    }
  });

  container.querySelector('#shop-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    ssNameNeCtrl.convertNow();
    ssHneCtrl.convertNow();
    ssFneCtrl.convertNow();
    const vatReg = (container.querySelector('#ss-vaton') as HTMLInputElement).checked;
    const enNameVal = (container.querySelector('#ss-name') as HTMLInputElement).value.trim();
    const updated: ShopSettings = {
      ...form,
      id: 'default',
      pharmacyName: enNameVal,
      pharmacyNameNe: (container.querySelector('#ss-namene') as HTMLInputElement).value.trim() || romanizedToNepali(enNameVal),
      ownerName: (container.querySelector('#ss-owner') as HTMLInputElement).value.trim(),
      panNumber: (container.querySelector('#ss-pan') as HTMLInputElement).value.trim(),
      registrationNumber: (container.querySelector('#ss-reg') as HTMLInputElement).value.trim(),
      licenseNumber: (container.querySelector('#ss-lic') as HTMLInputElement).value.trim(),
      phone: (container.querySelector('#ss-phone') as HTMLInputElement).value.trim(),
      email: (container.querySelector('#ss-email') as HTMLInputElement).value.trim(),
      vatRegistered: vatReg,
      vatNumber: vatReg ? (container.querySelector('#ss-vatno') as HTMLInputElement).value.trim() : '',
      defaultVatRate: vatReg ? Number((container.querySelector('#ss-vatrate') as HTMLInputElement).value) || 13 : 0,
      invoicePrefix: (container.querySelector('#ss-pref') as HTMLInputElement).value.trim().toUpperCase() || 'INV',
      nearExpiryAlertDays: Number((container.querySelector('#ss-expdays') as HTMLInputElement).value) || 90,
      receiptHeaderEn: (container.querySelector('#ss-hen') as HTMLTextAreaElement).value,
      receiptHeaderNe: (container.querySelector('#ss-hne') as HTMLTextAreaElement).value,
      receiptFooterEn: (container.querySelector('#ss-fen') as HTMLTextAreaElement).value,
      receiptFooterNe: (container.querySelector('#ss-fne') as HTMLTextAreaElement).value,
      printer: {
        ...form.printer,
        receiptFormat: (container.querySelector('#ss-fmt') as HTMLSelectElement).value as 'billpad' | 'thermal',
        printLanguage: (container.querySelector('#ss-plang') as HTMLSelectElement).value as BillPrintLanguage,
        paperWidth: (container.querySelector('#ss-pw') as HTMLSelectElement).value as '58mm' | '80mm',
        connectionType: (container.querySelector('#ss-conn') as HTMLSelectElement).value as ShopSettings['printer']['connectionType'],
        fontSize: (container.querySelector('#ss-fs') as HTMLSelectElement).value as 'small' | 'normal' | 'large',
        marginMm: Number((container.querySelector('#ss-mg') as HTMLInputElement).value) || 2,
        lanIp: (container.querySelector('#ss-lanip') as HTMLInputElement).value.trim(),
        lanPort: Number((container.querySelector('#ss-lanport') as HTMLInputElement).value) || 9100,
        autoPrint: (container.querySelector('#ss-autopr') as HTMLInputElement).checked,
        showLogo: (container.querySelector('#ss-shlogo') as HTMLInputElement).checked,
        showBatchExpiry: (container.querySelector('#ss-shbat') as HTMLInputElement).checked,
      },
      priceCodeCipher: (() => {
        const raw = (container.querySelector('#ss-pricecode') as HTMLInputElement | null)?.value || '';
        return isValidPriceCodeCipher(raw) ? raw.toUpperCase() : normalizePriceCodeCipher(form.priceCodeCipher);
      })(),
      showPriceCodeOnLabel: (container.querySelector('#ss-show-pcode') as HTMLInputElement | null)?.checked ?? true,
      updatedAt: new Date().toISOString(),
      version: (settings.version || 1) + 1,
    };

    await db.put('shopSettings', updated);
    await enqueueSyncRecord('shopSettings', updated.id, updated);
    await appendAuditLog({
      entityType: 'settings',
      entityId: 'default',
      action: 'UPDATE_SHOP_SETTINGS',
      summary: `Updated shop & printer settings (${updated.pharmacyName})`,
      user,
    });
    await ctx.refreshSettings();
    showToast(lang === 'ne' ? 'पसल सेटिङ सेभ भयो!' : 'Shop settings saved!', 'ok');
  });
}

// 2. USERS, ROLES & LOGIN HISTORY
export async function renderUsersView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, user } = ctx;

  const paint = async () => {
    const [users, history] = await Promise.all([db.getAll('users'), db.getAll('loginHistory')]);
    history.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    container.innerHTML = `
      <div class="grid" style="gap:14px;">
        <div class="grid grid-2">
          ${
            user.permissions.manageUsers
              ? `
              <form id="add-usr-form" class="card grid" style="gap:10px;">
                <h3 class="section-title">👤 ${lang === 'ne' ? 'नयाँ प्रयोगकर्ता थप्नुहोस् (Admin/Cashier/Staff)' : 'Add User (Admin / Cashier / Staff)'}</h3>
                <div class="grid grid-2">
                  <div class="field"><label>Full Name *</label><input id="nu-name" class="input" required /></div>
                  <div class="field"><label>Username *</label><input id="nu-user" class="input" required /></div>
                  <div class="field"><label>Role</label><select id="nu-role" class="select"><option value="admin">Admin</option><option value="cashier">Cashier</option><option value="staff">Staff</option></select></div>
                  <div class="field"><label>Password * (min 4)</label><input id="nu-pass" type="password" minlength="4" class="input" required /></div>
                  <div class="field"><label>Quick PIN (4-6 digits)</label><input id="nu-pin" type="password" inputmode="numeric" maxlength="6" class="input mono" /></div>
                  <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn-primary">Create User</button></div>
                </div>
              </form>`
              : ''
          }

          <form id="own-cred-form" class="card grid" style="gap:10px;">
            <h3 class="section-title">🔑 ${lang === 'ne' ? 'आफ्नो पासवर्ड / PIN परिवर्तन' : 'Change My Password / Quick PIN'}</h3>
            <div class="grid grid-2">
              <div class="field"><label>New Password</label><input id="oc-pass" type="password" class="input" placeholder="Min 4 chars" /></div>
              <div class="field"><label>New Quick PIN (4-6 digits)</label><input id="oc-pin" type="password" inputmode="numeric" maxlength="6" class="input mono" placeholder="e.g. 1234" /></div>
            </div>
            <div><button type="submit" class="btn btn-primary">Update My Password / PIN</button></div>
          </form>
        </div>

        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">Registered Users & Role Permissions</h3>
          <table class="data-table">
            <thead><tr><th>Full Name</th><th>Username</th><th>Role</th><th>PIN</th><th>Status</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody>
              ${users
                .map(
                  (u) => `<tr>
                    <td><strong>${escHtml(u.fullName)}</strong></td>
                    <td class="mono" style="color:#be185d;">${escHtml(u.username)}</td>
                    <td style="text-transform:uppercase;font-weight:800;">${escHtml(u.role)}</td>
                    <td>${u.pinHash ? 'Set ✓' : '—'}</td>
                    <td><span class="badge ${u.active ? 'badge-green' : 'badge-red'}">${u.active ? 'ACTIVE' : 'DISABLED'}</span></td>
                    <td style="text-align:right;">
                      ${
                        user.permissions.manageUsers && u.id !== user.id
                          ? `<button type="button" class="btn btn-outline btn-sm" data-tog="${u.id}">${u.active ? 'Disable' : 'Enable'}</button>`
                          : '—'
                      }
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="card table-wrap">
          <h3 class="section-title" style="margin-bottom:8px;">Login History</h3>
          <table class="data-table">
            <thead><tr><th>User</th><th>Role</th><th>Method</th><th>Device</th><th>BS Date / Time</th><th>Status</th></tr></thead>
            <tbody>
              ${history
                .slice(0, 40)
                .map(
                  (h) => `<tr>
                    <td><strong>${escHtml(h.fullName)}</strong> (${escHtml(h.username)})</td>
                    <td style="text-transform:uppercase;">${escHtml(h.role)}</td>
                    <td style="text-transform:uppercase;">${escHtml(h.method)}</td>
                    <td>${escHtml(h.deviceName)}</td>
                    <td class="tabular-nums">${escHtml(h.dateBs)} BS • ${escHtml(new Date(h.timestamp).toLocaleTimeString())}</td>
                    <td><span class="badge ${h.status === 'success' ? 'badge-green' : 'badge-red'}">${escHtml(h.status.toUpperCase())}</span></td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    container.querySelector('#add-usr-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fullName = (container.querySelector('#nu-name') as HTMLInputElement).value.trim();
      const username = (container.querySelector('#nu-user') as HTMLInputElement).value.trim().toLowerCase();
      const role = (container.querySelector('#nu-role') as HTMLSelectElement).value as UserRole;
      const password = (container.querySelector('#nu-pass') as HTMLInputElement).value;
      const pin = (container.querySelector('#nu-pin') as HTMLInputElement).value.trim();
      if (users.some((x) => x.username.toLowerCase() === username)) {
        showToast('Username already exists', 'err');
        return;
      }
      if (pin && !/^\d{4,6}$/.test(pin)) {
        showToast('PIN must be 4-6 digits', 'err');
        return;
      }
      const nowIso = new Date().toISOString();
      const passSalt = generateSalt();
      const passHash = await hashSecret(password, passSalt);
      const pinSalt = pin ? generateSalt() : undefined;
      const pinHash = pin && pinSalt ? await hashSecret(pin, pinSalt) : undefined;
      const newUser: User = {
        id: generateId('usr'),
        username,
        fullName,
        role,
        passwordHash: passHash,
        passwordSalt: passSalt,
        pinHash,
        pinSalt,
        active: true,
        permissions: getRoleDefaultPermissions(role),
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };
      await db.put('users', newUser);
      await enqueueSyncRecord('users', newUser.id, newUser);
      await appendAuditLog({
        entityType: 'user',
        entityId: newUser.id,
        action: 'CREATE_USER',
        summary: `Created ${role} "${username}" (${fullName})`,
        user,
      });
      showToast(`User "${username}" created!`, 'ok');
      await paint();
    });

    container.querySelector('#own-cred-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = (container.querySelector('#oc-pass') as HTMLInputElement).value;
      const pin = (container.querySelector('#oc-pin') as HTMLInputElement).value.trim();
      if (!pass && !pin) return showToast('Enter new password or PIN', 'err');
      if (pin && !/^\d{4,6}$/.test(pin)) return showToast('PIN must be 4-6 digits', 'err');
      const existing = await db.get('users', user.id);
      if (!existing) return;
      const next: User = { ...existing, updatedAt: new Date().toISOString(), version: (existing.version || 1) + 1 };
      if (pass) {
        if (pass.length < 4) return showToast('Password min 4 chars', 'err');
        next.passwordSalt = generateSalt();
        next.passwordHash = await hashSecret(pass, next.passwordSalt);
      }
      if (pin) {
        next.pinSalt = generateSalt();
        next.pinHash = await hashSecret(pin, next.pinSalt);
      }
      await db.put('users', next);
      await enqueueSyncRecord('users', next.id, next);
      await appendAuditLog({
        entityType: 'user',
        entityId: next.id,
        action: 'CHANGE_PASSWORD_PIN',
        summary: `Updated credentials for ${next.username}`,
        user,
      });
      showToast('Password / PIN updated!', 'ok');
      await paint();
    });

    container.querySelectorAll<HTMLButtonElement>('[data-tog]').forEach((b) => {
      b.addEventListener('click', async () => {
        const u = users.find((x) => x.id === b.dataset.tog);
        if (!u) return;
        const next: User = { ...u, active: !u.active, updatedAt: new Date().toISOString(), version: (u.version || 1) + 1 };
        await db.put('users', next);
        await enqueueSyncRecord('users', next.id, next);
        await appendAuditLog({
          entityType: 'user',
          entityId: next.id,
          action: next.active ? 'ENABLE_USER' : 'DISABLE_USER',
          summary: `${next.active ? 'Enabled' : 'Disabled'} user ${next.username}`,
          user,
        });
        showToast('User status updated', 'ok');
        await paint();
      });
    });
  };

  await paint();
}

// 3. IMMUTABLE AUDIT LOG (Read-Only — Never Deletable!)
export async function renderAuditLogView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang } = ctx;
  const logs: AuditLog[] = (await db.getAll('auditLogs')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let search = '';

  container.innerHTML = `
    <div class="grid" style="gap:12px;">
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:12px 14px;">
        <div>
          <h3 class="section-title">🛡 ${lang === 'ne' ? 'अपरिवर्तनीय अडिट लग (Immutable Audit History)' : 'Immutable Audit History (Read-Only)'}</h3>
          <div style="font-size:11.5px;color:#64748b;">Every sale, bill edit, return, cancel, purchase, stock change, user action, and backup is permanently recorded and cannot be deleted.</div>
        </div>
        <input id="aud-q" class="input" style="max-width:260px;" placeholder="🔍 Filter action, user, summary..." />
      </div>
      <div class="card table-wrap" id="aud-host"></div>
    </div>`;

  const host = container.querySelector('#aud-host') as HTMLElement;
  const paintRows = () => {
    const q = search.trim().toLowerCase();
    const list = logs.filter(
      (l) =>
        !q ||
        l.action.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        l.userName.toLowerCase().includes(q) ||
        l.entityType.toLowerCase().includes(q)
    );
    host.innerHTML = `
      <table class="data-table">
        <thead><tr><th>BS Date / Time</th><th>Action</th><th>Entity</th><th>Summary</th><th>User</th><th style="text-align:right;">Details</th></tr></thead>
        <tbody>
          ${
            list.length === 0
              ? `<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:24px;">No audit records yet</td></tr>`
              : list
                  .slice(0, 120)
                  .map(
                    (l) => `<tr>
                      <td class="tabular-nums">${escHtml(l.dateBs)} BS<div style="font-size:10.5px;color:#64748b;">${escHtml(new Date(l.createdAt).toLocaleTimeString())}</div></td>
                      <td><span class="badge badge-pink">${escHtml(l.action)}</span></td>
                      <td style="text-transform:uppercase;font-size:11px;font-weight:700;">${escHtml(l.entityType)}</td>
                      <td>${escHtml(l.summary)}</td>
                      <td><strong>${escHtml(l.userName)}</strong> (${escHtml(l.userRole)})</td>
                      <td style="text-align:right;">${
                        l.beforeData || l.afterData
                          ? `<button type="button" class="btn btn-soft btn-sm" data-view="${l.id}">Diff</button>`
                          : '—'
                      }</td>
                    </tr>`
                  )
                  .join('')
          }
        </tbody>
      </table>`;

    host.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
      b.addEventListener('click', () => {
        const log = logs.find((x) => x.id === b.dataset.view);
        if (!log) return;
        openModal({
          title: `Audit Record — ${log.action} (${log.dateBs} BS)`,
          size: 'lg',
          bodyHtml: `
            <div class="grid grid-2">
              <div><strong style="font-size:12px;">Before Snapshot</strong><pre class="card-pink mono" style="font-size:11px;overflow:auto;max-height:360px;white-space:pre-wrap;">${escHtml(log.beforeData || '—')}</pre></div>
              <div><strong style="font-size:12px;">After Snapshot</strong><pre class="card-pink mono" style="font-size:11px;overflow:auto;max-height:360px;white-space:pre-wrap;">${escHtml(log.afterData || '—')}</pre></div>
            </div>`,
        });
      });
    });
  };

  container.querySelector('#aud-q')?.addEventListener('input', (e) => {
    search = (e.target as HTMLInputElement).value;
    paintRows();
  });
  paintRows();
}
