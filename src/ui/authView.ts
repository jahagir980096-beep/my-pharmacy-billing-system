import {
  appendAuditLog,
  createDefaultShopSettings,
  db,
  enqueueSyncRecord,
  getRoleDefaultPermissions,
} from '../db/database';
import { t } from '../i18n/translations';
import { openBarcodeScannerModal } from '../services/barcodeScanner';
import { escHtml } from '../services/receiptRenderer';
import {
  getDeviceName,
  pairWithServer,
  parseSyncQrData,
  performFullBidirectionalSync,
} from '../services/syncService';
import type { Language, LoginHistory, ShopSettings, User } from '../types';
import { getTodayDualDate } from '../utils/bsCalendar';
import {
  buildLicenseActivation,
  generateId,
  generateSalt,
  hashSecret,
  verifySecret,
} from '../utils/crypto';
import {
  activateDeviceLicenseKey,
  buildJahagirWhatsAppUrl,
  evaluateAppLicense,
  getOrInitDeviceLicense,
} from '../utils/licenseService';
import { showToast } from './helpers';
import { mountUpdatePanel } from './updatePanel';
import {
  ALL_BACKUP_DATASET_KEYS,
  inspectBackupBytes,
  restoreSelectedDatasets,
  unlockBackupFile,
  type InspectedBackupFile,
} from '../services/zipAndExcel';

