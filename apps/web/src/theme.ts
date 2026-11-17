// The theme of the interface (D-097, A-083): «Chiaro» or «Scuro». The choice
// is saved on the phone only. The inline script in index.html applies it
// before the first paint; this module reads and changes it afterwards.

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "dfh-theme";

export function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

function savedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

function phoneTheme(): Theme {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

// The saved choice, else the phone setting.
export function currentTheme(): Theme {
  return savedTheme() ?? phoneTheme();
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  // The page background of the theme (--color-bg), so styles.css stays the
  // only place of the colours.
  const background = getComputedStyle(document.documentElement)
    .getPropertyValue("--color-bg")
    .trim();
  if (background !== "") {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", background);
  }
}

// Applies the theme at once and saves it. No request.
export function setTheme(theme: Theme): void {
  applyTheme(theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage may be blocked: the theme still applies for this visit.
  }
}
