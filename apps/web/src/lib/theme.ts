export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'nexora-theme';

export function isValidTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

export function resolveInitialTheme(
  storedTheme: string | null | undefined,
  prefersDark: boolean
): Theme {
  if (isValidTheme(storedTheme)) {
    return storedTheme;
  }
  return prefersDark ? 'dark' : 'light';
}

/**
 * Synchronous inline script executed before first paint to avoid
 * light/dark theme flash (FOUC) during initial hydration.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var k='${THEME_STORAGE_KEY}';var s=window.localStorage.getItem(k);var d=window.matchMedia('(prefers-color-scheme: dark)').matches;var t=(s==='light'||s==='dark')?s:(d?'dark':'light');var r=document.documentElement;r.classList.toggle('dark',t==='dark');r.dataset.theme=t;r.style.colorScheme=t;}catch(_){}})();`;
