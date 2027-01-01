import { createDefaultShopSettings, db, onDatabaseChange } from './db/database';
import { t } from './i18n/translations';
import { escHtml } from './services/receiptRenderer';
import {
  checkAutoPairFromUrl,
  getSavedServerUrl,
  isApplyingRemoteSync,
  isAutoSyncEnabled,
  performFullBidirectionalSync,
  probeSameOriginSqliteServer,
  scheduleAutoWifiSync,
} from './services/syncService';
import {
  flushRealtimeAutoBackup,
  flushRealtimeBackupOnClose,
  scheduleRealtimeAutoBackup,
  tryAutoRestoreOnAppOpen,
} from './services/zipAndExcel';
import type { Language, ShopSettings, User } from './types';
import { getTodayDualDate } from './utils/bsCalendar';
import { evaluateAppLicense } from './utils/licenseService';
import { renderAuthScreen } from './ui/authView';
import { renderGuestPreview } from './ui/guestPreviewView';
import { renderBackupView } from './ui/backupView';
import { renderBillsView } from './ui/billsView';
import { renderDashboardView } from './ui/dashboardView';
import { showToast, type AppContext } from './ui/helpers';
import { renderMedicinesView } from './ui/medicinesView';
import { renderPosView } from './ui/posView';
import { renderPurchasesView } from './ui/purchasesView';
import { renderReportsView } from './ui/reportsView';
import { renderAppSetupView } from './ui/appSetupView';
import { renderAuditLogView, renderSettingsView, renderUsersView } from './ui/settingsUsersAuditView';
import { renderStockAlertsView } from './ui/stockAlertsView';
import { renderSyncView } from './ui/syncView';
import { openUpdateModal, subscribeDesktopUpdateBadge } from './ui/updatePanel';

const SESSION_USER_KEY = 'my_pharmacy_session_uid';
const LANG_KEY = 'my_pharmacy_lang';

interface NavEntry {
  id: string;
  icon: string;
  labelKey: string;
  perm?: keyof User['permissions'];
}

const NAV_ITEMS: NavEntry[] = [
  { id: 'dashboard', icon: '📊', labelKey: 'dashboard' },
  { id: 'pos', icon: '🛒', labelKey: 'posBilling', perm: 'posBilling' },
  { id: 'medicines', icon: '💊', labelKey: 'medicines' },
  { id: 'bills', icon: '🧾', labelKey: 'billHistory' },
  { id: 'purchases', icon: '📦', labelKey: 'purchases' },
  { id: 'alerts', icon: '⏰', labelKey: 'stockAlerts' },
  { id: 'reports', icon: '📈', labelKey: 'reports', perm: 'viewReports' },
  { id: 'sync', icon: '📶', labelKey: 'wifiSync' },
  { id: 'backup', icon: '💾', labelKey: 'backupRestore', perm: 'backupRestore' },
  { id: 'setup', icon: '🏥', labelKey: 'appSetup', perm: 'manageSettings' },
  { id: 'users', icon: '👥', labelKey: 'usersRoles' },
  { id: 'settings', icon: '⚙', labelKey: 'shopSettings', perm: 'manageSettings' },
  { id: 'audit', icon: '🛡', labelKey: 'auditLog' },
];

