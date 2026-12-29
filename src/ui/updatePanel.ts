import { escHtml } from '../services/receiptRenderer';
import type { Language } from '../types';
import { openModal } from './helpers';

const FALLBACK_VERSION = '1.0.0';

function normalizeVersion(v: string | undefined | null): string {
  return String(v || '').trim().replace(/^v/i, '');
}

function compareSemver(a: string, b: string): number {
  const pa = normalizeVersion(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = normalizeVersion(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

type UpdateUiState =
  | {
      mode: 'desktop';
      currentVersion: string;
      latestVersion: string | null;
      status: DesktopUpdateStatus;
      isPackaged: boolean;
      isWindows: boolean;
      supportsOnlineUpdates: boolean;
    }
  | {
      mode: 'web';
      currentVersion: string;
      latestVersion: string | null;
      state: 'idle' | 'checking' | 'current' | 'available' | 'error';
      message?: string;
    };

function getDesktopApi() {
  return window.pharmacyDesktop?.isDesktop ? window.pharmacyDesktop : undefined;
}

function getStatusText(state: UpdateUiState, lang: Language): string {
  if (state.mode === 'desktop') {
    if (!state.isPackaged) {
      return lang === 'ne'
        ? 'अनलाइन/ZIP अपडेट इन्स्टल गरिएको Windows एपमा मात्र चल्छ।'
        : 'Online/ZIP updates run in the installed Windows desktop app.';
    }
    const targetVer = state.latestVersion ? `v${normalizeVersion(state.latestVersion)}` : '';
    const messages: Record<DesktopUpdateStatus['state'], string> = {
      idle: lang === 'ne' ? 'अपडेट जाँच गर्न तयार छ।' : 'Ready to check for updates.',
      checking: lang === 'ne' ? 'अपडेट जाँच हुँदैछ…' : 'Checking for updates…',
      current: lang === 'ne' ? 'एप नवीनतम संस्करणमा छ।' : 'App is up to date.',
      available:
        lang === 'ne'
          ? `नयाँ अपडेट ${targetVer} भेटियो; डाउनलोड हुँदैछ…`
          : `New update ${targetVer} found; downloading…`,
      downloading:
        lang === 'ne'
          ? `अपडेट ${targetVer} डाउनलोड हुँदैछ: ${state.status.percent ?? 0}%`
          : `Downloading ${targetVer}: ${state.status.percent ?? 0}%`,
      downloaded:
        lang === 'ne'
          ? `अपडेट ${targetVer} डाउनलोड भयो; एप पुनः सुरु हुँदैछ…`
          : `Update ${targetVer} downloaded; restarting app…`,
      error: `${lang === 'ne' ? 'अपडेट असफल' : 'Update failed'}: ${state.status.message || 'Unknown error'}`,
      'offline-installing':
        lang === 'ne'
          ? 'इन्स्टलर सुरु हुँदैछ; एप बन्द हुँदैछ…'
          : 'Starting installer; app will close…',
    };
    return messages[state.status.state];
  }

  const latestLabel = state.latestVersion ? `v${normalizeVersion(state.latestVersion)}` : '';
  const webMessages: Record<'idle' | 'checking' | 'current' | 'available' | 'error', string> = {
    idle: lang === 'ne' ? 'अपडेट जाँच गर्न बटन थिच्नुहोस्।' : 'Tap Check Update to verify latest version.',
    checking: lang === 'ne' ? 'अपडेट जाँच हुँदैछ…' : 'Checking for updates…',
    current: lang === 'ne' ? 'एप नवीनतम संस्करणमा छ।' : 'App is up to date.',
    available: latestLabel
      ? lang === 'ne'
        ? `नयाँ संस्करण ${latestLabel} उपलब्ध छ (हालको: v${normalizeVersion(state.currentVersion)})।`
        : `New version ${latestLabel} is available (current: v${normalizeVersion(state.currentVersion)}).`
      : lang === 'ne'
      ? 'नयाँ अपडेट उपलब्ध छ! लागू गर्न रिफ्रेस गर्नुहोस्।'
      : 'New update is ready! Tap Reload to apply.',
    error:
      state.message ||
      (lang === 'ne'
        ? 'अहिले अपडेट जाँच गर्न सकिएन (अफलाइन)।'
        : 'Could not check updates right now (offline).'),
  };
  return webMessages[state.state];
}

function getToneClass(state: UpdateUiState): string {
  if (state.mode === 'desktop') {
    if (state.status.state === 'error') return 'err';
    if (state.status.state === 'current' || state.status.state === 'downloaded') return 'ok';
    if (
      state.status.state === 'available' ||
      state.status.state === 'downloading' ||
      state.status.state === 'offline-installing'
    ) {
      return 'active';
    }
    return '';
  }
  if (state.state === 'error') return 'err';
  if (state.state === 'current') return 'ok';
  if (state.state === 'available') return 'active';
  return '';
}

async function fetchServerVersionInfo(): Promise<{
  currentVersion: string | null;
  latestVersion: string | null;
  checkedOnline: boolean;
}> {
  if (!navigator.onLine) {
    return { currentVersion: null, latestVersion: null, checkedOnline: false };
  }
  try {
    const res = await fetch('/api/update/latest', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as {
        currentVersion?: unknown;
        latestVersion?: unknown;
        checkedOnline?: unknown;
      };
      return {
        currentVersion: typeof data.currentVersion === 'string' ? normalizeVersion(data.currentVersion) : null,
        latestVersion: typeof data.latestVersion === 'string' ? normalizeVersion(data.latestVersion) : null,
        checkedOnline: Boolean(data.checkedOnline),
      };
    }
  } catch {
    // Fallback to /api/health
  }
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) return { currentVersion: null, latestVersion: null, checkedOnline: false };
    const data = (await res.json()) as { version?: unknown };
    const ver = typeof data.version === 'string' ? normalizeVersion(data.version) : null;
    return { currentVersion: ver, latestVersion: null, checkedOnline: false };
  } catch {
    return { currentVersion: null, latestVersion: null, checkedOnline: false };
  }
}

async function checkWebUpdate(fallbackCurrent: string): Promise<{
  state: 'current' | 'available' | 'error';
  currentVersion: string;
  latestVersion: string | null;
}> {
  const serverInfo = await fetchServerVersionInfo();
  const currentVersion = serverInfo.currentVersion || normalizeVersion(fallbackCurrent) || FALLBACK_VERSION;
  const latestVersion = serverInfo.latestVersion || null;
  let swUpdateWaiting = false;

  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update();
        if (reg.waiting || reg.installing) {
          swUpdateWaiting = true;
        }
      }
    } catch {
      // Service worker check can fail on HTTP LAN IP or offline
    }
  }

  if (!navigator.onLine && !serverInfo.currentVersion) {
    return { state: 'error', currentVersion, latestVersion: null };
  }

  if (swUpdateWaiting) {
    return { state: 'available', currentVersion, latestVersion: latestVersion || currentVersion };
  }

  if (latestVersion && compareSemver(latestVersion, currentVersion) > 0) {
    return { state: 'available', currentVersion, latestVersion };
  }

  return { state: 'current', currentVersion, latestVersion };
}

