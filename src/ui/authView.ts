import {
  appendAuditLog,
  createDefaultShopSettings,
  db,
  enqueueSyncRecord,
  getRoleDefaultPermissions,
} from '../db/database';
import { t } from '../i18n/translations';
import { escHtml } from '../services/receiptRenderer';
import { getDeviceName, pairWithServer, performFullBidirectionalSync } from '../services/syncService';
import type { Language, LoginHistory, ShopSettings, User } from '../types';
import { getTodayDualDate } from '../utils/bsCalendar';
import { generateId, generateSalt, hashSecret, verifySecret } from '../utils/crypto';
import { attachNepaliInput, romanizedToNepali } from '../utils/nepaliTransliterate';
import { showToast } from './helpers';
import { mountDualDatePicker, mountNepalAddressPicker } from './pickers';

export function renderAuthScreen(params: {
  container: HTMLElement;
  mode: 'setup' | 'login';
  settings: ShopSettings;
  users: User[];
  lang: Language;
  onLangChange: (l: Language) => void;
  onAuthenticated: (user: User, updatedSettings?: ShopSettings) => void;
}): void {
  const { container, mode, settings, users, lang, onLangChange, onAuthenticated } = params;
  const today = getTodayDualDate();

  if (mode === 'login') {
    let tab: 'password' | 'pin' = 'password';
    let pinVal = '';

    const paintLogin = () => {
      const shopTitle =
        lang === 'ne' && settings.pharmacyNameNe
          ? settings.pharmacyNameNe
          : settings.pharmacyName || t(lang, 'appName');

      container.innerHTML = `
        <div class="auth-wrap">
          <div class="auth-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
              <span class="date-pill tabular-nums">${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD</span>
              <button type="button" id="auth-lang-btn" class="btn btn-soft btn-sm">${lang === 'ne' ? 'English' : 'नेपाली'}</button>
            </div>
            <div style="text-align:center;margin-bottom:18px;">
              ${
                settings.logoDataUrl
                  ? `<img src="${settings.logoDataUrl}" style="width:64px;height:64px;object-fit:contain;border-radius:16px;border:1px solid #fbcfe8;padding:4px;margin-bottom:8px;" />`
                  : `<div style="width:54px;height:54px;border-radius:16px;background:linear-gradient(135deg,#db2777,#ec4899);color:#fff;font-size:28px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;margin-bottom:8px;">+</div>`
              }
              <h1 style="margin:0;font-size:19px;font-weight:900;color:#500724;">${escHtml(shopTitle)}</h1>
              <div style="font-size:12px;color:#64748b;margin-top:3px;">${escHtml(t(lang, 'loginTitle'))}</div>
            </div>

            <div class="tabs-bar" style="grid-template-columns:1fr 1fr;display:grid;">
              <button type="button" class="tab-btn ${tab === 'password' ? 'active' : ''}" data-lt="password">🔒 ${escHtml(t(lang, 'passwordLogin'))}</button>
              <button type="button" class="tab-btn ${tab === 'pin' ? 'active' : ''}" data-lt="pin">🔢 ${escHtml(t(lang, 'pinLogin'))}</button>
            </div>

            <div id="login-err" style="display:none;margin-bottom:10px;padding:9px 12px;border-radius:12px;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:12px;font-weight:700;"></div>

            <form id="login-form" class="grid">
              ${
                tab === 'password'
                  ? `
                  <div class="field">
                    <label>${escHtml(t(lang, 'username'))}</label>
                    <input type="text" id="l-user" class="input" placeholder="owner / cashier" autocomplete="username" required />
                  </div>
                  <div class="field">
                    <label>${escHtml(t(lang, 'password'))}</label>
                    <input type="password" id="l-pass" class="input" placeholder="••••••••" autocomplete="current-password" required />
                  </div>`
                  : `
                  <div class="field">
                    <label>${escHtml(t(lang, 'pin'))}</label>
                    <input type="password" id="l-pin" inputmode="numeric" maxlength="6" class="input mono" style="text-align:center;font-size:20px!important;letter-spacing:0.45em;" value="${escHtml(pinVal)}" placeholder="••••" />
                  </div>
                  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                    ${['1','2','3','4','5','6','7','8','9','C','0','⌫']
                      .map((k) => `<button type="button" class="calc-key" data-pk="${k}">${k}</button>`)
                      .join('')}
                  </div>`
              }
              <button type="submit" class="btn btn-primary" style="width:100%;padding:12px;">${escHtml(t(lang, 'signIn'))}</button>
            </form>
          </div>
        </div>`;

      container.querySelector('#auth-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
      container.querySelectorAll<HTMLButtonElement>('[data-lt]').forEach((b) => {
        b.addEventListener('click', () => {
          tab = b.dataset.lt as 'password' | 'pin';
          paintLogin();
        });
      });

      const pinInput = container.querySelector('#l-pin') as HTMLInputElement | null;
      if (pinInput) {
        pinInput.addEventListener('input', () => {
          pinVal = pinInput.value.replace(/\D/g, '').slice(0, 6);
          pinInput.value = pinVal;
        });
        container.querySelectorAll<HTMLButtonElement>('[data-pk]').forEach((b) => {
          b.addEventListener('click', () => {
            const k = b.dataset.pk!;
            if (k === 'C') pinVal = '';
            else if (k === '⌫') pinVal = pinVal.slice(0, -1);
            else if (pinVal.length < 6) pinVal += k;
            pinInput.value = pinVal;
          });
        });
      }

      container.querySelector('#login-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = container.querySelector('#login-err') as HTMLElement;
        errBox.style.display = 'none';
        const nowIso = new Date().toISOString();
        let matched: User | null = null;

        if (tab === 'password') {
          const uname = ((container.querySelector('#l-user') as HTMLInputElement)?.value || '').trim().toLowerCase();
          const pass = (container.querySelector('#l-pass') as HTMLInputElement)?.value || '';
          const candidate = users.find((u) => u.username.toLowerCase() === uname);
          if (candidate && candidate.active && (await verifySecret(pass, candidate.passwordSalt, candidate.passwordHash))) {
            matched = candidate;
          } else if (candidate) {
            await db.put('loginHistory', {
              id: generateId('log'),
              userId: candidate.id,
              username: candidate.username,
              fullName: candidate.fullName,
              role: candidate.role,
              method: 'password',
              status: 'failed',
              deviceName: getDeviceName(),
              timestamp: nowIso,
              dateBs: today.bs,
            });
          }
        } else {
          const entered = (pinInput?.value || pinVal).trim();
          for (const u of users.filter((x) => x.active && x.pinHash && x.pinSalt)) {
            if (await verifySecret(entered, u.pinSalt!, u.pinHash!)) {
              matched = u;
              break;
            }
          }
        }

        if (!matched) {
          errBox.textContent =
            tab === 'password'
              ? lang === 'ne'
                ? 'प्रयोगकर्ता नाम वा पासवर्ड गलत छ।'
                : 'Invalid username or password.'
              : lang === 'ne'
              ? 'PIN नम्बर मिलेन।'
              : 'Invalid PIN code.';
          errBox.style.display = 'block';
          return;
        }

        const log: LoginHistory = {
          id: generateId('log'),
          userId: matched.id,
          username: matched.username,
          fullName: matched.fullName,
          role: matched.role,
          method: tab,
          status: 'success',
          deviceName: getDeviceName(),
          timestamp: nowIso,
          dateBs: today.bs,
        };
        await db.put('loginHistory', log);
        await enqueueSyncRecord('loginHistory', log.id, log);
        onAuthenticated(matched);
      });
    };

    paintLogin();
    return;
  }

  // First-Run Setup Wizard
  let setupTab: 'new_shop' | 'join_wifi' = 'new_shop';
  const shopForm: ShopSettings = { ...createDefaultShopSettings(), ...settings };

  const paintSetup = () => {
    container.innerHTML = `
      <div class="auth-wrap">
        <div class="auth-card wide">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;border-bottom:1px solid #fce7f3;padding-bottom:14px;margin-bottom:16px;">
            <div style="display:flex;align-items:center;gap:12px;">
              <div style="width:46px;height:46px;border-radius:14px;background:linear-gradient(135deg,#db2777,#ec4899);color:#fff;font-size:26px;font-weight:900;display:flex;align-items:center;justify-content:center;">+</div>
              <div>
                <h1 style="margin:0;font-size:18px;font-weight:900;color:#500724;">${escHtml(t(lang, 'welcomeSetup'))}</h1>
                <div style="font-size:12px;color:#64748b;">${escHtml(t(lang, 'appSubtitle'))}</div>
              </div>
            </div>
            <button type="button" id="setup-lang-btn" class="btn btn-soft btn-sm">${lang === 'ne' ? 'Switch to English' : 'नेपाली भाषा'}</button>
          </div>

          <div class="tabs-bar" style="display:grid;grid-template-columns:1fr 1fr;">
            <button type="button" class="tab-btn ${setupTab === 'new_shop' ? 'active' : ''}" data-st="new_shop">🏥 ${lang === 'ne' ? 'नयाँ औषधि पसल दर्ता' : 'Register New Pharmacy'}</button>
            <button type="button" class="tab-btn ${setupTab === 'join_wifi' ? 'active' : ''}" data-st="join_wifi">📶 ${lang === 'ne' ? 'Wi-Fi Main Server मा जोड्नुहोस्' : 'Join Existing Wi-Fi Server'}</button>
          </div>

          <div id="setup-err" style="display:none;margin-bottom:12px;padding:10px 12px;border-radius:12px;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:12px;font-weight:700;"></div>

          ${
            setupTab === 'join_wifi'
              ? `
              <form id="join-form" class="card-pink grid">
                <div class="field"><label>Main Server LAN URL</label><input id="j-url" type="url" class="input" placeholder="http://192.168.1.50:8080" required /></div>
                <div class="field"><label>6-Digit Pairing Code</label><input id="j-code" type="text" class="input mono" placeholder="123456" required /></div>
                <button type="submit" class="btn btn-primary">${lang === 'ne' ? 'जोड्नुहोस् र डाटा सिङ्क गर्नुहोस्' : 'Pair & Pull Shop Database'}</button>
              </form>`
              : `
              <form id="setup-form" class="grid" style="gap:14px;">
                <div class="grid grid-3">
                  <div class="field"><label>${lang === 'ne' ? 'पसलको नाम (English) *' : 'Pharmacy Name (English) *'}</label><input id="s-name" class="input" value="${escHtml(shopForm.pharmacyName)}" placeholder="e.g. Himalayan Care Pharmacy" required /></div>
                  <div class="field">
                    <label style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span>${lang === 'ne' ? 'पसलको नाम (नेपाली)' : 'Pharmacy Name (Nepali)'}</span>
                      <button type="button" id="s-auto-ne" class="ne-toggle-pill on" style="cursor:pointer;">अ Auto</button>
                    </label>
                    <input id="s-namene" class="input" value="${escHtml(shopForm.pharmacyNameNe)}" placeholder="${lang === 'ne' ? 'English मा लेख्नुहोस् → नेपाली बन्छ (जस्तै: himalayan pharmacy)' : 'Type in English -> converts to नेपाली (e.g. himalayan pharmacy)'}" />
                  </div>
                  <div class="field"><label>${lang === 'ne' ? 'संचालकको नाम (Owner) *' : 'Owner Name *'}</label><input id="s-owner" class="input" value="${escHtml(shopForm.ownerName)}" placeholder="Full Name" required /></div>
                  <div class="field"><label>PAN Number (9 Digits)</label><input id="s-pan" class="input mono" value="${escHtml(shopForm.panNumber)}" placeholder="609630237" /></div>
                  <div class="field"><label>Registration Number</label><input id="s-reg" class="input" value="${escHtml(shopForm.registrationNumber)}" /></div>
                  <div class="field"><label>DDA / Pharmacy License No.</label><input id="s-lic" class="input" value="${escHtml(shopForm.licenseNumber)}" /></div>
                  <div class="field"><label>Phone Number</label><input id="s-phone" type="tel" class="input" value="${escHtml(shopForm.phone)}" placeholder="98XXXXXXXX" /></div>
                  <div class="field"><label>Email</label><input id="s-email" type="email" class="input" value="${escHtml(shopForm.email)}" placeholder="pharmacy@email.com" /></div>
                  <div class="field"><label>Shop Logo (Optional)</label><input id="s-logo" type="file" accept="image/*" class="input" style="padding:5px;" /></div>
                </div>

                <div class="card-pink">
                  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:14px;">
                    <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;color:#500724;">
                      <input type="checkbox" id="s-vat-on" ${shopForm.vatRegistered ? 'checked' : ''} style="width:16px;height:16px;accent-color:#db2777;" />
                      ${lang === 'ne' ? 'VAT दर्ता भएको पसल (VAT लागू गर्नुहोस्)' : 'VAT Registered Store (Enable VAT Billing)'}
                    </label>
                    <input id="s-vat-no" class="input mono" style="width:180px;display:${shopForm.vatRegistered ? 'block' : 'none'};" value="${escHtml(shopForm.vatNumber)}" placeholder="VAT Number" />
                    <input id="s-vat-rate" type="number" step="0.5" class="input" style="width:110px;display:${shopForm.vatRegistered ? 'block' : 'none'};" value="${shopForm.defaultVatRate || 13}" placeholder="VAT %" />
                  </div>
                </div>

                <div id="setup-nepal-addr"></div>
                <div id="setup-open-date"></div>

                <div class="card-pink">
                  <strong style="display:block;margin-bottom:8px;font-size:13px;color:#831843;">🔐 ${lang === 'ne' ? 'Owner लगइन खाता सिर्जना गर्नुहोस्' : 'Create Owner Login Account'}</strong>
                  <div class="grid grid-3">
                    <div class="field"><label>${escHtml(t(lang, 'username'))} *</label><input id="o-user" class="input" value="owner" required /></div>
                    <div class="field"><label>${escHtml(t(lang, 'password'))} * (min 4)</label><input id="o-pass" type="password" class="input" minlength="4" placeholder="••••••••" required /></div>
                    <div class="field"><label>Quick PIN (4-6 digits, optional)</label><input id="o-pin" type="password" inputmode="numeric" maxlength="6" class="input mono" placeholder="e.g. 1234" /></div>
                  </div>
                </div>

                <button type="submit" class="btn btn-primary" style="width:100%;padding:13px;font-size:14px;">
                  ✓ ${lang === 'ne' ? 'पसल दर्ता पूरा गर्नुहोस् र सिस्टम सुरु गर्नुहोस्' : 'Complete Pharmacy Registration & Start'}
                </button>
              </form>`
          }
        </div>
      </div>`;

    container.querySelector('#setup-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
    container.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => {
      b.addEventListener('click', () => {
        setupTab = b.dataset.st as typeof setupTab;
        paintSetup();
      });
    });

    if (setupTab === 'join_wifi') {
      container.querySelector('#join-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const url = (container.querySelector('#j-url') as HTMLInputElement).value.trim();
        const code = (container.querySelector('#j-code') as HTMLInputElement).value.trim();
        try {
          await pairWithServer({ serverUrl: url, pairingCode: code });
          await performFullBidirectionalSync(url);
          window.location.reload();
        } catch (err) {
          const errEl = container.querySelector('#setup-err') as HTMLElement;
          errEl.textContent = err instanceof Error ? err.message : 'Failed to connect';
          errEl.style.display = 'block';
        }
      });
      return;
    }

    const addrHost = container.querySelector('#setup-nepal-addr') as HTMLElement;
    mountNepalAddressPicker(addrHost, shopForm.address, lang, (nextAddr) => {
      shopForm.address = nextAddr;
    });

    const dateHost = container.querySelector('#setup-open-date') as HTMLElement;
    mountDualDatePicker(
      dateHost,
      lang === 'ne' ? 'पसल खुलेको मिति (Opening Date - BS & AD)' : 'Shop Opening Date (BS & AD)',
      shopForm.openingDateAd,
      lang,
      (ad, bs) => {
        shopForm.openingDateAd = ad;
        shopForm.openingDateBs = bs;
      }
    );

    const vatCb = container.querySelector('#s-vat-on') as HTMLInputElement;
    vatCb.addEventListener('change', () => {
      shopForm.vatRegistered = vatCb.checked;
      (container.querySelector('#s-vat-no') as HTMLElement).style.display = vatCb.checked ? 'block' : 'none';
      (container.querySelector('#s-vat-rate') as HTMLElement).style.display = vatCb.checked ? 'block' : 'none';
    });

    container.querySelector('#s-logo')?.addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        if (typeof r.result === 'string') shopForm.logoDataUrl = r.result;
      };
      r.readAsDataURL(f);
    });

    const nameEnInput = container.querySelector('#s-name') as HTMLInputElement;
    const nameNeInput = container.querySelector('#s-namene') as HTMLInputElement;
    let manualNameNe = Boolean(shopForm.pharmacyNameNe.trim());
    const nameNeCtrl = attachNepaliInput(nameNeInput, {
      defaultEnabled: true,
      lang,
      onValueChange: (val) => {
        shopForm.pharmacyNameNe = val;
      },
    });
    nameNeInput?.addEventListener('input', () => {
      manualNameNe = Boolean(nameNeInput.value.trim());
      shopForm.pharmacyNameNe = nameNeInput.value;
    });
    nameEnInput?.addEventListener('input', () => {
      shopForm.pharmacyName = nameEnInput.value;
      if (!manualNameNe) {
        const autoNe = romanizedToNepali(nameEnInput.value);
        nameNeInput.value = autoNe;
        shopForm.pharmacyNameNe = autoNe;
      }
    });
    container.querySelector('#s-auto-ne')?.addEventListener('click', () => {
      const source = nameEnInput.value.trim() || nameNeInput.value.trim();
      const converted = romanizedToNepali(source);
      nameNeInput.value = converted;
      shopForm.pharmacyNameNe = converted;
      manualNameNe = false;
      nameNeCtrl.setEnabled(true);
    });

    container.querySelector('#setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = container.querySelector('#setup-err') as HTMLElement;
      errEl.style.display = 'none';

      nameNeCtrl.convertNow();
      const name = (container.querySelector('#s-name') as HTMLInputElement).value.trim();
      const nameNe = (container.querySelector('#s-namene') as HTMLInputElement).value.trim() || romanizedToNepali(name);
      const owner = (container.querySelector('#s-owner') as HTMLInputElement).value.trim();
      const uname = (container.querySelector('#o-user') as HTMLInputElement).value.trim().toLowerCase();
      const pass = (container.querySelector('#o-pass') as HTMLInputElement).value;
      const pin = (container.querySelector('#o-pin') as HTMLInputElement).value.trim();

      if (!name || !owner || !uname || pass.length < 4) {
        errEl.textContent = 'Pharmacy Name, Owner Name, Username, and Password (min 4 chars) are required.';
        errEl.style.display = 'block';
        return;
      }
      if (pin && !/^\d{4,6}$/.test(pin)) {
        errEl.textContent = 'PIN must be 4 to 6 digits.';
        errEl.style.display = 'block';
        return;
      }

      const nowIso = new Date().toISOString();
      const passSalt = generateSalt();
      const passHash = await hashSecret(pass, passSalt);
      const pinSalt = pin ? generateSalt() : undefined;
      const pinHash = pin && pinSalt ? await hashSecret(pin, pinSalt) : undefined;

      const ownerUser: User = {
        id: generateId('usr'),
        username: uname,
        fullName: owner,
        phone: (container.querySelector('#s-phone') as HTMLInputElement).value.trim(),
        role: 'owner',
        passwordHash: passHash,
        passwordSalt: passSalt,
        pinHash,
        pinSalt,
        active: true,
        permissions: getRoleDefaultPermissions('owner'),
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      };

      const vatReg = (container.querySelector('#s-vat-on') as HTMLInputElement).checked;
      const finalShop: ShopSettings = {
        ...shopForm,
        id: 'default',
        pharmacyName: name,
        pharmacyNameNe: nameNe,
        ownerName: owner,
        panNumber: (container.querySelector('#s-pan') as HTMLInputElement).value.trim(),
        registrationNumber: (container.querySelector('#s-reg') as HTMLInputElement).value.trim(),
        licenseNumber: (container.querySelector('#s-lic') as HTMLInputElement).value.trim(),
        phone: (container.querySelector('#s-phone') as HTMLInputElement).value.trim(),
        email: (container.querySelector('#s-email') as HTMLInputElement).value.trim(),
        vatRegistered: vatReg,
        vatNumber: vatReg ? (container.querySelector('#s-vat-no') as HTMLInputElement).value.trim() : '',
        defaultVatRate: vatReg ? Number((container.querySelector('#s-vat-rate') as HTMLInputElement).value) || 13 : 0,
        language: lang,
        setupCompleted: true,
        updatedAt: nowIso,
        version: 1,
      };

      const loginLog: LoginHistory = {
        id: generateId('log'),
        userId: ownerUser.id,
        username: ownerUser.username,
        fullName: ownerUser.fullName,
        role: ownerUser.role,
        method: 'password',
        status: 'success',
        deviceName: getDeviceName(),
        timestamp: nowIso,
        dateBs: today.bs,
      };

      await db.atomicWrite([
        { store: 'shopSettings', record: finalShop },
        { store: 'users', record: ownerUser },
        { store: 'loginHistory', record: loginLog },
      ]);
      await enqueueSyncRecord('shopSettings', finalShop.id, finalShop);
      await enqueueSyncRecord('users', ownerUser.id, ownerUser);
      await enqueueSyncRecord('loginHistory', loginLog.id, loginLog);
      await appendAuditLog({
        entityType: 'settings',
        entityId: 'default',
        action: 'SHOP_REGISTERED',
        summary: `Registered pharmacy "${finalShop.pharmacyName}" and Owner "${ownerUser.fullName}"`,
        afterData: { pharmacyName: finalShop.pharmacyName, panNumber: finalShop.panNumber },
        user: ownerUser,
      });

      showToast(lang === 'ne' ? 'पसल दर्ता सफलतापूर्वक सम्पन्न भयो!' : 'Pharmacy registered successfully!', 'ok');
      onAuthenticated(ownerUser, finalShop);
    });
  };

  paintSetup();
}