class PharmacyApp {
  private root: HTMLElement;
  private settings: ShopSettings = createDefaultShopSettings();
  private users: User[] = [];
  private currentUser: User | null = null;
  private lang: Language = 'en';
  private route = 'dashboard';
  private navHistory: string[] = ['dashboard'];
  private navIndex = 0;
  private mobileMenuOpen = false;
  private guestPreviewMode = false;
  private syncTimer: number | null = null;
  private stopUpdateBadge: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    try {
      const savedLang = localStorage.getItem(LANG_KEY);
      if (savedLang === 'en' || savedLang === 'ne') this.lang = savedLang;
    } catch {}
  }

  async init(): Promise<void> {
    this.setupMobileViewportGuards();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    window.addEventListener('online', () => {
      this.updateNetworkPill();
      if (isAutoSyncEnabled()) {
        performFullBidirectionalSync(getSavedServerUrl()).catch(() => {});
      }
    });
    window.addEventListener('offline', () => this.updateNetworkPill());

    window.addEventListener('keydown', (e) => {
      if (!this.currentUser) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      if (e.key === 'BrowserBack') {
        e.preventDefault();
        this.goBack();
        return;
      }
      if (e.key === 'BrowserForward') {
        e.preventDefault();
        this.goForward();
        return;
      }
      if (!isTyping && e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          this.goBack();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          this.goForward();
        } else if (e.key.toLowerCase() === 'd' || e.key.toLowerCase() === 'h') {
          e.preventDefault();
          this.navigateTo('dashboard');
        }
      }
    });

    // Auto-pair automatically when a mobile phone opens the PC's QR pairing link (?pair=XXXXXX)
    try {
      const qrPair = await checkAutoPairFromUrl();
      if (qrPair.paired) {
        showToast(
          this.lang === 'ne'
            ? 'Wi-Fi SQLite सर्भरसँग QR Pairing र सिङ्क सफल भयो!'
            : 'Paired & synced with PC SQLite database via QR!',
          'ok'
        );
      } else if (qrPair.error) {
        showToast(qrPair.error, 'err');
      }
    } catch {
      // continue startup normally
    }

    // Detect if running directly against the embedded SQLite LAN server (PC Electron / npm start)
    const hasLocalSqlite = await probeSameOriginSqliteServer();

    // Auto-restore latest real-time backup immediately when app opens on empty storage
    try {
      const autoRes = await tryAutoRestoreOnAppOpen();
      if (autoRes.restored) {
        showToast(
          this.lang === 'ne'
            ? `रियल-टाइम ब्याकअप स्वचालित रिस्टोर भयो (${autoRes.dateBs || autoRes.dateAd || ''})!`
            : `Real-time backup auto-restored (${autoRes.dateBs || autoRes.dateAd || 'latest'})!`,
          'ok'
        );
      }
    } catch {
      // continue startup normally
    }

    await this.loadBootstrapData();

    // Real-time power-fail-safe auto-backup (JSON + Excel) + live Wi-Fi SQLite sync after every DB write
    onDatabaseChange(() => {
      scheduleRealtimeAutoBackup(300);
      if (!isApplyingRemoteSync()) {
        scheduleAutoWifiSync(1200);
      }
    });

    // Expose hook for Electron desktop window 'close' (X button) so it waits for backup FIRST
    (window as unknown as Record<string, unknown>).__pharmacyBackupBeforeClose = async () => {
      if (this.users.length === 0) return 'no_data';
      return flushRealtimeAutoBackup('close');
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushRealtimeBackupOnClose();
      }
    });
    window.addEventListener('pagehide', () => {
      flushRealtimeBackupOnClose();
    });
    window.addEventListener('beforeunload', (e) => {
      const shouldBlock = flushRealtimeBackupOnClose();
      if (shouldBlock) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // Save initial baseline backup & push initial data to SQLite server if present
    if (this.users.length > 0) {
      scheduleRealtimeAutoBackup(400);
    }
    if ((hasLocalSqlite || isAutoSyncEnabled()) && isAutoSyncEnabled()) {
      scheduleAutoWifiSync(800);
    }

    // Periodic Wi-Fi SQLite sync (every 10s — works on offline LAN even without internet!)
    let heartbeatTick = 0;
    this.syncTimer = window.setInterval(() => {
      heartbeatTick++;
      // Power-fail backup safety heartbeat every 30s (every 3rd tick)
      if (heartbeatTick % 3 === 0 && this.users.length > 0) {
        void flushRealtimeAutoBackup('auto');
      }
      if (isAutoSyncEnabled()) {
        performFullBidirectionalSync(getSavedServerUrl()).catch(() => {});
      }
    }, 10000);

    this.render();
  }

  private setupMobileViewportGuards(): void {
    const rootStyle = document.documentElement.style;
    const syncViewport = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      rootStyle.setProperty('--vvh', `${Math.round(vv.height)}px`);
      rootStyle.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
      const kbOpen = window.innerHeight - vv.height > 120;
      document.body.classList.toggle('kb-open', kbOpen);
    };

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncViewport);
      window.visualViewport.addEventListener('scroll', syncViewport);
      syncViewport();
    }

    // Prevent iOS Safari pinch-zoom distortion during fast POS tapping
    document.addEventListener(
      'gesturestart',
      (e) => {
        e.preventDefault();
      },
      { passive: false }
    );

    // Prevent iOS Safari keyboard zoom drift and keep focused field visible above keyboard
    document.addEventListener('focusin', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target || !/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
      if (window.innerWidth <= 960) {
        setTimeout(() => {
          syncViewport();
          if (typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }, 260);
      }
    });

    document.addEventListener('focusout', () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
        document.body.classList.remove('kb-open');
        syncViewport();
        if (window.scrollX !== 0) {
          window.scrollTo(0, window.scrollY);
        }
        // Recover cleanly if iOS Safari zoomed slightly during focus
        if (window.visualViewport && window.visualViewport.scale > 1.01) {
          const vp = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
          if (vp) {
            const orig = vp.content;
            vp.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
            setTimeout(() => {
              vp.content = orig;
            }, 50);
          }
        }
      }, 120);
    });
  }

  private async loadBootstrapData(): Promise<void> {
    const [storedSettings, allUsers] = await Promise.all([db.get('shopSettings', 'default'), db.getAll('users')]);
    this.settings = storedSettings ? { ...createDefaultShopSettings(), ...storedSettings } : createDefaultShopSettings();
    this.users = allUsers;
    if (storedSettings?.language && !localStorage.getItem(LANG_KEY)) {
      this.lang = storedSettings.language;
    }
    try {
      const uid = sessionStorage.getItem(SESSION_USER_KEY);
      if (uid) {
        const found = this.users.find((u) => u.id === uid && u.active);
        if (found) this.currentUser = found;
      }
    } catch {}
  }

  private updateNetworkPill() {
    const pill = document.getElementById('net-status-pill');
    if (!pill) return;
    const isOnline = navigator.onLine;
    pill.className = `status-pill ${isOnline ? 'online' : 'offline'}`;
    pill.textContent = isOnline ? `● ${t(this.lang, 'online')}` : `● ${t(this.lang, 'offline')}`;
  }

  private setLang(next: Language) {
    this.lang = next;
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {}
    this.render();
  }

  private navigateTo(nextRoute: string, pushHistory = true) {
    if (pushHistory && nextRoute !== this.route) {
      this.navHistory = this.navHistory.slice(0, this.navIndex + 1);
      this.navHistory.push(nextRoute);
      if (this.navHistory.length > 40) {
        this.navHistory.shift();
      }
      this.navIndex = this.navHistory.length - 1;
    }
    this.route = nextRoute;
    this.mobileMenuOpen = false;
    document.body.classList.remove('scroll-locked');
    window.scrollTo(0, 0);
    this.render();
  }

  private goBack() {
    if (this.navIndex <= 0) return;
    this.navIndex -= 1;
    this.navigateTo(this.navHistory[this.navIndex], false);
  }

  private goForward() {
    if (this.navIndex >= this.navHistory.length - 1) return;
    this.navIndex += 1;
    this.navigateTo(this.navHistory[this.navIndex], false);
  }

  private async logout() {
    if (this.users.length > 0) {
      showToast(
        this.lang === 'ne' ? 'पहिले ब्याकअप सेभ हुँदैछ…' : 'Saving backup before logout…',
        'ok'
      );
      try {
        const ok = await flushRealtimeAutoBackup('close');
        if (!ok) {
          showToast(
            this.lang === 'ne'
              ? 'ब्याकअप पूरा भएन — कृपया Backup पेजमा गएर सेभ गर्नुहोस्।'
              : 'Backup could not finish. Please save a backup first.',
            'err'
          );
          this.navigateTo('backup');
          return;
        }
      } catch {
        showToast(
          this.lang === 'ne'
            ? 'ब्याकअप पूरा भएन — कृपया Backup पेजमा गएर सेभ गर्नुहोस्।'
            : 'Backup failed. Please save a backup before logging out.',
          'err'
        );
        this.navigateTo('backup');
        return;
      }
    }
    this.currentUser = null;
    this.navHistory = ['dashboard'];
    this.navIndex = 0;
    try {
      sessionStorage.removeItem(SESSION_USER_KEY);
    } catch {}
    this.render();
  }

  private async render(): Promise<void> {
    if (this.guestPreviewMode) {
      renderGuestPreview({
        container: this.root,
        settings: this.settings,
        lang: this.lang,
        onLangChange: (l) => this.setLang(l),
        onExit: () => {
          this.guestPreviewMode = false;
          this.render();
        },
      });
      return;
    }

    if (!this.settings.setupCompleted || this.users.length === 0) {
      renderAuthScreen({
        container: this.root,
        mode: 'setup',
        settings: this.settings,
        users: this.users,
        lang: this.lang,
        onLangChange: (l) => this.setLang(l),
        onGuestPreview: () => {
          this.guestPreviewMode = true;
          this.render();
        },
        onAuthenticated: async (u, updatedShop) => {
          this.currentUser = u;
          if (updatedShop) this.settings = updatedShop;
          this.users = await db.getAll('users');
          try {
            sessionStorage.setItem(SESSION_USER_KEY, u.id);
          } catch {}
          this.route = updatedShop && !updatedShop.pharmacyName.trim() ? 'setup' : 'dashboard';
          this.navHistory = [this.route];
          this.navIndex = 0;
          this.render();
        },
      });
      return;
    }

    const licenseStatus = await evaluateAppLicense();
    if (licenseStatus.expired) {
      renderAuthScreen({
        container: this.root,
        mode: 'expired',
        settings: this.settings,
        users: this.users,
        lang: this.lang,
        onLangChange: (l) => this.setLang(l),
        onAuthenticated: () => {},
        onLicenseRenewed: (updatedShop) => {
          this.settings = updatedShop;
          this.render();
        },
      });
      return;
    }

    if (!this.currentUser) {
      renderAuthScreen({
        container: this.root,
        mode: 'login',
        settings: this.settings,
        users: this.users,
        lang: this.lang,
        onLangChange: (l) => this.setLang(l),
        onGuestPreview: () => {
          this.guestPreviewMode = true;
          this.render();
        },
        onAuthenticated: (u) => {
          this.currentUser = u;
          try {
            sessionStorage.setItem(SESSION_USER_KEY, u.id);
          } catch {}
          this.route = 'dashboard';
          this.navHistory = ['dashboard'];
          this.navIndex = 0;
          this.render();
        },
      });
      return;
    }

    const today = getTodayDualDate();
    const visibleNav = NAV_ITEMS.filter((item) => !item.perm || this.currentUser!.permissions[item.perm]);
    const activeNav = visibleNav.find((n) => n.id === this.route) || visibleNav[0];
    this.route = activeNav.id;
    const shopLabel =
      this.lang === 'ne' && this.settings.pharmacyNameNe
        ? this.settings.pharmacyNameNe
        : this.settings.pharmacyName || t(this.lang, 'appName');

    const licBadgeText =
      licenseStatus.plan === 'unlimited'
        ? this.lang === 'ne'
          ? '✓ अनलिमिटेड लाइसेंस'
          : '✓ Unlimited License'
        : licenseStatus.plan === 'free_trial'
        ? this.lang === 'ne'
          ? `🎁 फ्री ट्रायल: ${licenseStatus.daysLeft ?? 0} दिन बाँकी`
          : `🎁 Free Trial: ${licenseStatus.daysLeft ?? 0}d left`
        : this.lang === 'ne'
        ? `🔐 लाइसेंस: ${licenseStatus.daysLeft ?? 0} दिन बाँकी`
        : `🔐 License: ${licenseStatus.daysLeft ?? 0}d left`;

    this.root.innerHTML = `
      <div class="app-shell">
        <div class="mobile-backdrop ${this.mobileMenuOpen ? 'open' : ''}" id="mob-backdrop"></div>
        <aside class="sidebar ${this.mobileMenuOpen ? 'open' : ''}" id="app-sidebar">
          <div class="sidebar-brand">
            <div class="brand-icon">
              ${this.settings.logoDataUrl ? `<img src="${this.settings.logoDataUrl}" alt="Logo" />` : '+'}
            </div>
            <div style="min-width:0;">
              <div class="brand-title">${escHtml(shopLabel)}</div>
              <div class="brand-sub">${escHtml(this.currentUser.fullName)} (${escHtml(this.currentUser.role.toUpperCase())})</div>
            </div>
          </div>

          <nav class="nav-list">
            ${visibleNav
              .map(
                (item) => `
              <button type="button" class="nav-item ${this.route === item.id ? 'active' : ''}" data-nav="${item.id}">
                <span>${item.icon}</span>
                <span>${escHtml(t(this.lang, item.labelKey))}</span>
              </button>`
              )
              .join('')}
          </nav>

          <div class="sidebar-footer" style="display:grid;gap:7px;">
            <button type="button" id="btn-sidebar-license" class="btn btn-sm" style="width:100%;justify-content:center;background:${licenseStatus.plan === 'free_trial' ? '#fffbeb' : '#ecfdf5'};color:${licenseStatus.plan === 'free_trial' ? '#92400e' : '#047857'};border-color:${licenseStatus.plan === 'free_trial' ? '#fde68a' : '#a7f3d0'};">
              ${escHtml(licBadgeText)}
            </button>
            <button type="button" id="btn-sidebar-update" class="btn btn-soft" style="width:100%;justify-content:space-between;">
              <span>🔄 ${escHtml(t(this.lang, 'appUpdate'))}</span>
              <span class="update-btn-badge" data-upd-badge style="display:none;"></span>
            </button>
            <button type="button" id="btn-logout" class="btn btn-danger-soft" style="width:100%;">🚪 ${escHtml(t(this.lang, 'logout'))}</button>
            <div style="text-align:center;font-size:10.5px;color:#64748b;line-height:1.35;padding-top:2px;">
              Created by <strong style="color:#831843;">Jahagir</strong><br />
              <a href="tel:+9779800961009" class="mono" style="color:#db2777;font-weight:700;text-decoration:none;">+9779800961009</a>
            </div>
          </div>
        </aside>

        <div class="main-column">
          <header class="topbar">
            <div class="topbar-left">
              <button type="button" class="mobile-menu-btn" id="btn-mob-menu" aria-label="Menu">☰</button>
              <div class="topbar-nav-group" role="group" aria-label="Navigation">
                <button type="button" class="topbar-nav-btn" id="btn-nav-back" title="${this.lang === 'ne' ? 'पछाडि (Alt+←)' : 'Back (Alt+←)'}" aria-label="Back" ${this.navIndex <= 0 ? 'disabled' : ''}>←</button>
                <button type="button" class="topbar-nav-btn" id="btn-nav-forward" title="${this.lang === 'ne' ? 'अगाडि (Alt+→)' : 'Forward (Alt+→)'}" aria-label="Forward" ${this.navIndex >= this.navHistory.length - 1 ? 'disabled' : ''}>→</button>
                <button type="button" class="topbar-nav-btn home ${this.route === 'dashboard' ? 'is-home' : ''}" id="btn-nav-home" title="${this.lang === 'ne' ? 'ड्यासबोर्ड (Alt+D)' : 'Dashboard (Alt+D)'}" aria-label="Dashboard">🏠</button>
              </div>
              <div class="page-title">${activeNav.icon} ${escHtml(t(this.lang, activeNav.labelKey))}</div>
            </div>
            <div class="topbar-right">
              <span class="date-pill tabular-nums hide-sm">${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD</span>
              <button type="button" id="btn-topbar-update" class="btn btn-outline btn-sm topbar-update-btn" title="${escHtml(t(this.lang, 'appUpdate'))}" aria-label="${escHtml(t(this.lang, 'appUpdate'))}">
                <span>🔄</span><span class="hide-sm">${escHtml(t(this.lang, 'appUpdate'))}</span><span class="update-btn-badge" data-upd-badge style="display:none;"></span>
              </button>
              <span id="net-status-pill" class="status-pill ${navigator.onLine ? 'online' : 'offline'}">
                ● ${escHtml(navigator.onLine ? t(this.lang, 'online') : t(this.lang, 'offline'))}
              </span>
              <button type="button" id="btn-lang-switch" class="btn btn-soft btn-sm">
                ${this.lang === 'ne' ? 'EN' : 'नेपाली'}
              </button>
            </div>
          </header>

          <main id="view-host" class="content-area ${this.route === 'pos' ? 'pos-mode' : ''}"></main>
        </div>
      </div>`;

    const toggleMenu = (open: boolean) => {
      this.mobileMenuOpen = open;
      document.getElementById('app-sidebar')?.classList.toggle('open', open);
      document.getElementById('mob-backdrop')?.classList.toggle('open', open);
      document.body.classList.toggle('scroll-locked', open);
    };

    document.body.classList.toggle('scroll-locked', this.mobileMenuOpen);
    document.getElementById('btn-mob-menu')?.addEventListener('click', () => toggleMenu(!this.mobileMenuOpen));
    document.getElementById('btn-nav-back')?.addEventListener('click', () => this.goBack());
    document.getElementById('btn-nav-forward')?.addEventListener('click', () => this.goForward());
    document.getElementById('btn-nav-home')?.addEventListener('click', () => this.navigateTo('dashboard'));
    document.getElementById('mob-backdrop')?.addEventListener('click', () => toggleMenu(false));
    document.getElementById('btn-lang-switch')?.addEventListener('click', () => this.setLang(this.lang === 'ne' ? 'en' : 'ne'));
    document.getElementById('btn-logout')?.addEventListener('click', () => this.logout());
    document.getElementById('btn-sidebar-license')?.addEventListener('click', () => {
      toggleMenu(false);
      this.navigateTo('settings');
    });
    document.getElementById('btn-sidebar-update')?.addEventListener('click', () => {
      toggleMenu(false);
      openUpdateModal(this.lang);
    });
    document.getElementById('btn-topbar-update')?.addEventListener('click', () => openUpdateModal(this.lang));

    this.stopUpdateBadge?.();
    this.stopUpdateBadge = subscribeDesktopUpdateBadge((badge) => {
      this.root.querySelectorAll<HTMLElement>('[data-upd-badge]').forEach((el) => {
        if (badge) {
          el.textContent = badge;
          el.style.display = 'inline-flex';
        } else {
          el.textContent = '';
          el.style.display = 'none';
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.navigateTo(btn.dataset.nav!);
      });
    });

    const ctx: AppContext = {
      lang: this.lang,
      settings: this.settings,
      user: this.currentUser,
      navigate: (r) => this.navigateTo(r),
      setLang: (l) => this.setLang(l),
      refreshSettings: async () => {
        await this.loadBootstrapData();
      },
      logout: () => this.logout(),
      toast: showToast,
    };

    const host = document.getElementById('view-host') as HTMLElement;
    switch (this.route) {
      case 'dashboard':
        await renderDashboardView(host, ctx);
        break;
      case 'pos':
        await renderPosView(host, ctx);
        break;
      case 'medicines':
        await renderMedicinesView(host, ctx);
        break;
      case 'bills':
        await renderBillsView(host, ctx);
        break;
      case 'purchases':
        await renderPurchasesView(host, ctx);
        break;
      case 'alerts':
        await renderStockAlertsView(host, ctx);
        break;
      case 'reports':
        await renderReportsView(host, ctx);
        break;
      case 'sync':
        await renderSyncView(host, ctx);
        break;
      case 'backup':
        await renderBackupView(host, ctx);
        break;
      case 'setup':
        await renderAppSetupView(host, ctx);
        break;
      case 'users':
        await renderUsersView(host, ctx);
        break;
      case 'settings':
        await renderSettingsView(host, ctx);
        break;
      case 'audit':
        await renderAuditLogView(host, ctx);
        break;
    }
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  const app = new PharmacyApp(appRoot);
  app.init();
}
