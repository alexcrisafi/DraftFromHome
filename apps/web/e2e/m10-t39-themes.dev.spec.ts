import type { Locator, Page } from "@playwright/test";
import {
  expect,
  groupOf,
  loginAs,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T39, Playwright project "dev": the themes
// «Chiaro» (pergamena) and «Scuro» (D-097, A-083). Token values and
// contrast: apps/web/test/m10-t39-theme-tokens.test.ts. No request leaves
// localhost; drafts are seeded through the API (fixtures.ts).
//
// UI contract:
// - <html data-theme="light|dark"> is always set. The choice is saved on the
//   phone only, localStorage key "dfh-theme", value "light" or "dark".
//   Without a saved (valid) value the theme follows prefers-color-scheme
//   (dark → "dark", otherwise "light").
// - A classic inline script in the <head> of index.html sets data-theme
//   and <meta name="theme-color"> before the <body> is parsed (no flash).
// - <meta name="theme-color"> content is the --color-bg or the
//   --color-surface hex of the active theme (light #f3ead8 / #fbf6ec, dark
//   #121417 / #1c1f24), and changes with the theme.
// - /impostazioni: a region «Tema» (<section aria-label="Tema">, or
//   aria-labelledby a heading «Tema»), above «Esci», with two buttons
//   «Chiaro» and «Scuro» with aria-pressed: the active theme is "true",
//   the other "false". Each at least 44 px tall. A tap applies the theme at
//   once (no reload, no /api request) and saves it.
// - The header logo «DraftFromHome» keeps its accessible name; its «From»
//   is an element of its own in the accent colour (--color-primary).

const PHONE_WIDTH = 390;
const TOUCH_MIN = 44;
const STORAGE_KEY = "dfh-theme";
const SETTINGS_PATH = "/impostazioni";
const SEED_TIMEOUT_MS = 240_000;

type Theme = "light" | "dark";

const THEME_LABEL: Readonly<Record<Theme, string>> = {
  light: "Chiaro",
  dark: "Scuro",
};
// The page background of each theme, as computed by the browser.
const THEME_BG: Readonly<Record<Theme, string>> = {
  light: "rgb(243, 234, 216)",
  dark: "rgb(18, 20, 23)",
};
// Allowed <meta name="theme-color"> values: --color-bg or --color-surface.
const THEME_META: Readonly<Record<Theme, readonly string[]>> = {
  light: ["#f3ead8", "#fbf6ec"],
  dark: ["#121417", "#1c1f24"],
};

// ---- Helpers ----------------------------------------------------------------

async function htmlTheme(page: Page): Promise<string | null> {
  return page.evaluate<string | null>(
    "document.documentElement.getAttribute('data-theme')",
  );
}

async function bodyBackground(page: Page): Promise<string> {
  return page.evaluate<string>(
    "getComputedStyle(document.body).backgroundColor",
  );
}

async function metaThemeColour(page: Page): Promise<string | null> {
  return page.evaluate<string | null>(
    "(() => { const m = document.querySelector('meta[name=\"theme-color\"]'); return m === null ? null : (m.getAttribute('content') || '').trim().toLowerCase(); })()",
  );
}

async function savedTheme(page: Page): Promise<string | null> {
  return page.evaluate<string | null>(
    `localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`,
  );
}

async function expectTheme(page: Page, theme: Theme): Promise<void> {
  await expect.poll(() => htmlTheme(page), "html data-theme").toBe(theme);
  await expect
    .poll(() => bodyBackground(page), "body background")
    .toBe(THEME_BG[theme]);
  await expect
    .poll(
      async () => {
        const content = await metaThemeColour(page);
        return THEME_META[theme].includes(content ?? "") ? "ok" : content;
      },
      `meta theme-color is one of ${THEME_META[theme].join(", ")}`,
    )
    .toBe("ok");
}

function themeRegion(page: Page): Locator {
  return page.getByRole("region", { name: "Tema", exact: true });
}

function themeButton(page: Page, theme: Theme): Locator {
  return themeRegion(page).getByRole("button", {
    name: THEME_LABEL[theme],
    exact: true,
  });
}

async function openSettings(page: Page): Promise<void> {
  await page.goto(SETTINGS_PATH);
  await expect(
    page.getByRole("heading", { level: 1, name: "Impostazioni" }),
  ).toBeVisible();
}

async function expectSelected(page: Page, theme: Theme): Promise<void> {
  const other: Theme = theme === "light" ? "dark" : "light";
  await expect(themeButton(page, theme)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(themeButton(page, other)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
}

// Records data-theme at the moment the <body> element first exists: an
// inline script in <head> has run by then, a React effect has not.
const THEME_AT_BODY_SCRIPT = `(() => {
  const record = () => {
    if (document.body !== null && !("__themeAtBody" in window)) {
      window.__themeAtBody = document.documentElement.getAttribute("data-theme");
      return true;
    }
    return false;
  };
  if (record()) return;
  const observer = new MutationObserver(() => {
    if (record()) observer.disconnect();
  });
  observer.observe(document, { childList: true, subtree: true });
})();`;

async function themeAtFirstBody(page: Page): Promise<string | null> {
  return page.evaluate<string | null>(
    "'__themeAtBody' in window ? window.__themeAtBody : 'not recorded'",
  );
}

async function expectNoHorizontalScroll(
  page: Page,
  label: string,
): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, `${label}: scrollWidth`).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// ---- AC1: the logo ----------------------------------------------------------

test.describe("M10-T39 logo", () => {
  test("M10-T39-AC1: in the logo «From» has the accent colour, in both themes", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_logo"));
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate(
        `localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(theme)})`,
      );
      await page.goto("/");
      await expectTheme(page, theme);
      const brand = page
        .getByRole("banner")
        .getByRole("link", { name: "DraftFromHome", exact: true });
      await expect(brand).toBeVisible();
      const from = brand.getByText("From", { exact: true });
      await expect(from, `${theme}: «From» on its own`).toHaveCount(1);
      const [fromColour, accent, draftColour] = await page.evaluate<string[]>(
        `(() => {
          const brand = document.querySelector("header a[href='/']");
          const from = [...brand.querySelectorAll("*")].find((e) => e.textContent.trim() === "From");
          const probe = document.createElement("span");
          probe.style.color = "var(--color-primary)";
          document.body.appendChild(probe);
          const accent = getComputedStyle(probe).color;
          probe.remove();
          return [from ? getComputedStyle(from).color : "", accent, getComputedStyle(brand).color];
        })()`,
      );
      expect(fromColour, `${theme}: «From» colour`).toBe(accent);
      expect(draftColour, `${theme}: rest of the logo`).not.toBe(accent);
    }
  });
});

