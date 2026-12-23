export const SEMANTIC_STATES = ['success', 'warn', 'danger', 'info', 'muted'] as const;
export type SemanticState = (typeof SEMANTIC_STATES)[number];

export interface StateTokenTriple {
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
}

export const DARK_BASE_TOKENS = {
  '--bg': '#0d1015',
  '--surface': '#141820',
  '--surface-2': '#1a202b',
  '--border': '#252c3a',
  '--text': '#e9edf5',
  '--muted': '#8f9bb0',
  '--accent': '#60a5fa',
  '--pos': '#34d399',
  '--neg': '#f87171',
  '--warn': '#fbbf24',
  '--watch': '#a78bfa',
} as const;

export const DARK_SEMANTIC_TOKENS: Record<SemanticState, StateTokenTriple> = {
  success: { fg: '#bbf7d0', bg: '#14532d', border: '#22c55e' },
  warn: { fg: '#fef08a', bg: '#422006', border: '#f59e0b' },
  danger: { fg: '#fecaca', bg: '#7f1d1d', border: '#ef4444' },
  info: { fg: '#bfdbfe', bg: '#1e3a8a', border: '#3b82f6' },
  muted: { fg: '#cbd5e1', bg: '#1e293b', border: '#475569' },
};

export const LIGHT_BASE_TOKENS = {
  '--bg': '#f8fafc',
  '--surface': '#ffffff',
  '--surface-2': '#f1f5f9',
  '--border': '#e2e8f0',
  '--text': '#0f172a',
  '--muted': '#475569',
  '--accent': '#1d4ed8',
  '--pos': '#15803d',
  '--neg': '#b91c1c',
  '--warn': '#92400e',
  '--watch': '#6d28d9',
} as const;

export const LIGHT_SEMANTIC_TOKENS: Record<SemanticState, StateTokenTriple> = {
  success: { fg: '#166534', bg: '#dcfce7', border: '#16a34a' },
  warn: { fg: '#854d0e', bg: '#fef9c3', border: '#ca8a04' },
  danger: { fg: '#991b1b', bg: '#fee2e2', border: '#dc2626' },
  info: { fg: '#1e40af', bg: '#dbeafe', border: '#2563eb' },
  muted: { fg: '#475569', bg: '#f1f5f9', border: '#cbd5e1' },
};

export const THEME_STORAGE_KEY = 'audit-theme';

export function renderThemeToggle(): string {
  return '<button type="button" class="theme-toggle" data-theme-toggle aria-pressed="false" aria-label="Toggle color theme" title="Toggle dark/light theme">Light</button>';
}

/** Synchronous, no-codegen-safe <head> script that restores theme before first paint. */
export function renderThemeBootScript(
  lightThemeColor: string = LIGHT_BASE_TOKENS['--surface'],
): string {
  return (
    "<script>(()=>{try{const t=localStorage.getItem('" +
    THEME_STORAGE_KEY +
    "');if(t==='light'||t==='dark'){document.documentElement.dataset.theme=t;const m=document.querySelector('meta[name=\"theme-color\"]');if(m&&t==='light')m.setAttribute('content','" +
    lightThemeColor +
    "');}}catch{}})();</script>"
  );
}

/** Browser JS snippet wired into dashboard and PPM dossier shells for click + cross-tab sync. */
export function buildThemeToggleJs(
  darkThemeColor: string = DARK_BASE_TOKENS['--surface'],
  lightThemeColor: string = LIGHT_BASE_TOKENS['--surface'],
): string {
  return `
  const THEME_KEY = '${THEME_STORAGE_KEY}';
  const DARK_THEME_COLOR = '${darkThemeColor}';
  const LIGHT_THEME_COLOR = '${lightThemeColor}';
  const applyTheme = (mode) => {
    const theme = mode === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? LIGHT_THEME_COLOR : DARK_THEME_COLOR);
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      const isLight = theme === 'light';
      btn.setAttribute('aria-pressed', isLight ? 'true' : 'false');
      btn.textContent = isLight ? 'Dark' : 'Light';
    });
  };
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore storage restrictions */ }
    });
  });
  window.addEventListener('storage', (ev) => {
    if (ev.key === THEME_KEY && (ev.newValue === 'light' || ev.newValue === 'dark')) {
      applyTheme(ev.newValue);
    }
  });`;
}
