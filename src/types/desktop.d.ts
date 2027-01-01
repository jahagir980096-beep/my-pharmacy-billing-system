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
    chooseBackupFolder?: (currentPath?: string) => Promise<{ canceled: boolean; folderPath: string | null }>;
    openBackupFolder?: (folderPath?: string) => Promise<{ ok: boolean; folderPath?: string; error?: string }>;
    pickRestoreFile?: (defaultFolder?: string) => Promise<{
      canceled: boolean;
      fileName?: string;
      fullPath?: string;
      base64Data?: string;
    }>;
  };
}