async function reloadWithLatestApp(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // proceed to reload anyway
  }
  window.location.reload();
}

export function mountUpdatePanel(
  container: HTMLElement,
  lang: Language,
  options?: {
    compact?: boolean;
    title?: string;
    showDescription?: boolean;
  }
): () => void {
  const compact = Boolean(options?.compact);
  const desktopApi = getDesktopApi();
  const title = options?.title || (lang === 'ne' ? 'एप अपडेट' : 'App Updates');
  const showDesc = options?.showDescription !== false;

  let current: UpdateUiState = desktopApi
    ? {
        mode: 'desktop',
        currentVersion: FALLBACK_VERSION,
        latestVersion: null,
        status: { state: 'idle', version: FALLBACK_VERSION },
        isPackaged: true,
        isWindows: true,
        supportsOnlineUpdates: true,
      }
    : {
        mode: 'web',
        currentVersion: FALLBACK_VERSION,
        latestVersion: null,
        state: 'idle',
      };

  let busy = false;
  let disposed = false;

  const paint = () => {
    if (disposed || !container.isConnected) return;
    const tone = getToneClass(current);
    const statusText = getStatusText(current, lang);
    const currentBadge = `v${normalizeVersion(current.currentVersion) || FALLBACK_VERSION}`;
    const hasNewerLatest =
      Boolean(current.latestVersion) &&
      compareSemver(current.latestVersion!, current.currentVersion) > 0;
    const progress =
      current.mode === 'desktop' && current.status.state === 'downloading'
        ? Math.max(0, Math.min(100, current.status.percent ?? 0))
        : null;

    const showReloadBtn = current.mode === 'web' && current.state === 'available';
    const checkDisabled =
      busy || (current.mode === 'desktop' && (!current.isPackaged || !current.supportsOnlineUpdates));
    const zipDisabled =
      busy || (current.mode === 'desktop' && (!current.isPackaged || !current.isWindows));

    container.innerHTML = `
      <div class="update-card ${compact ? 'compact' : ''}">
        <div class="update-card-head">
          <div style="min-width:0;">
            <div class="update-card-title">
              <span>🔄 ${escHtml(title)}</span>
              <span class="badge badge-pink mono">${escHtml(currentBadge)}</span>
              ${
                hasNewerLatest
                  ? `<span class="badge badge-green mono">→ v${escHtml(normalizeVersion(current.latestVersion))}</span>`
                  : ''
              }
            </div>
            ${
              showDesc
                ? `<div class="update-card-desc">${
                    desktopApi
                      ? lang === 'ne'
                        ? 'अनलाइन अपडेट जाँच गर्नुहोस् वा आधिकारिक अपडेट ZIP बाट अफलाइन इन्स्टल गर्नुहोस्।'
                        : 'Check online when connected, or install an official update ZIP offline.'
                      : lang === 'ne'
                      ? 'हालको संस्करण र नवीनतम रिलिज तुलना गर्नुहोस् र रिफ्रेस गरी अपडेट गर्नुहोस्।'
                      : 'Compare your current version with the latest release and refresh to apply updates.'
                  }</div>`
                : ''
            }
          </div>
          <span class="update-status-dot ${tone}" aria-hidden="true"></span>
        </div>

        <div class="update-status-text ${tone}">${escHtml(statusText)}</div>

        ${
          progress !== null
            ? `<div class="update-progress" aria-label="Download progress"><div class="update-progress-bar" style="width:${progress}%;"></div></div>`
            : ''
        }

        <div class="update-actions">
          <button type="button" data-upd-action="check" class="btn btn-soft ${compact ? 'btn-sm' : ''}" ${checkDisabled ? 'disabled' : ''}>
            🌐 ${lang === 'ne' ? 'अपडेट जाँच' : 'Check Update'}
          </button>
          ${
            desktopApi
              ? `<button type="button" data-upd-action="zip" class="btn btn-outline ${compact ? 'btn-sm' : ''}" ${zipDisabled ? 'disabled' : ''}>
                  📦 ${lang === 'ne' ? 'ZIP बाट इन्स्टल' : 'Install from ZIP'}
                </button>`
              : showReloadBtn
              ? `<button type="button" data-upd-action="reload" class="btn btn-primary ${compact ? 'btn-sm' : ''}">
                  ↻ ${lang === 'ne' ? 'रिफ्रेस गरी अपडेट' : 'Reload to Update'}
                </button>`
              : `<button type="button" data-upd-action="reload" class="btn btn-outline ${compact ? 'btn-sm' : ''}" ${busy ? 'disabled' : ''}>
                  ↻ ${lang === 'ne' ? 'रिफ्रेस' : 'Refresh App'}
                </button>`
          }
        </div>
        <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #fbcfe8;font-size:11px;color:#64748b;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;">
          <span><strong style="color:#831843;">${lang === 'ne' ? 'बनाउने' : 'Created by'}:</strong> Jahagir</span>
          <a href="tel:+9779800961009" class="mono" style="color:#db2777;font-weight:700;text-decoration:none;">📞 +9779800961009</a>
        </div>
      </div>`;

    container.querySelector<HTMLButtonElement>('[data-upd-action="check"]')?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      if (current.mode === 'desktop' && desktopApi) {
        current = { ...current, status: { state: 'checking', version: current.currentVersion } };
        paint();
        try {
          const res = await desktopApi.checkForUpdates();
          const candidate = normalizeVersion(res?.version);
          if (candidate && compareSemver(candidate, current.currentVersion) > 0) {
            current = { ...current, latestVersion: candidate };
          }
        } catch (err) {
          current = {
            ...current,
            status: {
              state: 'error',
              version: current.currentVersion,
              message: err instanceof Error ? err.message : String(err),
            },
          };
        } finally {
          busy = false;
          paint();
        }
      } else {
        current = {
          mode: 'web',
          currentVersion: current.currentVersion,
          latestVersion: current.latestVersion,
          state: 'checking',
        };
        paint();
        const result = await checkWebUpdate(current.currentVersion);
        current = {
          mode: 'web',
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
          state: result.state,
        };
        busy = false;
        paint();
      }
    });

    container.querySelector<HTMLButtonElement>('[data-upd-action="zip"]')?.addEventListener('click', async () => {
      if (busy || !desktopApi || current.mode !== 'desktop') return;
      busy = true;
      paint();
      try {
        const res = await desktopApi.installUpdateFromZip();
        if (!res.installed) {
          current = { ...current, status: { state: 'idle', version: current.currentVersion } };
        }
      } catch (err) {
        current = {
          ...current,
          status: {
            state: 'error',
            version: current.currentVersion,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      } finally {
        busy = false;
        paint();
      }
    });

    container.querySelector<HTMLButtonElement>('[data-upd-action="reload"]')?.addEventListener('click', () => {
      void reloadWithLatestApp();
    });
  };

  paint();

  let stopListening: (() => void) | null = null;
  if (desktopApi) {
    stopListening = desktopApi.onUpdateStatus((status) => {
      if (disposed || !container.isConnected) {
        stopListening?.();
        return;
      }
      if (current.mode === 'desktop') {
        const incoming = normalizeVersion(status.version);
        const isUpdateTarget =
          status.state === 'available' || status.state === 'downloading' || status.state === 'downloaded';
        current = {
          ...current,
          // NEVER overwrite installed currentVersion with the incoming update version
          latestVersion: isUpdateTarget && incoming ? incoming : current.latestVersion,
          status,
        };
        paint();
      }
    });
    void desktopApi
      .getUpdateInfo()
      .then((info) => {
        if (disposed || !container.isConnected) {
          stopListening?.();
          return;
        }
        const installedVer = normalizeVersion(info.version) || FALLBACK_VERSION;
        const incoming = normalizeVersion(info.status.version);
        const isUpdateTarget =
          info.status.state === 'available' ||
          info.status.state === 'downloading' ||
          info.status.state === 'downloaded';
        current = {
          mode: 'desktop',
          currentVersion: installedVer,
          latestVersion: isUpdateTarget && incoming ? incoming : null,
          isPackaged: info.isPackaged,
          isWindows: info.isWindows,
          supportsOnlineUpdates: info.supportsOnlineUpdates,
          status: info.status,
        };
        paint();
      })
      .catch((err: unknown) => {
        if (disposed || !container.isConnected) return;
        if (current.mode === 'desktop') {
          current = {
            ...current,
            status: {
              state: 'error',
              version: current.currentVersion,
              message: err instanceof Error ? err.message : String(err),
            },
          };
          paint();
        }
      });
  } else {
    void fetchServerVersionInfo().then((info) => {
      if (disposed || !container.isConnected) return;
      if (current.mode === 'web') {
        const curVer = info.currentVersion || current.currentVersion;
        const latestVer = info.latestVersion || null;
        const hasUpdate = Boolean(latestVer && compareSemver(latestVer, curVer) > 0);
        current = {
          ...current,
          currentVersion: curVer,
          latestVersion: latestVer,
          state: hasUpdate ? 'available' : current.state,
        };
        paint();
      }
    });
  }

  return () => {
    disposed = true;
    stopListening?.();
  };
}

export function openUpdateModal(lang: Language): void {
  openModal({
    title: `🔄 ${lang === 'ne' ? 'एप अपडेट' : 'App Updates'}`,
    size: 'sm',
    bodyHtml: '<div id="modal-update-host"></div>',
    onMount(root) {
      const host = root.querySelector<HTMLElement>('#modal-update-host');
      if (host) {
        mountUpdatePanel(host, lang, { showDescription: true });
      }
    },
  });
}

export function subscribeDesktopUpdateBadge(onChange: (badge: string | null) => void): () => void {
  const desktopApi = getDesktopApi();
  if (!desktopApi) {
    onChange(null);
    return () => {};
  }
  const mapBadge = (status: DesktopUpdateStatus): string | null => {
    if (status.state === 'available') return 'NEW';
    if (status.state === 'downloading') return `${status.percent ?? 0}%`;
    if (status.state === 'downloaded') return '↻';
    return null;
  };
  const stop = desktopApi.onUpdateStatus((status) => onChange(mapBadge(status)));
  void desktopApi
    .getUpdateInfo()
    .then((info) => onChange(mapBadge(info.status)))
    .catch(() => onChange(null));
  return stop;
}
