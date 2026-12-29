import { appendAuditLog, db, enqueueSyncRecord } from '../db/database';
import { escHtml } from '../services/receiptRenderer';
import {
  ALL_BACKUP_DATASET_KEYS,
  exportBackupBothExcelAndJson,
  exportBackupJson,
  exportBackupZip,
  inspectBackupBytes,
  restoreSelectedDatasets,
  unlockBackupFile,
  type InspectedBackupFile,
} from '../services/zipAndExcel';
import type { ShopSettings, User } from '../types';
import { getTodayDualDate } from '../utils/bsCalendar';
import { generateSalt, hashSecret } from '../utils/crypto';
import { attachNepaliInput, romanizedToNepali } from '../utils/nepaliTransliterate';
import { showToast, type AppContext } from './helpers';
import { mountDualDatePicker, mountNepalAddressPicker } from './pickers';

export async function renderAppSetupView(container: HTMLElement, ctx: AppContext): Promise<void> {
  const { lang, settings, user } = ctx;
  const today = getTodayDualDate();
  const form: ShopSettings = structuredClone(settings);
  const currentUserRecord = (await db.get('users', user.id)) || user;
  if (!form.ownerName.trim() && currentUserRecord.fullName) {
    form.ownerName = currentUserRecord.fullName;
  }
  const needsInitialShopSetup = !settings.pharmacyName.trim();

  let inspected: InspectedBackupFile | null = null;
  const defaultBackupName = `${(settings.pharmacyName || 'Pharmacy').replace(/\s+/g, '_')}_${today.bs.replace(/\//g, '-')}`;

  const paint = () => {
    container.innerHTML = `
      <div class="grid" style="gap:14px;max-width:1020px;margin:0 auto;">
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <h2 class="section-title" style="font-size:17px;">🏥 ${lang === 'ne' ? 'एप सेटअप (पसल, खाता र सुरक्षित ब्याकअप)' : 'App Setup (Pharmacy, Account & Protected Backup)'}</h2>
            <div style="font-size:12px;color:#64748b;margin-top:2px;">
              ${
                lang === 'ne'
                  ? 'यहाँबाट पसलको विवरण, लगइन नाम/पासवर्ड र नाम तथा पासवर्ड सहितको पूर्ण ब्याकअप सुरक्षित गर्न वा रिस्टोर गर्न सकिन्छ।'
                  : 'Manage pharmacy registration, login name/password, and named password-protected backups right inside the app.'
              }
            </div>
          </div>
          <button type="button" id="as-goto-backup" class="btn btn-soft btn-sm">💾 ${lang === 'ne' ? 'ब्याकअप पेज' : 'Open Backup Page'}</button>
        </div>

        ${
          needsInitialShopSetup
            ? `<div class="card-pink" style="border:1.5px solid #f472b6;display:flex;align-items:center;gap:10px;padding:12px 14px;">
                <span style="font-size:20px;">👋</span>
                <div style="font-size:12.5px;color:#500724;font-weight:700;">
                  ${
                    lang === 'ne'
                      ? 'स्वागत छ! कृपया तल आफ्नो पसलको नाम र विवरण भरेर "सेटअप सेभ" बटन थिच्नुहोस्।'
                      : 'Welcome! Please fill in your Pharmacy details below and click Save Setup.'
                  }
                </div>
              </div>`
            : ''
        }

        <!-- 1. Pharmacy Registration Setup -->
        <form id="as-shop-form" class="card grid" style="gap:12px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
            <strong style="font-size:14px;color:#831843;">1. ${lang === 'ne' ? 'पसल दर्ता विवरण (Pharmacy Details)' : 'Pharmacy Registration Details'}</strong>
            <button type="submit" class="btn btn-primary btn-sm">💾 ${lang === 'ne' ? 'सेटअप सेभ' : 'Save Setup'}</button>
          </div>
          <div class="grid grid-3">
            <div class="field"><label>Pharmacy Name (English) *</label><input id="as-name" class="input" value="${escHtml(form.pharmacyName)}" required /></div>
            <div class="field">
              <label style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span>${lang === 'ne' ? 'पसलको नाम (नेपाली)' : 'Pharmacy Name (Nepali)'}</span>
                <button type="button" id="as-auto-ne" class="ne-toggle-pill on" style="cursor:pointer;">अ Auto</button>
              </label>
              <input id="as-namene" class="input" value="${escHtml(form.pharmacyNameNe)}" placeholder="English मा लेख्नुहोस् → नेपाली बन्छ" />
            </div>
            <div class="field"><label>Owner Name *</label><input id="as-owner" class="input" value="${escHtml(form.ownerName)}" required /></div>
            <div class="field"><label>PAN Number (9 digits)</label><input id="as-pan" class="input mono" value="${escHtml(form.panNumber)}" /></div>
            <div class="field"><label>Registration Number</label><input id="as-reg" class="input" value="${escHtml(form.registrationNumber)}" /></div>
            <div class="field"><label>DDA / Pharmacy License No.</label><input id="as-lic" class="input" value="${escHtml(form.licenseNumber)}" /></div>
            <div class="field"><label>Phone Number</label><input id="as-phone" type="tel" class="input" value="${escHtml(form.phone)}" /></div>
            <div class="field"><label>Email</label><input id="as-email" type="email" class="input" value="${escHtml(form.email)}" /></div>
            <div class="field"><label>Shop Logo</label><input id="as-logo" type="file" accept="image/*" class="input" style="padding:5px;" /></div>
          </div>

          <div class="card-pink" style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:800;color:#500724;">
              <input type="checkbox" id="as-vaton" ${form.vatRegistered ? 'checked' : ''} style="width:16px;height:16px;accent-color:#db2777;" />
              ${lang === 'ne' ? 'VAT दर्ता भएको पसल' : 'VAT Registered Store'}
            </label>
            <input id="as-vatno" class="input mono" style="width:170px;display:${form.vatRegistered ? 'block' : 'none'};" value="${escHtml(form.vatNumber)}" placeholder="VAT Number" />
            <input id="as-vatrate" type="number" step="0.5" class="input" style="width:110px;display:${form.vatRegistered ? 'block' : 'none'};" value="${form.defaultVatRate || 13}" placeholder="VAT %" />
          </div>

          <div id="as-addr-host"></div>
          <div id="as-date-host"></div>
        </form>

        <!-- 2. Account Name & Password (Saved in Backup) -->
        <form id="as-account-form" class="card grid" style="gap:10px;">
          <strong style="font-size:14px;color:#831843;">2. ${lang === 'ne' ? 'खाताको नाम र पासवर्ड (ब्याकअपमा सेभ हुन्छ)' : 'Account Name & Password (Saved Inside Backup)'}</strong>
          <div style="font-size:12px;color:#64748b;">
            ${
              lang === 'ne'
                ? 'यहाँ राखिएको नाम, username, पासवर्ड र PIN ब्याकअप फाइलमा सुरक्षित सेभ हुन्छ — रिस्टोर गर्दा यही पासवर्डले लगइन हुन्छ।'
                : 'Your name, username, password, and PIN are saved inside backup files so restoring brings back the exact same login.'
            }
          </div>
          <div class="grid grid-4">
            <div class="field"><label>Full Name *</label><input id="as-ufull" class="input" value="${escHtml(currentUserRecord.fullName)}" required /></div>
            <div class="field"><label>Username *</label><input id="as-uname" class="input mono" value="${escHtml(currentUserRecord.username)}" required /></div>
            <div class="field"><label>New Password (optional)</label><input id="as-upass" type="password" minlength="4" class="input" placeholder="Leave blank to keep" /></div>
            <div class="field"><label>Quick PIN (4-6 digits)</label><input id="as-upin" type="password" inputmode="numeric" maxlength="6" class="input mono" placeholder="Optional" /></div>
          </div>
          <div><button type="submit" class="btn btn-primary btn-sm">🔑 ${lang === 'ne' ? 'नाम / पासवर्ड अपडेट' : 'Update Name & Password'}</button></div>
        </form>

        <!-- 3. Create Named & Password-Protected Backup -->
        <form id="as-backup-form" class="card grid" style="gap:10px;">
          <strong style="font-size:14px;color:#831843;">3. ${lang === 'ne' ? 'नाम र पासवर्ड सहित ब्याकअप बनाउनुहोस्' : 'Create Backup with Name & Password'}</strong>
          <div class="grid grid-2">
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप नाम (Backup Name) *' : 'Backup Name *'}</label>
              <input id="as-bk-name" class="input" value="${escHtml(defaultBackupName)}" placeholder="e.g. Himalayan_Backup_2083" required />
            </div>
            <div class="field">
              <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड (Backup Password) *' : 'Backup Password * (min 4 chars)'}</label>
              <input id="as-bk-pass" type="password" minlength="4" class="input" placeholder="••••••••" required />
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="button" id="as-bk-both" class="btn btn-primary">⚡ ${lang === 'ne' ? 'Excel + JSON दुवै डाउनलोड' : 'Download Both (Excel + JSON)'}</button>
            <button type="submit" data-kind="zip" class="btn btn-soft">🔒 ${lang === 'ne' ? 'सुरक्षित ZIP डाउनलोड' : 'Protected ZIP Backup'}</button>
            <button type="button" id="as-bk-json" class="btn btn-outline">📄 ${lang === 'ne' ? 'सुरक्षित JSON डाउनलोड' : 'Protected JSON Backup'}</button>
          </div>
        </form>

        <!-- 4. Restore Exact Same Data From Backup -->
        <div class="card grid" style="gap:10px;">
          <strong style="font-size:14px;color:#831843;">4. ${lang === 'ne' ? 'ब्याकअप फाइलबाट उही डाटा रिस्टोर गर्नुहोस् (.zip / .json / .xlsx)' : 'Restore Same Data from Backup (.zip / .json / .xlsx)'}</strong>
          <input type="file" id="as-res-file" accept=".zip,.json,.xlsx" class="input" style="max-width:360px;padding:6px;" />
          ${
            inspected
              ? `<div class="card-pink grid" style="gap:8px;">
                  <div style="font-size:12.5px;font-weight:800;color:#500724;">
                    ${inspected.isProtected ? '🔒' : '📄'} ${escHtml(inspected.backupName)}
                    <span class="badge badge-pink" style="margin-left:6px;">${escHtml(inspected.dateBs || inspected.dateAd)}</span>
                  </div>
                  ${
                    inspected.isProtected
                      ? `<div class="field" style="max-width:320px;">
                          <label>${lang === 'ne' ? 'ब्याकअप पासवर्ड राख्नुहोस्' : 'Enter Backup Password'}</label>
                          <input id="as-res-pass" type="password" class="input" placeholder="••••••••" />
                        </div>`
                      : ''
                  }
                  <div id="as-res-err" style="display:none;color:#be123c;font-size:12px;font-weight:700;"></div>
                  <div>
                    <button type="button" id="as-res-run" class="btn btn-primary">♻ ${lang === 'ne' ? 'सबै डाटा जस्ताको तस्तै रिस्टोर गर्नुहोस्' : 'Restore Exact Full Data'}</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>`;

    mountNepalAddressPicker(container.querySelector('#as-addr-host') as HTMLElement, form.address, lang, (a) => {
      form.address = a;
    });
    mountDualDatePicker(
      container.querySelector('#as-date-host') as HTMLElement,
      lang === 'ne' ? 'पसल खुलेको मिति (Opening Date - BS & AD)' : 'Shop Opening Date (BS & AD)',
      form.openingDateAd,
      lang,
      (ad, bs) => {
        form.openingDateAd = ad;
        form.openingDateBs = bs;
      }
    );

    const vatCb = container.querySelector('#as-vaton') as HTMLInputElement;
    vatCb?.addEventListener('change', () => {
      form.vatRegistered = vatCb.checked;
      (container.querySelector('#as-vatno') as HTMLElement).style.display = vatCb.checked ? 'block' : 'none';
      (container.querySelector('#as-vatrate') as HTMLElement).style.display = vatCb.checked ? 'block' : 'none';
    });

    container.querySelector('#as-logo')?.addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        if (typeof r.result === 'string') form.logoDataUrl = r.result;
      };
      r.readAsDataURL(f);
    });

    const nameEn = container.querySelector('#as-name') as HTMLInputElement;
    const nameNe = container.querySelector('#as-namene') as HTMLInputElement;
    let manualNe = Boolean(form.pharmacyNameNe.trim());
    const neCtrl = attachNepaliInput(nameNe, { defaultEnabled: true, lang });
    nameNe?.addEventListener('input', () => {
      manualNe = Boolean(nameNe.value.trim());
    });
    nameEn?.addEventListener('input', () => {
      if (!manualNe) nameNe.value = romanizedToNepali(nameEn.value);
    });
    container.querySelector('#as-auto-ne')?.addEventListener('click', () => {
      nameNe.value = romanizedToNepali(nameEn.value.trim() || nameNe.value.trim());
      manualNe = false;
      neCtrl.setEnabled(true);
    });

    container.querySelector('#as-goto-backup')?.addEventListener('click', () => ctx.navigate('backup'));

    container.querySelector('#as-shop-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      neCtrl.convertNow();
      const enVal = nameEn.value.trim();
      const vatReg = vatCb.checked;
      const updated: ShopSettings = {
        ...form,
        id: 'default',
        pharmacyName: enVal,
        pharmacyNameNe: nameNe.value.trim() || romanizedToNepali(enVal),
        ownerName: (container.querySelector('#as-owner') as HTMLInputElement).value.trim(),
        panNumber: (container.querySelector('#as-pan') as HTMLInputElement).value.trim(),
        registrationNumber: (container.querySelector('#as-reg') as HTMLInputElement).value.trim(),
        licenseNumber: (container.querySelector('#as-lic') as HTMLInputElement).value.trim(),
        phone: (container.querySelector('#as-phone') as HTMLInputElement).value.trim(),
        email: (container.querySelector('#as-email') as HTMLInputElement).value.trim(),
        vatRegistered: vatReg,
        vatNumber: vatReg ? (container.querySelector('#as-vatno') as HTMLInputElement).value.trim() : '',
        defaultVatRate: vatReg ? Number((container.querySelector('#as-vatrate') as HTMLInputElement).value) || 13 : 0,
        setupCompleted: true,
        updatedAt: new Date().toISOString(),
        version: (settings.version || 1) + 1,
      };
      await db.put('shopSettings', updated);
      await enqueueSyncRecord('shopSettings', updated.id, updated);
      await appendAuditLog({
        entityType: 'settings',
        entityId: 'default',
        action: 'UPDATE_APP_SETUP',
        summary: `Updated app setup for "${updated.pharmacyName}"`,
        user,
      });
      await ctx.refreshSettings();
      showToast(lang === 'ne' ? 'एप सेटअप सेभ भयो!' : 'App setup saved!', 'ok');
      ctx.navigate('setup');
    });

    container.querySelector('#as-account-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fullName = (container.querySelector('#as-ufull') as HTMLInputElement).value.trim();
      const username = (container.querySelector('#as-uname') as HTMLInputElement).value.trim().toLowerCase();
      const pass = (container.querySelector('#as-upass') as HTMLInputElement).value;
      const pin = (container.querySelector('#as-upin') as HTMLInputElement).value.trim();
      if (!fullName || !username) return showToast('Name and username are required', 'err');
      if (pass && pass.length < 4) return showToast('Password must be at least 4 characters', 'err');
      if (pin && !/^\d{4,6}$/.test(pin)) return showToast('PIN must be 4-6 digits', 'err');

      const allUsers = await db.getAll('users');
      if (allUsers.some((u) => u.id !== user.id && u.username.toLowerCase() === username)) {
        return showToast('Username already exists', 'err');
      }
      const existing = await db.get('users', user.id);
      if (!existing) return;
      const next: User = {
        ...existing,
        fullName,
        username,
        updatedAt: new Date().toISOString(),
        version: (existing.version || 1) + 1,
      };
      if (pass) {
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
        action: 'UPDATE_SETUP_ACCOUNT',
        summary: `Updated account name/credentials for ${next.username}`,
        user: next,
      });
      await ctx.refreshSettings();
      showToast(lang === 'ne' ? 'नाम र पासवर्ड अपडेट भयो (ब्याकअपमा सेभ हुनेछ)!' : 'Name & password updated (saved in backups)!', 'ok');
    });

    const runBackup = async (kind: 'zip' | 'json') => {
      const backupName = (container.querySelector('#as-bk-name') as HTMLInputElement).value.trim();
      const password = (container.querySelector('#as-bk-pass') as HTMLInputElement).value;
      if (!backupName) return showToast('Please enter a backup name', 'err');
      if (!password || password.length < 4) return showToast('Backup password must be at least 4 characters', 'err');
      try {
        const fname =
          kind === 'zip'
            ? await exportBackupZip(user, { backupName, password })
            : await exportBackupJson(user, { backupName, password });
        showToast(`${lang === 'ne' ? 'सुरक्षित ब्याकअप डाउनलोड भयो' : 'Protected backup downloaded'}: ${fname}`, 'ok');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Backup failed', 'err');
      }
    };

    container.querySelector('#as-backup-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      void runBackup('zip');
    });
    container.querySelector('#as-bk-json')?.addEventListener('click', () => void runBackup('json'));
    container.querySelector('#as-bk-both')?.addEventListener('click', async () => {
      const backupName = (container.querySelector('#as-bk-name') as HTMLInputElement).value.trim() || defaultBackupName;
      const password = (container.querySelector('#as-bk-pass') as HTMLInputElement).value;
      if (password && password.length < 4) {
        return showToast('Backup password must be at least 4 characters', 'err');
      }
      try {
        const res = await exportBackupBothExcelAndJson(user, { backupName, password: password || undefined });
        showToast(`Downloaded BOTH: ${res.jsonFile} & ${res.excelFile}`, 'ok');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Dual backup failed', 'err');
      }
    });

    container.querySelector('#as-res-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        inspected = await inspectBackupBytes(file.name, buf);
        paint();
        showToast(`Loaded backup "${inspected.backupName}"`, 'ok');
      } catch (err) {
        inspected = null;
        showToast(err instanceof Error ? err.message : 'Invalid backup file', 'err');
      }
    });

    container.querySelector('#as-res-run')?.addEventListener('click', async () => {
      if (!inspected) return;
      const errBox = container.querySelector('#as-res-err') as HTMLElement;
      errBox.style.display = 'none';
      try {
        const pass = (container.querySelector('#as-res-pass') as HTMLInputElement | null)?.value || '';
        const payload = await unlockBackupFile(inspected, pass);
        const res = await restoreSelectedDatasets({
          payload,
          selectedKeys: ALL_BACKUP_DATASET_KEYS,
          user,
        });
        inspected = null;
        await ctx.refreshSettings();
        showToast(
          lang === 'ne'
            ? `पूरा डाटा रिस्टोर भयो! (Safety backup: ${res.preRestoreSnapshotId})`
            : `Exact full data restored! (Safety backup: ${res.preRestoreSnapshotId})`,
          'ok'
        );
        ctx.navigate('dashboard');
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : 'Restore failed';
        errBox.style.display = 'block';
      }
    });
  };

  paint();
}
