/**
 * Persisted UI color theme manager for PSX Terra.
 * Drives CSS custom properties via data-aq-theme on <html> and notifies
 * canvas-backed UI elements (such as the hotbar slot tiles) to repaint live.
 */

export type UiTheme = 'aero' | 'technozen' | 'dark';

export interface UiThemeOption {
  value: UiTheme;
  label: string;
  swatch: string;
  subtitle: string;
}

export const UI_THEME_OPTIONS: ReadonlyArray<UiThemeOption> = [
  {
    value: 'aero',
    label: 'Frutiger Aero',
    swatch: 'linear-gradient(135deg, #7ed8ff 0%, #1982d1 55%, #0c4f8a 100%)',
    subtitle: 'Blue sky & aqua glass',
  },
  {
    value: 'technozen',
    label: 'Technozen',
    swatch: 'linear-gradient(135deg, #c6f76d 0%, #56bf2b 52%, #1d7524 100%)',
    subtitle: 'Translucent green gel',
  },
  {
    value: 'dark',
    label: 'Dark Glass',
    swatch: 'linear-gradient(135deg, #6e7d8c 0%, #242b33 52%, #0a0d12 100%)',
    subtitle: 'Smoked obsidian glass',
  },
];

const STORAGE_KEY = 'psxterra.uiTheme';

function isValidTheme(v: string | null): v is UiTheme {
  return v === 'aero' || v === 'technozen' || v === 'dark';
}

export function loadUiTheme(): UiTheme {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (isValidTheme(raw)) return raw;
  } catch {
    // Ignore storage access errors in private/restricted iframes
  }
  return 'aero';
}

export function getCurrentUiTheme(): UiTheme {
  if (typeof document === 'undefined') return 'aero';
  const attr = document.documentElement.dataset.aqTheme ?? null;
  return isValidTheme(attr) ? attr : 'aero';
}

export function applyUiTheme(theme: UiTheme, persist = true): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.aqTheme = theme;
  }
  if (persist) {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<UiTheme>('aq-theme-change', { detail: theme }));
  }
}

export function initUiTheme(): UiTheme {
  const theme = loadUiTheme();
  applyUiTheme(theme, false);
  return theme;
}
