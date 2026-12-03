export const STORAGE_KEYS = {
  WALLET_CONNECTOR: 'norosi-wallet-connector',
  WALLET_CONNECTED: 'norosi-wallet-connected',
  WAGMI_STORAGE: 'norosi-wagmi',
  AUTH_META: 'norosi_auth_meta',
  // Sticky hint of last successfully-connected connector ID. NEVER cleared on
  // auto-reconnect failure — only overwritten on next successful connect.
  // (Originally consumed by the Issue #100 AR popup-wallet guard, retired in
  // #286 with the ONNX /ar route; kept because the semantics below still
  // matter for reconnect-target selection.)
  // Note: WALLET_CONNECTOR (used by useWalletReconnect) is cleared by
  // useConnectionPersistence when isConnected goes false — correct for
  // reconnect-target selection, but breaks UX guard fallback. Hence this
  // separate sticky key.
  LAST_CONNECTOR_HINT: 'norosi-wallet-connector-hint',
} as const;

export type StorageKeys = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

export const safeStorage = {
  getItem: (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
      return localStorage.getItem(key);
    } catch (error) {
      console.warn(`Failed to read from localStorage: ${error}`);
      return null;
    }
  },

  setItem: (key: string, value: string): void => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      console.warn(`Failed to write to localStorage: ${error}`);
    }
  },

  removeItem: (key: string): void => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(key);
    } catch (error) {
      console.warn(`Failed to remove from localStorage: ${error}`);
    }
  },
};
