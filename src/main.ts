import { createDefaultShopSettings, db } from './db/database';
import { t } from './i18n/translations';
import { escHtml } from './services/receiptRenderer';
import { getSavedServerUrl, performFullBidirectionalSync } from './services/syncService';
import type { Language, ShopSettings, User } from './types';
import { getTodayDualDate } from './utils/bsCalendar';
import { renderAuthScreen } from './ui/authView';
import { renderBackupView } from './ui/backupView';
import { renderBillsView } from './ui/billsView';
import { renderDashboardView } from './ui/dashboardView';
import { showToast, type AppContext } from './ui/helpers';
import { renderMedicinesView } from './ui/medicinesView';
import { renderPosView } from './ui/posView';
import { renderPurchasesView } from './ui/purchasesView';
import { renderReportsView } from './ui/reportsView';
import { renderAuditLogView, renderSettingsView, renderUsersView } from './ui/settingsUsersAuditView';
import { renderStockAlertsView } from './ui/stockAlertsView';
import { isAutoSyncEnabled, renderSyncView } from './ui/syncView';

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
  private mobileMenuOpen = false;
  private syncTimer: number | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    try {
      const savedLang = localStorage.getItem(LANG_KEY);
      if (savedLang === 'en' || savedLang === 'ne') this.lang = savedLang;
    } catch {}
  }

  async init(): Promise<void> {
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

    await this.loadBootstrapData();

    // Auto-sync interval (30s) when enabled and paired
    this.syncTimer = window.setInterval(() => {
      if (this.currentUser && isAutoSyncEnabled() && navigator.onLine) {
        performFullBidirectionalSync(getSavedServerUrl()).catch(() => {});
      }
    }, 30000);

    this.render();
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

  private logout() {
    this.currentUser = null;
    try {
      sessionStorage.removeItem(SESSION_USER_KEY);
    } catch {}
    this.render();
  }

  private async render(): Promise<void> {
    if (!this.settings.setupCompleted || this.users.length === 0) {
      renderAuthScreen({
        container: this.root,
        mode: 'setup',
        settings: this.settings,
        users: this.users,
        lang: this.lang,
        onLangChange: (l) => this.setLang(l),
        onAuthenticated: async (u, updatedShop) => {
          this.currentUser = u;
          if (updatedShop) this.settings = updatedShop;
          this.users = await db.getAll('users');
          try {
            sessionStorage.setItem(SESSION_USER_KEY, u.id);
          } catch {}
          this.route = 'dashboard';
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
        onAuthenticated: (u) => {
          this.currentUser = u;
          try {
            sessionStorage.setItem(SESSION_USER_KEY, u.id);
          } catch {}
          this.route = 'dashboard';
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

          <div class="sidebar-footer">
            <button type="button" id="btn-logout" class="btn btn-danger-soft" style="width:100%;">🚪 ${escHtml(t(this.lang, 'logout'))}</button>
          </div>
        </aside>

        <div class="main-column">
          <header class="topbar">
            <div class="topbar-left">
              <button type="button" class="mobile-menu-btn" id="btn-mob-menu" aria-label="Menu">☰</button>
              <div class="page-title">${activeNav.icon} ${escHtml(t(this.lang, activeNav.labelKey))}</div>
            </div>
            <div class="topbar-right">
              <span class="date-pill tabular-nums hide-sm">${escHtml(today.bs)} BS • ${escHtml(today.ad)} AD</span>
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
    document.getElementById('mob-backdrop')?.addEventListener('click', () => toggleMenu(false));
    document.getElementById('btn-lang-switch')?.addEventListener('click', () => this.setLang(this.lang === 'ne' ? 'en' : 'ne'));
    document.getElementById('btn-logout')?.addEventListener('click', () => this.logout());

    this.root.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.route = btn.dataset.nav!;
        this.mobileMenuOpen = false;
        document.body.classList.remove('scroll-locked');
        window.scrollTo(0, 0);
        this.render();
      });
    });

    const ctx: AppContext = {
      lang: this.lang,
      settings: this.settings,
      user: this.currentUser,
      navigate: (r) => {
        this.route = r;
        this.mobileMenuOpen = false;
        document.body.classList.remove('scroll-locked');
        window.scrollTo(0, 0);
        this.render();
      },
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