export function renderAuthScreen(params: {
  container: HTMLElement;
  mode: 'setup' | 'login' | 'expired';
  settings: ShopSettings;
  users: User[];
  lang: Language;
  onLangChange: (l: Language) => void;
  onAuthenticated: (user: User, updatedSettings?: ShopSettings) => void;
  onLicenseRenewed?: (updatedSettings: ShopSettings) => void;
  onGuestPreview?: () => void;
}): void {
  const { container, mode, settings, users, lang, onLangChange, onAuthenticated, onLicenseRenewed, onGuestPreview } = params;
  const today = getTodayDualDate();

  if (mode === 'expired') {
    const shopTitle =
      lang === 'ne' && settings.pharmacyNameNe
        ? settings.pharmacyNameNe
        : settings.pharmacyName || t(lang, 'appName');

    void evaluateAppLicense().then((status) => {
      const expiryLabel = status.expiresAt ? new Date(status.expiresAt).toLocaleDateString() : '—';
      const isTrial = status.plan === 'free_trial';
      const waUrl = buildJahagirWhatsAppUrl(status.deviceCode, settings.pharmacyName);
      const heading = status.clockTampered
        ? lang === 'ne'
          ? 'डिभाइसको मिति/समय गलत छ'
          : 'Device Date/Time Rolled Back'
        : isTrial
        ? lang === 'ne'
          ? '१ महिनाको फ्री ट्रायल सकियो'
          : '1-Month Free Trial Ended'
        : lang === 'ne'
        ? 'लाइसेंस म्याद सकियो'
        : 'License Expired';

      container.innerHTML = `
      <div class="auth-wrap">
        <div class="auth-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <span class="date-pill tabular-nums">${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD</span>
            <button type="button" id="exp-lang-btn" class="btn btn-soft btn-sm">${lang === 'ne' ? 'English' : 'नेपाली'}</button>
          </div>
          <div style="text-align:center;margin-bottom:14px;">
            <div style="width:54px;height:54px;border-radius:16px;background:#fff1f2;border:2px solid #fecdd3;color:#be123c;font-size:26px;display:inline-flex;align-items:center;justify-content:center;margin-bottom:8px;">${status.clockTampered ? '⏱' : '⏳'}</div>
            <h1 style="margin:0;font-size:19px;font-weight:900;color:#881337;">${escHtml(heading)}</h1>
            <div style="font-size:12.5px;color:#475569;margin-top:4px;font-weight:700;">${escHtml(shopTitle)}</div>
            <div style="font-size:11.5px;color:#64748b;margin-top:4px;">
              ${
                status.clockTampered
                  ? lang === 'ne'
                    ? 'कृपया मोबाइल/कम्प्युटरको सही मिति र समय मिलाएर एप फेरि खोल्नुहोस्।'
                    : 'Please restore the correct date and time on this device, then reload the app.'
                  : `${escHtml(lang === 'ne' ? status.labelNe : status.label)} • ${lang === 'ne' ? 'म्याद सकिएको मिति:' : 'Ended on:'} <strong>${escHtml(expiryLabel)}</strong>`
              }
            </div>
          </div>

          <div class="card-pink" style="margin-bottom:12px;text-align:center;">
            <div style="font-size:11px;font-weight:800;color:#831843;text-transform:uppercase;letter-spacing:0.4px;">
              ${lang === 'ne' ? 'यो डिभाइसको युनिक कोड (Device Code)' : 'This Device Code (1 Key = 1 Device)'}
            </div>
            <div class="mono" style="font-size:20px;font-weight:900;color:#be185d;letter-spacing:1.2px;margin:5px 0;">
              ${escHtml(status.deviceCode)}
            </div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:6px;">
              <button type="button" id="exp-copy-code" class="btn btn-outline btn-sm">📋 ${lang === 'ne' ? 'कोड कपी गर्नुहोस्' : 'Copy Device Code'}</button>
              <a href="${escHtml(waUrl)}" target="_blank" rel="noopener" class="btn btn-success btn-sm" style="text-decoration:none;">💬 WhatsApp Jahagir</a>
            </div>
          </div>

          <div id="exp-err" style="display:none;margin-bottom:10px;padding:9px 12px;border-radius:12px;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:12px;font-weight:700;"></div>

          <form id="renew-form" class="grid" style="gap:10px;">
            <div class="field">
              <label>${lang === 'ne' ? '🔐 यो डिभाइसको Activation Key राख्नुहोस् (1 Month / 1 Year / Unlimited)' : '🔐 Enter Device Activation Key (1 Month / 1 Year / Unlimited)'}</label>
              <textarea id="exp-key" rows="3" class="textarea mono" style="font-size:12px!important;" placeholder="MPBS-1Y-..." autocomplete="off" required></textarea>
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;padding:12px;">
              ✓ ${lang === 'ne' ? 'सक्रिय गर्नुहोस् र एप खोल्नुहोस्' : 'Activate License & Unlock App'}
            </button>
          </form>

          <div style="margin-top:12px;padding:10px 12px;border-radius:12px;background:#fdf2f8;border:1px solid #fbcfe8;font-size:11.5px;color:#831843;text-align:center;line-height:1.45;">
            ${
              lang === 'ne'
                ? 'तपाईंको सबै बिल, स्टक र डाटा १००% सुरक्षित छ। यो Device Code पठाएर आफ्नो Activation Key लिनुहोस्:'
                : 'All your billing & stock data is 100% safe. Send your Device Code to receive your 1-device key:'
            }<br />
            <strong>Jahagir</strong> • <a href="tel:+9779800961009" class="mono" style="color:#db2777;font-weight:800;text-decoration:none;">+9779800961009</a>
          </div>
        </div>
      </div>`;

      container.querySelector('#exp-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
      container.querySelector('#exp-copy-code')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(status.deviceCode).catch(() => {});
        showToast(`Copied Device Code: ${status.deviceCode}`, 'ok');
      });
      container.querySelector('#renew-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = container.querySelector('#exp-err') as HTMLElement;
        errEl.style.display = 'none';
        const rawKey = (container.querySelector('#exp-key') as HTMLTextAreaElement).value;
        const result = await activateDeviceLicenseKey(rawKey);
        if (!result.ok) {
          errEl.textContent = result.error;
          errEl.style.display = 'block';
          return;
        }
        const nowIso = new Date().toISOString();
        const license = buildLicenseActivation(result.matched.plan, nowIso, {
          deviceCode: status.deviceCode,
          licenseKey: rawKey.trim().replace(/\s+/g, ''),
          expiresAtOverride: result.matched.expiresAt,
        });
        const updatedShop: ShopSettings = {
          ...settings,
          ...license,
          updatedAt: nowIso,
          version: (settings.version || 1) + 1,
        };
        await db.put('shopSettings', updatedShop);
        await enqueueSyncRecord('shopSettings', updatedShop.id, updatedShop);
        const actor = users.find((u) => u.role === 'owner') || users[0];
        if (actor) {
          await appendAuditLog({
            entityType: 'settings',
            entityId: 'default',
            action: 'LICENSE_ACTIVATED',
            summary: `Activated device-locked ${result.matched.label} for ${status.deviceCode}`,
            user: actor,
          });
        }
        showToast(`${result.matched.label} activated for this device!`, 'ok');
        if (onLicenseRenewed) onLicenseRenewed(updatedShop);
        else window.location.reload();
      });
    });
    return;
  }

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
            ${
              onGuestPreview
                ? `<button type="button" id="auth-guest-btn" class="btn btn-soft" style="width:100%;margin-top:10px;padding:10px;font-weight:800;">👁 ${
                    lang === 'ne' ? 'Guest हेर्नुहोस् (बिल र डेमो)' : 'Guest Preview — बिल और डेमो देखें'
                  }</button>`
                : ''
            }
            <div id="auth-update-host" style="margin-top:16px;padding-top:14px;border-top:1px solid #fce7f3;"></div>
          </div>
        </div>`;

      const loginUpdateHost = container.querySelector<HTMLElement>('#auth-update-host');
      if (loginUpdateHost) {
        mountUpdatePanel(loginUpdateHost, lang, { compact: true, showDescription: false });
      }

      container.querySelector('#auth-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
      container.querySelector('#auth-guest-btn')?.addEventListener('click', () => onGuestPreview?.());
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

  // First-Run Setup (Locked by Secret Key — shop details are configured inside App Setup)
  let setupTab: 'new_shop' | 'join_wifi' | 'restore_backup' = 'new_shop';
  let inspectedSetupBackup: InspectedBackupFile | null = null;
  let serverHasExistingUsers = false;

  const paintSetup = () => {
    container.innerHTML = `
      <div class="auth-wrap">
        <div class="auth-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
            <span class="date-pill tabular-nums">${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD</span>
            <button type="button" id="setup-lang-btn" class="btn btn-soft btn-sm">${lang === 'ne' ? 'English' : 'नेपाली'}</button>
          </div>
          <div style="text-align:center;margin-bottom:16px;">
            <div style="width:52px;height:52px;border-radius:16px;background:linear-gradient(135deg,#db2777,#ec4899);color:#fff;font-size:26px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;margin-bottom:8px;">+</div>
            <h1 style="margin:0;font-size:19px;font-weight:900;color:#500724;">${lang === 'ne' ? 'खाता बनाउनुहोस्' : 'Create Account'}</h1>
            <div style="font-size:12px;color:#64748b;margin-top:3px;">${escHtml(t(lang, 'appName'))}</div>
          </div>

          <div class="tabs-bar" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));">
            <button type="button" class="tab-btn ${setupTab === 'new_shop' ? 'active' : ''}" data-st="new_shop">👤 ${lang === 'ne' ? 'नयाँ खाता' : 'Create'}</button>
            <button type="button" class="tab-btn ${setupTab === 'restore_backup' ? 'active' : ''}" data-st="restore_backup">♻ ${lang === 'ne' ? 'ब्याकअप' : 'Restore'}</button>
            <button type="button" class="tab-btn ${setupTab === 'join_wifi' ? 'active' : ''}" data-st="join_wifi">📶 ${lang === 'ne' ? 'Wi-Fi' : 'Join Wi-Fi'}</button>
          </div>

          <div id="setup-err" style="display:none;margin-bottom:10px;padding:9px 12px;border-radius:12px;background:#fff1f2;color:#be123c;border:1px solid #fecdd3;font-size:12px;font-weight:700;"></div>

          ${
            setupTab === 'restore_backup'
              ? `
              <div class="grid" style="gap:10px;">
                <div style="font-size:12px;color:#64748b;">
                  ${
                    lang === 'ne'
                      ? 'ब्याकअप फाइल (.zip, .json वा .xlsx) छान्नुहोस् — सबै पसल विवरण, खाता र बिल जस्ताको तस्तै आउँछ।'
                      : 'Choose your backup file (.zip, .json, or .xlsx) to restore your exact shop details, accounts, and data.'
                  }
                </div>
                <input type="file" id="sr-file" accept=".zip,.json,.xlsx" class="input" style="padding:6px;" />
                ${
                  inspectedSetupBackup
                    ? `<div class="card-pink grid" style="gap:10px;">
                        <div>
                          <strong style="font-size:13px;color:#831843;">${inspectedSetupBackup.isProtected ? '🔒' : '📄'} ${escHtml(inspectedSetupBackup.backupName)}</strong>
                          <div style="font-size:11.5px;color:#64748b;">${escHtml(inspectedSetupBackup.dateBs || '—')} BS / ${escHtml(inspectedSetupBackup.dateAd || '—')} AD</div>
                        </div>
                        ${
                          inspectedSetupBackup.isProtected
                            ? `<div class="field">
                                <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड' : 'Backup Password'}</label>
                                <input id="sr-pass" type="password" class="input" placeholder="••••••••" />
                              </div>`
                            : ''
                        }
                        <button type="button" id="sr-run" class="btn btn-primary" style="width:100%;">♻ ${lang === 'ne' ? 'पूरा डाटा रिस्टोर गर्नुहोस्' : 'Restore Full Data & Continue'}</button>
                      </div>`
                    : ''
                }
              </div>`
              : setupTab === 'join_wifi'
              ? `
              <form id="join-form" class="grid" style="gap:10px;">
                <button type="button" id="j-scan-qr" class="btn btn-soft" style="width:100%;padding:11px;font-weight:800;">
                  📷 ${lang === 'ne' ? 'PC को QR स्क्यान गरेर जोड्नुहोस्' : 'Scan PC QR Code to Connect'}
                </button>
                <div class="field"><label>Main PC SQLite Server URL</label><input id="j-url" type="url" class="input mono" placeholder="http://192.168.1.50:8080" required /></div>
                <div class="field"><label>6-Digit Pairing Code (or paste QR)</label><input id="j-code" type="text" class="input mono" placeholder="123456" required /></div>
                <button type="submit" class="btn btn-primary" style="width:100%;padding:12px;">${lang === 'ne' ? 'जोड्नुहोस् र SQLite डाटा तान्नुहोस्' : 'Pair & Pull SQLite Shop Data'}</button>
              </form>`
              : `
              <form id="setup-form" class="grid" style="gap:12px;">
                ${
                  serverHasExistingUsers
                    ? `<div style="padding:9px 12px;border-radius:12px;background:#fff7ed;color:#9a3412;border:1px solid #fed7aa;font-size:11.5px;font-weight:700;line-height:1.45;">
                        ${
                          lang === 'ne'
                            ? '⚠ यो PC को SQLite डाटाबेसमा पहिले नै खाता बनिसकेको छ। नयाँ आईडी नबनाई "Restore" वा "Join Wi-Fi" बाट जोड्नुहोस्।'
                            : '⚠ An account already exists in this PC SQLite database. Use "Restore" or "Join Wi-Fi" instead of creating a new ID.'
                        }
                      </div>`
                    : ''
                }
                <div class="card-pink" style="text-align:center;padding:10px 12px;border:1.5px solid #f472b6;">
                  <div style="font-size:13px;font-weight:900;color:#831843;">
                    🎉 ${lang === 'ne' ? 'सबै प्रयोगकर्ताका लागि १ महिना (३० दिन) पूर्ण फ्री!' : '1 Month (30 Days) Free Trial Included!'}
                  </div>
                  <div style="font-size:11px;color:#64748b;margin-top:2px;">
                    ${lang === 'ne' ? 'अहिले खाता बनाउन कुनै Secret Key चाहिँदैन। ३० दिनपछि मात्र डिभाइस Activation Key चाहिन्छ।' : 'No Secret Key needed to start. After 30 days, renew with a 1-Device Activation Key.'}
                  </div>
                </div>
                <div class="field">
                  <label>${lang === 'ne' ? 'पूरा नाम (Full Name) *' : 'Full Name *'}</label>
                  <input id="o-full" class="input" placeholder="${lang === 'ne' ? 'आफ्नो पूरा नाम लेख्नुहोस्' : 'Enter your full name'}" autocomplete="name" required />
                </div>
                <div class="field">
                  <label>${escHtml(t(lang, 'username'))} *</label>
                  <input id="o-user" class="input" value="owner" autocomplete="username" required />
                </div>
                <div class="field">
                  <label>${escHtml(t(lang, 'password'))} * (min 4)</label>
                  <input id="o-pass" type="password" class="input" minlength="4" placeholder="••••••••" autocomplete="new-password" required />
                </div>
                <div class="field">
                  <label>${lang === 'ne' ? 'Quick PIN (4-6 अंक, ऐच्छिक)' : 'Quick PIN (4-6 digits, optional)'}</label>
                  <input id="o-pin" type="password" inputmode="numeric" maxlength="6" class="input mono" placeholder="e.g. 1234" />
                </div>
                <button type="submit" class="btn btn-primary" style="width:100%;padding:12px;">
                  ✓ ${lang === 'ne' ? 'निःशुल्क १ महिना ट्रायल सुरु गर्नुहोस्' : 'Start 1-Month Free Trial & Create Account'}
                </button>
                <div style="font-size:11.5px;color:#64748b;text-align:center;line-height:1.45;">
                  ${
                    lang === 'ne'
                      ? '३० दिनपछि नवीकरण (1 Month / 1 Year / Unlimited Key) का लागि सम्पर्क: Jahagir (+9779800961009)'
                      : 'After 30 days, contact Jahagir (+9779800961009) for your 1-Device Activation Key (1M / 1Y / Unlimited).'
                  }
                </div>
              </form>`
          }
          ${
            onGuestPreview
              ? `<button type="button" id="setup-guest-btn" class="btn btn-soft" style="width:100%;margin-top:12px;padding:10px;font-weight:800;">👁 ${
                  lang === 'ne' ? 'Guest हेर्नुहोस् (बिल र डेमो)' : 'Guest Preview — बिल और डेमो देखें'
                }</button>`
              : ''
          }
          <div id="setup-update-host" style="margin-top:16px;padding-top:14px;border-top:1px solid #fce7f3;"></div>
        </div>
      </div>`;

    const setupUpdateHost = container.querySelector<HTMLElement>('#setup-update-host');
    if (setupUpdateHost) {
      mountUpdatePanel(setupUpdateHost, lang, { compact: true, showDescription: false });
    }

    container.querySelector('#setup-lang-btn')?.addEventListener('click', () => onLangChange(lang === 'ne' ? 'en' : 'ne'));
    container.querySelector('#setup-guest-btn')?.addEventListener('click', () => onGuestPreview?.());
    container.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => {
      b.addEventListener('click', () => {
        setupTab = b.dataset.st as typeof setupTab;
        paintSetup();
      });
    });

    if (setupTab === 'restore_backup') {
      container.querySelector('#sr-file')?.addEventListener('change', async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        const errEl = container.querySelector('#setup-err') as HTMLElement;
        errEl.style.display = 'none';
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          inspectedSetupBackup = await inspectBackupBytes(file.name, buf);
          paintSetup();
        } catch (err) {
          inspectedSetupBackup = null;
          errEl.textContent = err instanceof Error ? err.message : 'Invalid backup file';
          errEl.style.display = 'block';
        }
      });
      container.querySelector('#sr-run')?.addEventListener('click', async () => {
        if (!inspectedSetupBackup) return;
        const errEl = container.querySelector('#setup-err') as HTMLElement;
        errEl.style.display = 'none';
        try {
          const pass = (container.querySelector('#sr-pass') as HTMLInputElement | null)?.value || '';
          const payload = await unlockBackupFile(inspectedSetupBackup, pass);
          await restoreSelectedDatasets({
            payload,
            selectedKeys: ALL_BACKUP_DATASET_KEYS,
            user: { id: 'system_restore', fullName: 'Setup Restore', role: 'owner' },
            skipPreBackup: true,
          });
          showToast(
            lang === 'ne' ? 'ब्याकअप रिस्टोर सफल भयो! अब लगइन गर्नुहोस्।' : 'Backup restored! Please sign in with your account.',
            'ok'
          );
          window.location.reload();
        } catch (err) {
          errEl.textContent = err instanceof Error ? err.message : 'Restore failed';
          errEl.style.display = 'block';
        }
      });
      return;
    }

    if (setupTab === 'join_wifi') {
      const connectWith = async (rawUrl: string, rawCode: string) => {
        const errEl = container.querySelector('#setup-err') as HTMLElement;
        errEl.style.display = 'none';
        let url = rawUrl.trim();
        let code = rawCode.trim();
        const parsed = parseSyncQrData(code);
        if (parsed?.serverUrl) url = parsed.serverUrl;
        if (parsed?.pairingCode) code = parsed.pairingCode;
        if (!url || !code) {
          errEl.textContent = lang === 'ne' ? 'Server URL र Pairing Code आवश्यक छ।' : 'Server URL and Pairing Code are required.';
          errEl.style.display = 'block';
          return;
        }
        await pairWithServer({ serverUrl: url, pairingCode: code });
        await performFullBidirectionalSync(url, { fullScan: true });
        showToast(lang === 'ne' ? 'SQLite डाटा सिङ्क सफल!' : 'Paired & synced with SQLite server!', 'ok');
        window.location.reload();
      };

      container.querySelector('#j-scan-qr')?.addEventListener('click', () => {
        openBarcodeScannerModal({
          lang,
          title: lang === 'ne' ? 'Wi-Fi SQLite QR स्क्यानर' : 'Scan Wi-Fi SQLite QR Code',
          onDetected: async (raw) => {
            const parsed = parseSyncQrData(raw);
            if (!parsed?.pairingCode) {
              const errEl = container.querySelector('#setup-err') as HTMLElement;
              errEl.textContent = lang === 'ne' ? 'यो valid Pharmacy Sync QR होइन।' : 'Not a valid Pharmacy Sync QR code.';
              errEl.style.display = 'block';
              return;
            }
            const urlEl = container.querySelector('#j-url') as HTMLInputElement;
            const codeEl = container.querySelector('#j-code') as HTMLInputElement;
            if (parsed.serverUrl) urlEl.value = parsed.serverUrl;
            codeEl.value = parsed.pairingCode;
            try {
              await connectWith(parsed.serverUrl || urlEl.value, parsed.pairingCode);
            } catch (err) {
              const errEl = container.querySelector('#setup-err') as HTMLElement;
              errEl.textContent = err instanceof Error ? err.message : 'Failed to connect';
              errEl.style.display = 'block';
            }
          },
        });
      });

      container.querySelector('#join-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const url = (container.querySelector('#j-url') as HTMLInputElement).value;
        const code = (container.querySelector('#j-code') as HTMLInputElement).value;
        try {
          await connectWith(url, code);
        } catch (err) {
          const errEl = container.querySelector('#setup-err') as HTMLElement;
          errEl.textContent = err instanceof Error ? err.message : 'Failed to connect';
          errEl.style.display = 'block';
        }
      });
      return;
    }

    container.querySelector('#setup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = container.querySelector('#setup-err') as HTMLElement;
      errEl.style.display = 'none';

      const fullName = (container.querySelector('#o-full') as HTMLInputElement).value.trim();
      const uname = (container.querySelector('#o-user') as HTMLInputElement).value.trim().toLowerCase();
      const pass = (container.querySelector('#o-pass') as HTMLInputElement).value;
      const pin = (container.querySelector('#o-pin') as HTMLInputElement).value.trim();

      const existingUsers = await db.getAll('users');
      const existingShop = await db.get('shopSettings', 'default');
      if (existingShop?.setupCompleted && existingUsers.length > 0) {
        errEl.textContent =
          lang === 'ne'
            ? 'यस सिस्टममा पहिले नै आईडी बनिसकेको छ। कृपया Login गर्नुहोस्।'
            : 'An account is already registered on this system. Please sign in instead.';
        errEl.style.display = 'block';
        return;
      }

      if (existingUsers.some((u) => u.username.toLowerCase() === uname)) {
        errEl.textContent =
          lang === 'ne' ? 'यो Username पहिले नै बनिसकेको छ।' : 'This username already exists.';
        errEl.style.display = 'block';
        return;
      }

      if (!fullName || !uname || pass.length < 4) {
        errEl.textContent =
          lang === 'ne'
            ? 'पूरा नाम, प्रयोगकर्ता नाम र पासवर्ड (कम्तीमा ४ अक्षर) आवश्यक छ।'
            : 'Full Name, Username, and Password (min 4 chars) are required.';
        errEl.style.display = 'block';
        return;
      }
      if (pin && !/^\d{4,6}$/.test(pin)) {
        errEl.textContent = lang === 'ne' ? 'PIN ४ देखि ६ अंकको हुनुपर्छ।' : 'PIN must be 4 to 6 digits.';
        errEl.style.display = 'block';
        return;
      }

      const nowIso = new Date().toISOString();
      const deviceLic = await getOrInitDeviceLicense();
      const passSalt = generateSalt();
      const passHash = await hashSecret(pass, passSalt);
      const pinSalt = pin ? generateSalt() : undefined;
      const pinHash = pin && pinSalt ? await hashSecret(pin, pinSalt) : undefined;

      const ownerUser: User = {
        id: generateId('usr'),
        username: uname,
        fullName,
        phone: '',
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

      const license = buildLicenseActivation('free_trial', nowIso, {
        deviceCode: deviceLic.deviceCode,
        expiresAtOverride: deviceLic.trialExpiresAt,
      });
      const finalShop: ShopSettings = {
        ...createDefaultShopSettings(),
        id: 'default',
        pharmacyName: '',
        pharmacyNameNe: '',
        ownerName: fullName,
        language: lang,
        setupCompleted: true,
        ...license,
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
        entityType: 'user',
        entityId: ownerUser.id,
        action: 'OWNER_ACCOUNT_CREATED',
        summary: `Created Owner account "${ownerUser.fullName}" (${ownerUser.username})`,
        afterData: { username: ownerUser.username, fullName: ownerUser.fullName },
        user: ownerUser,
      });

      showToast(
        lang === 'ne'
          ? `खाता बन्यो! १ महिना (३० दिन) फ्री ट्रायल सुरु भयो। अब एपभित्र पसलको विवरण सेट गर्नुहोस्।`
          : `Account created! 1-Month (30-Day) Free Trial started. Now set up your pharmacy details inside the app.`,
        'ok'
      );
      onAuthenticated(ownerUser, finalShop);
    });
  };

  paintSetup();
  // Check local SQLite server quietly to warn if an owner account already exists on this PC
  fetch('/api/auth/setup-status', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && d.ok && d.hasUsers) {
        serverHasExistingUsers = true;
        if (setupTab === 'new_shop') paintSetup();
      }
    })
    .catch(() => {});
}