// ---- AC2: the choice in «Impostazioni» --------------------------------------

test.describe("M10-T39 theme choice in Impostazioni", () => {
  test.use({ colorScheme: "light" });

  test("M10-T39-AC2: «Tema» has «Chiaro» and «Scuro» (aria-pressed, ≥ 44 px), above «Esci»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_ui"));
    await openSettings(page);
    const region = themeRegion(page);
    await expect(region).toBeVisible();
    await expect(region.getByText("Tema", { exact: true })).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      const button = themeButton(page, theme);
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("aria-pressed", /^(true|false)$/);
      const box = await button.boundingBox();
      expect(
        box?.height ?? 0,
        `${THEME_LABEL[theme]} height`,
      ).toBeGreaterThanOrEqual(TOUCH_MIN);
    }
    // «Esci» stays the last button of <main> (M10-T33).
    const logout = page.getByRole("button", { name: "Esci", exact: true });
    const logoutBox = await logout.boundingBox();
    const darkBox = await themeButton(page, "dark").boundingBox();
    expect(logoutBox).not.toBeNull();
    expect(darkBox).not.toBeNull();
    expect((darkBox?.y ?? 0) < (logoutBox?.y ?? 0), "Tema above Esci").toBe(
      true,
    );
  });

  test("M10-T39-AC2: a tap on «Scuro» then «Chiaro» changes the theme at once, without reload and without /api requests", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_tap"));
    await openSettings(page);
    await page.waitForLoadState("networkidle");
    await expectTheme(page, "light");
    await expectSelected(page, "light");

    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) {
        apiRequests.push(`${request.method()} ${request.url()}`);
      }
    });
    let navigations = 0;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations += 1;
    });
    await page.evaluate("window.__noReload = true");

    await themeButton(page, "dark").click();
    await expectTheme(page, "dark");
    await expectSelected(page, "dark");
    expect(await savedTheme(page)).toBe("dark");

    await themeButton(page, "light").click();
    await expectTheme(page, "light");
    await expectSelected(page, "light");
    expect(await savedTheme(page)).toBe("light");

    expect(await page.evaluate<boolean>("window.__noReload === true")).toBe(
      true,
    );
    expect(navigations, "no navigation").toBe(0);
    expect(apiRequests, "no request to the server").toEqual([]);
  });

  test("M10-T39-AC2: the choice stays after a reload and applies on every page", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_keep"));
    await openSettings(page);
    await themeButton(page, "dark").click();
    await expectTheme(page, "dark");

    await page.reload();
    await expectTheme(page, "dark");
    await expectSelected(page, "dark");

    for (const path of ["/", "/gruppi/nuovo", "/non-esiste"]) {
      await page.goto(path);
      await expectTheme(page, "dark");
    }

    await openSettings(page);
    await themeButton(page, "light").click();
    await page.goto("/");
    await expectTheme(page, "light");
  });
});

