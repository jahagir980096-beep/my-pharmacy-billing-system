interface DesktopUpdateStatus {
  state: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'error' | 'offline-installing';
  version: string;
  percent?: number;
  message?: string;
}

interface Window {
  pharmacyDesktop?: {
    platform: string;
    isDesktop: boolean;
    getUpdateInfo: () => Promise<{
      version: string;
      isPackaged: boolean;
      isWindows: boolean;
      supportsOnlineUpdates: boolean;
      status: DesktopUpdateStatus;
    }>;
    checkForUpdates: () => Promise<{ version: string }>;
    installUpdateFromZip: () => Promise<{ installed: boolean }>;
    onUpdateStatus: (callback: (status: DesktopUpdateStatus) => void) => () => void;
  };
}