// ---- AC3: the phone setting, before the first paint -------------------------

test.describe("M10-T39 theme from the phone (dark)", () => {
  test.use({ colorScheme: "dark" });

  test("M10-T39-AC3: without a saved choice a dark phone gets «Scuro», selected in Impostazioni, with the meta theme-color", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_osdark"));
    expect(await savedTheme(page)).toBeNull();
    await expectTheme(page, "dark");
    await openSettings(page);
    await expectTheme(page, "dark");
    await expectSelected(page, "dark");
  });

  test("M10-T39-AC3: a saved «Chiaro» wins over a dark phone", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_override"));
    await openSettings(page);
    await themeButton(page, "light").click();
    await page.reload();
    await expectTheme(page, "light");
    await expectSelected(page, "light");
  });

  test("M10-T39-AC3: the theme is on <html> before the <body> exists (no flash), also logged out", async ({
    page,
  }) => {
    await page.addInitScript(THEME_AT_BODY_SCRIPT);
    await page.goto("/");
    await expect(
      page.getByRole("link", { name: "Entra con Discord" }),
    ).toBeVisible();
    expect(await themeAtFirstBody(page), "data-theme at first body").toBe(
      "dark",
    );
    await expectTheme(page, "dark");
  });
});

test.describe("M10-T39 theme from the phone (light)", () => {
  test.use({ colorScheme: "light" });

  test("M10-T39-AC3: without a saved choice a light phone gets «Chiaro», selected in Impostazioni, with the meta theme-color", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_oslight"));
    expect(await savedTheme(page)).toBeNull();
    await expectTheme(page, "light");
    await openSettings(page);
    await expectSelected(page, "light");
  });

  test("M10-T39-AC3: a saved «Scuro» is applied before the <body> exists, with its meta theme-color", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_nofl"));
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, "dark")`,
    );
    await page.addInitScript(THEME_AT_BODY_SCRIPT);
    await page.goto(SETTINGS_PATH);
    await expect(
      page.getByRole("heading", { level: 1, name: "Impostazioni" }),
    ).toBeVisible();
    expect(await themeAtFirstBody(page), "data-theme at first body").toBe(
      "dark",
    );
    await expectTheme(page, "dark");
    await expectSelected(page, "dark");
  });

  test("M10-T39-AC3: a saved value that is not a theme is ignored: the phone setting applies", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t39_bad"));
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, "purple")`,
    );
    await page.goto("/");
    await expectTheme(page, "light");
  });
});

// ---- AC5: no horizontal scroll on the main pages, both themes ---------------

test.describe("M10-T39 main pages in both themes", () => {
  test.setTimeout(SEED_TIMEOUT_MS * 2);

  test("M10-T39-AC5: at 390×844 home, playgroup, lobby, table, pick, «Le tue carte», deck, matches and settings have no horizontal scroll in light and dark", async ({
    page,
    openContext,
  }) => {
    const done = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t39",
    });
    const group = groupOf(done);
    const running = await seedRunningDraft({
      page: group.admin.page,
      openContext,
      players: 2,
      group,
    });
    const lobby = await seedLobbyDraft({
      page: group.admin.page,
      openContext,
      members: 1,
      group,
    });
    const viewer = group.admin.page;
    const d = (id: string, rest = ""): string =>
      `/d/${encodeURIComponent(id)}${rest}`;
    const pages: readonly (readonly [string, string])[] = [
      ["home", "/"],
      ["playgroup", `/g/${encodeURIComponent(done.groupId)}`],
      ["lobby", d(lobby.draftId)],
      ["table", d(running.draftId)],
      ["pick", d(running.draftId, "/pick")],
      ["Le tue carte", d(done.draftId, "/pool")],
      ["deck", d(done.draftId, "/deck")],
      ["matches", d(done.draftId, "/matches")],
      ["settings", SETTINGS_PATH],
    ];

    for (const theme of ["light", "dark"] as const) {
      await viewer.evaluate(
        `localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(theme)})`,
      );
      for (const [label, path] of pages) {
        await viewer.goto(path);
        await expect(
          viewer.locator("main h1").first(),
          `${theme} ${label}: loaded`,
        ).toBeAttached();
        await viewer.waitForLoadState("networkidle");
        await expectTheme(viewer, theme);
        await expectNoHorizontalScroll(viewer, `${theme} ${label}`);
      }
    }
  });
});
