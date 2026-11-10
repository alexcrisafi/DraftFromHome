import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  expect,
  loginAs,
  pickViaApi,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T15 part c, Playwright project "dev": one back
// link «← <page>» on every page under another, one X for the panels over a
// page, and a light frame around the app (D-073, D-074, A-069, DEV-017; they
// reword M4-T4-AC2, AC9, AC13 and M10-T11-AC7). The drafts are seeded and
// played through the API (fixtures.ts): no request leaves localhost. Some
// tests answer one API call with a 500 in the browser to reach the error
// states.
//
// UI contract (texts in Italian):
// - Back link (AC14): one element `a.back-link` per page, in <main>, before
//   the h1 in the document and above it on screen (on a page without h1,
//   before and above the first role="alert"). Visible text «← <arrival>»,
//   the «←» in an aria-hidden element; accessible name (aria-label) and
//   href:
//     «← Home»              «Torna alla home»            /
//     «← <playgroup name>»  «Torna al playgroup <name>»  /g/<groupId>
//     «← Tavolo»            «Torna al tavolo»            /d/<draftId>
//   Same left edge, font family, size and weight and colour on every page;
//   at least 44 px tall.
//   «← Home»: /g/<id>, /gruppi/nuovo, /impostazioni, /invite/<token> with a
//   session, the 404 page, «Playgroup non trovato» (/g/<unknown> and
//   /g/<unknown>/stats), the stats load error, «Draft non trovato»
//   (/d/<unknown>).
//   «← <playgroup>»: /d/<id> and /g/<id>/stats (the name comes from
//   GET /api/drafts/:id and GET /api/groups/:id/stats, DEV-017).
//   «← Tavolo»: /d/<id>/pick (pack, waiting, not a player, load error; a
//   finished draft goes to the table, M10-T25-AC4), /pool, /pools, /deck, /matches, /replay, and their error states
//   (403, 409, load error).
//   No back link on the home, nor on /invite/<token> without a session.
// - Old links (AC15): no link or button whose visible text is «Torna al
//   tavolo», «Torna ai tuoi gruppi», «Torna ai tuoi playgroup», «Torna al
//   gruppo», «Torna al playgroup», «Torna alla home» or «Vai al tavolo» on
//   those pages; no link named «Vai al tavolo», «Torna ai tuoi playgroup»,
//   «Torna al playgroup» (exact) either. The home keeps «Vai al tavolo» for
//   a waiting draft (M10-T1-AC7).
// - X (AC16): the menu ☰ (dialog «Menu»), «Le mie carte» (dialog «Le mie
//   carte», from the pick and from the table) and the single card view of
//   the pick each have one `button.close-button` named «Chiudi il menu»,
//   «Chiudi le mie carte», «Chiudi la carta»: ≥ 44×44, same size, glyph,
//   colour and font size, at the top right of its panel (for the single
//   view: right side of <main>, above the card frame). Esc closes and the
//   focus goes back to ☰, to «Le mie carte (N)», or to the grid card that
//   was on screen. No button «Chiudi» nor «Torna alla vista d'insieme».
// - Frame (AC17): the app root `.app`. Wider than 480 px: at most 480 px
//   wide, centred, a 1 px border in --color-border on every side, 16 px
//   radius on every corner, a box-shadow, and a page background (body)
//   darker than the column. At 390×844: no border, radius nor shadow, the
//   full 390 px width, no horizontal scroll, and text contrast ≥ 4.5:1.

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const WIDE_WIDTH = 1024;
const WIDE_HEIGHT = 768;
const COLUMN_MAX = 480;
const FRAME_RADIUS = "16px";
const TOUCH_MIN = 44;
const MIN_CONTRAST = 4.5;
// The X sits in the top right corner of its panel, within its padding.
const CORNER_SLACK = 32;
// Seeding drafts through the API takes a while.
const SEED_TIMEOUT_MS = 240_000;

const HOME_HEADING = "I tuoi playgroup";
const ARROW = "←";

type Box = { x: number; y: number; width: number; height: number };

// ---- Expected back links ----------------------------------------------------

type BackTarget = { text: string; name: string; href: string };

const HOME_BACK: BackTarget = {
  text: "Home",
  name: "Torna alla home",
  href: "/",
};

function playgroupBack(groupName: string, groupId: string): BackTarget {
  return {
    text: groupName,
    name: `Torna al playgroup ${groupName}`,
    href: `/g/${groupId}`,
  };
}

function tableBack(draftId: string): BackTarget {
  return { text: "Tavolo", name: "Torna al tavolo", href: `/d/${draftId}` };
}

// One page to visit: who visits it, where, what shows it is loaded, and
// which back link it must have. `prepare` installs an API error before the
// visit and returns its cleanup.
type PageCase = {
  label: string;
  page: Page;
  path: string;
  ready: (page: Page) => Locator;
  back: BackTarget;
  prepare?: (page: Page) => Promise<() => Promise<void>>;
};

// ---- Locators ---------------------------------------------------------------

function backLinks(page: Page): Locator {
  return page.locator(".back-link");
}

function heading(name: string | RegExp): (page: Page) => Locator {
  return (page) =>
    page.getByRole("heading", {
      level: 1,
      name,
      exact: typeof name === "string",
    });
}

function alertText(text: RegExp): (page: Page) => Locator {
  return (page) => page.getByRole("alert").filter({ hasText: text });
}

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

function pickedDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Le mie carte", exact: true });
}

function myCardsButton(page: Page, count: number): Locator {
  return page.getByRole("button", {
    name: `Le mie carte (${count})`,
    exact: true,
  });
}

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]");
}

function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function closeX(scope: Page | Locator, name: string): Locator {
  return scope.getByRole("button", { name, exact: true });
}

// ---- Page globals (the e2e tsconfig has no DOM types) -----------------------

type StyleLike = { getPropertyValue(property: string): string };
type RectLike = { left: number; top: number; width: number; height: number };
type ElementLike = {
  getBoundingClientRect(): RectLike;
  parentElement: ElementLike | null;
  compareDocumentPosition(other: unknown): number;
};
type PageGlobals = {
  getComputedStyle(target: unknown): StyleLike;
  document: {
    body: unknown;
    documentElement: unknown;
    elementsFromPoint(x: number, y: number): ElementLike[];
  };
};

async function boxOf(target: Locator, label: string): Promise<Box> {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box ?? { x: 0, y: 0, width: 0, height: 0 };
}

async function styleOf(
  target: Locator,
  properties: readonly string[],
): Promise<Record<string, string>> {
  return target.evaluate((element, names) => {
    const page = globalThis as unknown as PageGlobals;
    const style = page.getComputedStyle(element);
    const out: Record<string, string> = {};
    for (const name of names) {
      out[name] = style.getPropertyValue(name).trim();
    }
    return out;
  }, properties);
}

async function rootVariable(page: Page, name: string): Promise<string> {
  return page.evaluate((variable) => {
    const globals = globalThis as unknown as PageGlobals;
    return globals
      .getComputedStyle(globals.document.documentElement)
      .getPropertyValue(variable)
      .trim();
  }, name);
}

// True when `first` comes before `second` in the document.
async function comesBefore(first: Locator, second: Locator): Promise<boolean> {
  const handle = await second.elementHandle();
  if (handle === null) {
    throw new Error("second element not found");
  }
  // 4: Node.DOCUMENT_POSITION_FOLLOWING.
  return first.evaluate(
    (a, b) =>
      ((a as unknown as ElementLike).compareDocumentPosition(b) & 4) !== 0,
    handle,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---- Colours (as in m10-t13-table-essentials) -------------------------------

type Rgba = { r: number; g: number; b: number; a: number };

function parseColour(text: string): Rgba | null {
  const match =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
      text.trim(),
    );
  if (match === null) {
    return text.trim() === "transparent" ? { r: 0, g: 0, b: 0, a: 0 } : null;
  }
  const alphaText = match[4];
  let a = 1;
  if (alphaText !== undefined) {
    a = alphaText.endsWith("%")
      ? parseFloat(alphaText) / 100
      : parseFloat(alphaText);
  }
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a };
}

function requireColour(text: string, what: string): Rgba {
  const colour = parseColour(text);
  if (colour === null) {
    throw new Error(`${what}: not an rgb colour: ${text}`);
  }
  return colour;
}

// "#d9d7d0" → rgb.
function hexColour(text: string): Rgba {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text.trim());
  if (match === null) {
    throw new Error(`not a #rrggbb colour: ${text}`);
  }
  return {
    r: parseInt(match[1] ?? "0", 16),
    g: parseInt(match[2] ?? "0", 16),
    b: parseInt(match[3] ?? "0", 16),
    a: 1,
  };
}

function over(top: Rgba, bottom: Rgba): Rgba {
  return {
    r: top.a * top.r + (1 - top.a) * bottom.r,
    g: top.a * top.g + (1 - top.a) * bottom.g,
    b: top.a * top.b + (1 - top.a) * bottom.b,
    a: 1,
  };
}

// WCAG 2 relative luminance and contrast ratio.
function luminance(colour: Rgba): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(colour.r) +
    0.7152 * channel(colour.g) +
    0.0722 * channel(colour.b)
  );
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// The text colour and the background colours under the centre of the text,
// top first: the element and its ancestors that the hit test skips, then
// what elementsFromPoint finds.
async function coloursAt(
  text: Locator,
): Promise<{ colour: string; layers: string[] }> {
  return text.evaluate((element) => {
    const page = globalThis as unknown as PageGlobals;
    const start = element as unknown as ElementLike;
    const rect = start.getBoundingClientRect();
    const hits = page.document.elementsFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    const above: ElementLike[] = [];
    for (
      let item: ElementLike | null = start;
      item !== null && !hits.includes(item);
      item = item.parentElement
    ) {
      above.push(item);
    }
    const layers = [...above, ...hits].map((item) =>
      page.getComputedStyle(item).getPropertyValue("background-color"),
    );
    return {
      colour: page.getComputedStyle(start).getPropertyValue("color"),
      layers,
    };
  });
}

async function contrastOnBackground(text: Locator): Promise<number> {
  const { colour, layers } = await coloursAt(text);
  const parsed = layers.map((layer) => requireColour(layer, "background"));
  const firstOpaque = parsed.findIndex((layer) => layer.a >= 1);
  const stack = firstOpaque < 0 ? parsed : parsed.slice(0, firstOpaque + 1);
  // The canvas is white under everything.
  let background: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...stack].reverse()) {
    background = over(layer, background);
  }
  const foreground = over(requireColour(colour, "text colour"), background);
  return contrast(foreground, background);
}

async function expectNoHorizontalScroll(
  page: Page,
  width: number,
): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const value of widths) {
    expect(value, "no horizontal scroll").toBeLessThanOrEqual(width);
  }
}

// ---- Seeding ----------------------------------------------------------------

type GroupDetail = { id: string; name: string };

async function groupNameOf(page: Page, groupId: string): Promise<string> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as GroupDetail).name;
}

async function createGroupViaApi(page: Page): Promise<GroupDetail> {
  const name = `Draffettari ${crypto.randomUUID().slice(0, 6)}`;
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as GroupDetail;
}

async function createInviteViaApi(
  page: Page,
  groupId: string,
): Promise<string> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

async function newLoggedInPage(
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<Page> {
  const page = await (await openContext()).newPage();
  await loginAs(page, uniqueUserName(prefix));
  return page;
}

// Answers one API path with a 500 until the cleanup runs.
function serverError(
  path: string,
): (page: Page) => Promise<() => Promise<void>> {
  return async (page) => {
    const pattern = `**${path}`;
    const handler = async (route: {
      fulfill(options: {
        status: number;
        contentType: string;
        body: string;
      }): Promise<void>;
    }) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    };
    await page.route(pattern, handler);
    return async () => {
      await page.unroute(pattern, handler);
    };
  };
}

const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";

// Pages with «← Home»: a playgroup, its new-playgroup and settings pages,
// the invite page with a session and the error pages outside the table.
async function homeBackCases(
  page: Page,
  openContext: () => Promise<BrowserContext>,
): Promise<PageCase[]> {
  await loginAs(page, uniqueUserName("m10t15c_home"));
  const group = await createGroupViaApi(page);
  const token = await createInviteViaApi(page, group.id);
  const guest = await newLoggedInPage(openContext, "m10t15c_guest");
  return [
    {
      label: "/g/<id>",
      page,
      path: `/g/${group.id}`,
      ready: heading(group.name),
      back: HOME_BACK,
    },
    {
      label: "/gruppi/nuovo",
      page,
      path: "/gruppi/nuovo",
      ready: heading("Nuovo playgroup"),
      back: HOME_BACK,
    },
    {
      label: "/impostazioni",
      page,
      path: "/impostazioni",
      ready: heading("Impostazioni"),
      back: HOME_BACK,
    },
    {
      label: "invite page with a session",
      page: guest,
      path: `/invite/${token}`,
      ready: heading("Invito a un playgroup"),
      back: HOME_BACK,
    },
    {
      label: "404 page",
      page,
      path: "/questa-pagina-non-esiste",
      ready: heading("Pagina non trovata"),
      back: HOME_BACK,
    },
    {
      label: "playgroup not found",
      page,
      path: `/g/${UNKNOWN_ID}`,
      ready: heading("Playgroup non trovato"),
      back: HOME_BACK,
    },
    {
      label: "stats of a playgroup not found",
      page,
      path: `/g/${UNKNOWN_ID}/stats`,
      ready: heading("Playgroup non trovato"),
      back: HOME_BACK,
    },
    {
      label: "stats load error",
      page,
      path: `/g/${group.id}/stats`,
      ready: alertText(/Non è stato possibile caricare le statistiche/),
      back: HOME_BACK,
      prepare: serverError(`/api/groups/${group.id}/stats`),
    },
    {
      label: "draft not found",
      page,
      path: `/d/${UNKNOWN_ID}`,
      ready: heading("Draft non trovato"),
      back: HOME_BACK,
    },
  ];
}

// A lobby draft: «← <playgroup>» on its table and on the stats, «← Tavolo»
// on the end screens that are not open yet (409).
async function lobbyCases(
  page: Page,
  openContext: () => Promise<BrowserContext>,
): Promise<PageCase[]> {
  const lobby = await seedLobbyDraft({
    page,
    openContext,
    members: 0,
    prefix: "m10t15c_lobby",
  });
  const groupName = await groupNameOf(page, lobby.groupId);
  const toGroup = playgroupBack(groupName, lobby.groupId);
  const toTable = tableBack(lobby.draftId);
  const d = `/d/${lobby.draftId}`;
  return [
    {
      label: "/d/<id> (lobby)",
      page,
      path: d,
      ready: (p) => p.locator("main h1"),
      back: toGroup,
    },
    {
      label: "/g/<id>/stats",
      page,
      path: `/g/${lobby.groupId}/stats`,
      ready: heading("Statistiche"),
      back: toGroup,
    },
    {
      label: "pool before the start (409)",
      page,
      path: `${d}/pool`,
      ready: heading("Draft non ancora iniziato"),
      back: toTable,
    },
    {
      label: "deck before the start (409)",
      page,
      path: `${d}/deck`,
      ready: heading("Draft non ancora iniziato"),
      back: toTable,
    },
  ];
}

type RunningSeed = {
  cases: PageCase[];
  draftId: string;
  // Has a pack in hand.
  picker: Page;
  // Picked once, waits for the next pack.
  waiter: Page;
};

// A running draft of 2 players, the admin not playing.
async function runningSeed(
  page: Page,
  openContext: () => Promise<BrowserContext>,
): Promise<RunningSeed> {
  const run = await seedRunningDraft({
    page,
    openContext,
    players: 2,
    adminPlays: false,
    prefix: "m10t15c_run",
  });
  const [first, second] = run.players;
  if (first === undefined || second === undefined) {
    throw new Error("two players expected");
  }
  // The first player picks: their pack goes to the other one.
  await pickViaApi(first.page, run.draftId);
  const groupName = await groupNameOf(page, run.groupId);
  const toTable = tableBack(run.draftId);
  const d = `/d/${run.draftId}`;
  const cases: PageCase[] = [
    {
      label: "/d/<id> (running)",
      page: second.page,
      path: d,
      ready: (p) => p.locator("main h1"),
      back: playgroupBack(groupName, run.groupId),
    },
    {
      label: "pick with a pack",
      page: second.page,
      path: `${d}/pick`,
      ready: heading(/^Pacchetto \d+ · Pick \d+$/),
      back: toTable,
    },
    {
      label: "pick waiting",
      page: first.page,
      path: `${d}/pick`,
      ready: heading("In attesa del prossimo pacchetto"),
      back: toTable,
    },
    {
      label: "pick, not a player",
      page,
      path: `${d}/pick`,
      ready: heading("Non giochi in questo draft"),
      back: toTable,
    },
    {
      label: "pick load error",
      page: second.page,
      path: `${d}/pick`,
      ready: alertText(/Non è stato possibile caricare il pacchetto/),
      back: toTable,
      prepare: serverError(`/api/drafts/${run.draftId}/pack`),
    },
    {
      label: "pool while running",
      page: second.page,
      path: `${d}/pool`,
      ready: heading("Le tue carte"),
      back: toTable,
    },
    {
      label: "pool, not a player (403)",
      page,
      path: `${d}/pool`,
      ready: heading("Non giochi in questo draft"),
      back: toTable,
    },
    {
      label: "pools of the non-playing admin",
      page,
      path: `${d}/pools`,
      ready: heading("Liste di tutti"),
      back: toTable,
    },
    {
      label: "matches before the end (409)",
      page: second.page,
      path: `${d}/matches`,
      ready: heading("Partite e classifica"),
      back: toTable,
    },
    {
      label: "replay before the end (409)",
      page: second.page,
      path: `${d}/replay`,
      ready: heading("Replay"),
      back: toTable,
    },
  ];
  return {
    cases,
    draftId: run.draftId,
    picker: second.page,
    waiter: first.page,
  };
}

// A finished draft of 2 players, the admin among them.
async function doneCases(
  page: Page,
  openContext: () => Promise<BrowserContext>,
): Promise<PageCase[]> {
  const run = await seedDoneDraft({
    page,
    openContext,
    prefix: "m10t15c_done",
  });
  const toTable = tableBack(run.draftId);
  const d = `/d/${run.draftId}`;
  // No pick case: the pick page of a finished draft goes to the table by
  // itself (M10-T25-AC4).
  return [
    {
      label: "pool",
      page,
      path: `${d}/pool`,
      ready: heading("Le tue carte"),
      back: toTable,
    },
    {
      label: "pools",
      page,
      path: `${d}/pools`,
      ready: heading("Liste di tutti"),
      back: toTable,
    },
    {
      label: "deck",
      page,
      path: `${d}/deck`,
      ready: heading("Il tuo mazzo"),
      back: toTable,
    },
    {
      label: "matches",
      page,
      path: `${d}/matches`,
      ready: heading("Partite e classifica"),
      back: toTable,
    },
    {
      label: "replay",
      page,
      path: `${d}/replay`,
      ready: heading("Replay"),
      back: toTable,
    },
    {
      label: "pool load error",
      page,
      path: `${d}/pool`,
      ready: alertText(/Non è stato possibile caricare le carte/),
      back: toTable,
      prepare: serverError(`/api/drafts/${run.draftId}/pool`),
    },
    {
      label: "matches load error",
      page,
      path: `${d}/matches`,
      ready: (p) => p.getByRole("alert"),
      back: toTable,
      prepare: serverError(`/api/drafts/${run.draftId}/matches`),
    },
  ];
}

// ---- Visiting the pages -----------------------------------------------------

async function visit(item: PageCase): Promise<void> {
  const cleanup =
    item.prepare === undefined ? null : await item.prepare(item.page);
  try {
    await item.page.goto(item.path);
    await expect(item.ready(item.page), `${item.label} loaded`).toBeVisible();
  } finally {
    if (cleanup !== null) {
      await cleanup();
    }
  }
}

// The title the back link must precede: the h1, else the first alert.
async function titleOf(page: Page): Promise<Locator> {
  const h1 = page.locator("main h1");
  if ((await h1.count()) > 0) {
    return h1.first();
  }
  return page.getByRole("main").getByRole("alert").first();
}

type BackLook = {
  left: number;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  color: string;
};

// AC14 on the loaded page; returns the look of the link.
async function expectBackLink(item: PageCase): Promise<BackLook> {
  const { page, label, back } = item;
  const links = backLinks(page);
  await expect(links, `${label}: one .back-link`).toHaveCount(1);
  const link = links.first();
  await expect(link, `${label}: back link visible`).toBeVisible();
  expect(
    await link.evaluate((element) =>
      (element as unknown as { tagName: string }).tagName.toLowerCase(),
    ),
    `${label}: the back link is a link`,
  ).toBe("a");
  await expect(link, `${label}: href`).toHaveAttribute("href", back.href);
  await expect(link, `${label}: accessible name`).toHaveAccessibleName(
    back.name,
  );
  await expect(link, `${label}: visible text`).toHaveText(
    new RegExp(`^${ARROW}\\s*${escapeRegExp(back.text)}$`),
  );
  const arrow = link.locator('[aria-hidden="true"]');
  await expect(arrow, `${label}: the arrow is aria-hidden`).toHaveCount(1);
  await expect(arrow, `${label}: the arrow`).toHaveText(ARROW);
  await expect(
    page.getByRole("main").locator(".back-link"),
    `${label}: the back link is in <main>`,
  ).toHaveCount(1);

  const title = await titleOf(page);
  expect(await comesBefore(link, title), `${label}: before the title`).toBe(
    true,
  );
  const linkBox = await boxOf(link, `${label} back link`);
  const titleBox = await boxOf(title, `${label} title`);
  expect(
    linkBox.y + linkBox.height,
    `${label}: above the title`,
  ).toBeLessThanOrEqual(titleBox.y + 1);
  expect(linkBox.x, `${label}: on the left`).toBeLessThanOrEqual(
    titleBox.x + 1,
  );
  expect(linkBox.x, `${label}: on the left half`).toBeLessThan(PHONE_WIDTH / 4);
  expect(
    linkBox.height,
    `${label}: at least 44 px tall`,
  ).toBeGreaterThanOrEqual(TOUCH_MIN);

  const style = await styleOf(link, [
    "font-family",
    "font-size",
    "font-weight",
    "color",
  ]);
  return {
    left: Math.round(linkBox.x),
    fontFamily: style["font-family"] ?? "",
    fontSize: style["font-size"] ?? "",
    fontWeight: style["font-weight"] ?? "",
    color: style["color"] ?? "",
  };
}

function expectSameLook(looks: { label: string; look: BackLook }[]): void {
  const first = looks[0];
  if (first === undefined) {
    throw new Error("no back links measured");
  }
  for (const { label, look } of looks) {
    expect(
      Math.abs(look.left - first.look.left),
      `${label}: same left edge as ${first.label}`,
    ).toBeLessThanOrEqual(1);
    expect(
      { ...look, left: 0 },
      `${label}: same look as ${first.label}`,
    ).toEqual({ ...first.look, left: 0 });
  }
}

// The reference look: «← Home» on /impostazioni of `page`.
async function referenceLook(
  page: Page,
): Promise<{ label: string; look: BackLook }> {
  const item: PageCase = {
    label: "reference /impostazioni",
    page,
    path: "/impostazioni",
    ready: heading("Impostazioni"),
    back: HOME_BACK,
  };
  await visit(item);
  return { label: item.label, look: await expectBackLink(item) };
}

async function expectBackLinks(cases: readonly PageCase[]): Promise<void> {
  const first = cases[0];
  if (first === undefined) {
    throw new Error("no pages");
  }
  const looks = [await referenceLook(first.page)];
  for (const item of cases) {
    await visit(item);
    looks.push({ label: item.label, look: await expectBackLink(item) });
  }
  expectSameLook(looks);
}

// ---- Old back links (AC15) ----------------------------------------------------

const OLD_BACK_TEXTS: readonly string[] = [
  "Torna al tavolo",
  "Torna ai tuoi gruppi",
  "Torna ai tuoi playgroup",
  "Torna al gruppo",
  "Torna al playgroup",
  "Torna alla home",
  "Vai al tavolo",
];

// Names no link may have; «Torna alla home» and «Torna al tavolo» are the
// names of the back link itself, checked through the count below.
const OLD_BACK_NAMES: readonly string[] = [
  "Vai al tavolo",
  "Torna ai tuoi gruppi",
  "Torna ai tuoi playgroup",
  "Torna al gruppo",
  "Torna al playgroup",
];

async function expectNoOldBackLinks(item: PageCase): Promise<void> {
  const { page, label } = item;
  for (const text of OLD_BACK_TEXTS) {
    const byText = page
      .locator("a, button")
      .filter({ visible: true })
      .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`) });
    await expect(byText, `${label}: no «${text}» link or button`).toHaveCount(
      0,
    );
  }
  for (const name of OLD_BACK_NAMES) {
    await expect(
      page.getByRole("link", { name, exact: true }),
      `${label}: no link named «${name}»`,
    ).toHaveCount(0);
  }
  for (const name of ["Torna alla home", "Torna al tavolo"]) {
    await expect(
      page.getByRole("link", { name, exact: true }),
      `${label}: «${name}» only as the back link`,
    ).toHaveCount(item.back.name === name ? 1 : 0);
  }
}

async function expectOldLinksGone(cases: readonly PageCase[]): Promise<void> {
  for (const item of cases) {
    await visit(item);
    await expectNoOldBackLinks(item);
  }
}

// ---- AC14 -------------------------------------------------------------------

test.describe("M10-T15 back link", () => {
  test.setTimeout(SEED_TIMEOUT_MS);

  test("M10-T15-AC14: «← Home» («Torna alla home», /) on the playgroup, new playgroup, settings, invite (with a session) and the error pages outside the table, same look everywhere", async ({
    page,
    openContext,
  }) => {
    await expectBackLinks(await homeBackCases(page, openContext));
  });

  test("M10-T15-AC14: «← <playgroup>» («Torna al playgroup <nome>», /g/<id>) on the draft table and the stats; «← Tavolo» on the end screens before the start", async ({
    page,
    openContext,
  }) => {
    await expectBackLinks(await lobbyCases(page, openContext));
  });

  test("M10-T15-AC14: «← Tavolo» («Torna al tavolo», /d/<id>) on the pick (pack, waiting, not a player, load error), pool, pools, matches and replay of a running draft", async ({
    page,
    openContext,
  }) => {
    const seed = await runningSeed(page, openContext);
    await expectBackLinks(seed.cases);
  });

  test("M10-T15-AC14: «← Tavolo» on the pool, pools, deck, matches and replay of a finished draft and on their load errors (the pick goes to the table, M10-T25-AC4)", async ({
    page,
    openContext,
  }) => {
    const cases = await doneCases(page, openContext);
    await expectBackLinks(cases);

    // The link goes back to the table.
    const pool = cases.find((item) => item.label === "pool");
    if (pool === undefined) {
      throw new Error("pool case missing");
    }
    await visit(pool);
    await backLinks(page).click();
    await expect(page).toHaveURL(
      new RegExp(`${escapeRegExp(pool.back.href)}$`),
    );
  });

  test("M10-T15-AC14: no back link on the home, nor on the invite page without a session", async ({
    page,
    openContext,
  }) => {
    await loginAs(page, uniqueUserName("m10t15c_nohome"));
    const group = await createGroupViaApi(page);
    const token = await createInviteViaApi(page, group.id);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: HOME_HEADING, exact: true }),
    ).toBeVisible();
    await expect(backLinks(page), "no back link on the home").toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /^Torna/ }),
      "no «Torna …» link on the home",
    ).toHaveCount(0);

    const anonymous = await (await openContext()).newPage();
    await anonymous.goto(`/invite/${token}`);
    await expect(
      anonymous.getByRole("heading", { name: "Invito a un playgroup" }),
    ).toBeVisible();
    await expect(
      anonymous.getByText("Entra con Discord", { exact: false }).first(),
    ).toBeVisible();
    await expect(
      backLinks(anonymous),
      "no back link on the invite page without a session",
    ).toHaveCount(0);
    await expect(anonymous.getByRole("link", { name: /^Torna/ })).toHaveCount(
      0,
    );
  });
});

// ---- AC15 -------------------------------------------------------------------

test.describe("M10-T15 old back links", () => {
  test.setTimeout(SEED_TIMEOUT_MS);

  test("M10-T15-AC15: no «Torna …» / «Vai al tavolo» links on the playgroup, settings, invite and error pages outside the table", async ({
    page,
    openContext,
  }) => {
    await expectOldLinksGone(await homeBackCases(page, openContext));
  });

  test("M10-T15-AC15: no old back links on the draft table, the stats and the end screens before the start", async ({
    page,
    openContext,
  }) => {
    await expectOldLinksGone(await lobbyCases(page, openContext));
  });

  test("M10-T15-AC15: on the pick «← Tavolo» replaces «Torna al tavolo» at the top left; no old back links in any pick state nor on the end screens; the home keeps «Vai al tavolo»", async ({
    page,
    openContext,
  }) => {
    const seed = await runningSeed(page, openContext);
    await expectOldLinksGone(seed.cases);

    // The pick screen: the arrow at the top left, above the title.
    await seed.picker.goto(`/d/${seed.draftId}/pick`);
    const title = seed.picker.getByRole("heading", {
      level: 1,
      name: /^Pacchetto \d+ · Pick \d+$/,
    });
    await expect(title).toBeVisible();
    const back = backLinks(seed.picker);
    await expect(back).toHaveCount(1);
    await expect(back).toHaveAccessibleName("Torna al tavolo");
    const backBox = await boxOf(back, "← Tavolo");
    const titleBox = await boxOf(title, "pick title");
    const mainBox = await boxOf(seed.picker.getByRole("main"), "main");
    expect(backBox.y + backBox.height, "above the title").toBeLessThanOrEqual(
      titleBox.y + 1,
    );
    expect(backBox.x, "at the left of the screen").toBeLessThanOrEqual(
      mainBox.x + 24,
    );
    expect(backBox.y, "at the top of main").toBeLessThanOrEqual(mainBox.y + 32);

    // The home keeps the forward action «Vai al tavolo» (M10-T1-AC7).
    await seed.waiter.goto("/");
    const toTable = seed.waiter.getByRole("link", {
      name: "Vai al tavolo",
      exact: true,
    });
    await expect(toTable, "«Vai al tavolo» on the home").toHaveCount(1);
    await expect(toTable).toHaveAttribute("href", `/d/${seed.draftId}`);
  });

  test("M10-T15-AC15: no old back links on the pool, pools, deck, matches and replay of a finished draft and on their load errors (the pick goes to the table, M10-T25-AC4)", async ({
    page,
    openContext,
  }) => {
    await expectOldLinksGone(await doneCases(page, openContext));
  });
});

// ---- AC16 -------------------------------------------------------------------

type CloseLook = {
  width: number;
  height: number;
  glyph: string;
  className: string;
  fontSize: string;
  color: string;
};

async function closeLook(x: Locator, label: string): Promise<CloseLook> {
  const box = await boxOf(x, label);
  const style = await styleOf(x, ["font-size", "color"]);
  return {
    width: Math.round(box.width),
    height: Math.round(box.height),
    // The aria-hidden glyph, "" when there is none (no waiting).
    glyph: await x.evaluate(
      (element) =>
        (
          element as unknown as {
            querySelector(selector: string): { textContent: string } | null;
          }
        ).querySelector('[aria-hidden="true"]')?.textContent ?? "",
    ),
    className: (await x.getAttribute("class")) ?? "",
    fontSize: style["font-size"] ?? "",
    color: style["color"] ?? "",
  };
}

async function expectX(
  x: Locator,
  panel: Box,
  label: string,
): Promise<CloseLook> {
  await expect(x, `${label}: the X`).toBeVisible();
  await expect(x, `${label}: class close-button`).toHaveClass(
    /\bclose-button\b/,
  );
  const box = await boxOf(x, label);
  expect(box.width, `${label}: X width`).toBeGreaterThanOrEqual(TOUCH_MIN);
  expect(box.height, `${label}: X height`).toBeGreaterThanOrEqual(TOUCH_MIN);
  expect(
    box.x + box.width,
    `${label}: X at the right edge of its panel`,
  ).toBeGreaterThanOrEqual(panel.x + panel.width - CORNER_SLACK);
  expect(box.y, `${label}: X at the top of its panel`).toBeLessThanOrEqual(
    panel.y + CORNER_SLACK,
  );
  return closeLook(x, label);
}

async function expectNoOldCloseButtons(
  page: Page,
  label: string,
): Promise<void> {
  await expect(
    page.getByRole("button", { name: "Chiudi", exact: true }),
    `${label}: no button «Chiudi»`,
  ).toHaveCount(0);
  await expect(
    page.locator("button").filter({ hasText: /^\s*Chiudi\s*$/ }),
    `${label}: no button with the text «Chiudi»`,
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Torna alla vista d.insieme/ }),
    `${label}: no «Torna alla vista d'insieme»`,
  ).toHaveCount(0);
}

// The drawer has slid in: its right edge is on the right edge of the screen.
async function waitForDrawer(page: Page): Promise<Box> {
  const dialog = menuDialog(page);
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box === null ? null : Math.round(box.x + box.width);
    })
    .toBe(PHONE_WIDTH);
  return boxOf(dialog, "the drawer");
}

test.describe("M10-T15 the same X on every panel", () => {
  test.setTimeout(SEED_TIMEOUT_MS);

  test("M10-T15-AC16: the menu, «Le mie carte» (pick and table) and the full card of the pick close with the same X at the top right; Esc closes with the focus back on the opener", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      adminPlays: false,
      prefix: "m10t15c_x",
    });
    const [first, second] = run.players;
    if (first === undefined || second === undefined) {
      throw new Error("two players expected");
    }
    await pickViaApi(first.page, run.draftId);
    const picker = second.page;
    const looks: { label: string; look: CloseLook }[] = [];

    // 1. The menu ☰, from the pick.
    await picker.goto(`/d/${run.draftId}/pick`);
    await expect(gridItems(picker).first()).toBeVisible();
    await menuButton(picker).click();
    await expect(menuDialog(picker)).toBeVisible();
    const drawer = await waitForDrawer(picker);
    const menuX = closeX(menuDialog(picker), "Chiudi il menu");
    looks.push({ label: "menu", look: await expectX(menuX, drawer, "menu") });
    await expectNoOldCloseButtons(picker, "menu");
    await picker.keyboard.press("Escape");
    await expect(menuDialog(picker)).toBeHidden();
    await expect(menuButton(picker), "focus back on ☰").toBeFocused();

    // 2. «Le mie carte» from the pick.
    await myCardsButton(picker, 0).click();
    const fromPick = pickedDialog(picker);
    await expect(fromPick).toBeVisible();
    const pickedX = closeX(fromPick, "Chiudi le mie carte");
    looks.push({
      label: "«Le mie carte» (pick)",
      look: await expectX(
        pickedX,
        await boxOf(fromPick, "picked cards"),
        "«Le mie carte» (pick)",
      ),
    });
    await expectNoOldCloseButtons(picker, "«Le mie carte» (pick)");
    await picker.keyboard.press("Escape");
    await expect(fromPick).toBeHidden();
    await expect(
      myCardsButton(picker, 0),
      "focus back on «Le mie carte (0)»",
    ).toBeFocused();
    // The X closes too, with the same focus.
    await myCardsButton(picker, 0).click();
    await expect(fromPick).toBeVisible();
    await pickedX.click();
    await expect(fromPick).toBeHidden();
    await expect(myCardsButton(picker, 0)).toBeFocused();

    // 3. «Le mie carte» from the table.
    const table = first.page;
    await table.goto(`/d/${run.draftId}`);
    await expect(myCardsButton(table, 1)).toBeVisible();
    await myCardsButton(table, 1).click();
    const fromTable = pickedDialog(table);
    await expect(fromTable).toBeVisible();
    const tableX = closeX(fromTable, "Chiudi le mie carte");
    looks.push({
      label: "«Le mie carte» (table)",
      look: await expectX(
        tableX,
        await boxOf(fromTable, "picked cards"),
        "«Le mie carte» (table)",
      ),
    });
    await expectNoOldCloseButtons(table, "«Le mie carte» (table)");
    await table.keyboard.press("Escape");
    await expect(fromTable).toBeHidden();
    await expect(
      myCardsButton(table, 1),
      "focus back on «Le mie carte (1)»",
    ).toBeFocused();

    // 4. The full card of the pick: select card 1, tap it again, move to
    // card 2 with the arrow button: the shown card is card 2.
    const grid = gridItems(picker);
    await grid.nth(0).click();
    await expect(grid.nth(0)).toHaveAttribute("data-selected", "true");
    await grid.nth(0).click();
    await expect(frameOf(picker)).toBeVisible();
    await picker
      .getByRole("button", { name: "Carta successiva", exact: true })
      .click();
    await expect(picker.getByText(/^2 \/ \d+$/)).toBeVisible();
    // The single view stays in the page (A-069): its panel is <main>, and
    // the X sits at its right, at the top of the view: above the card,
    // never over the image (M4-T4-AC6).
    const cardX = closeX(picker, "Chiudi la carta");
    const mainBox = await boxOf(picker.getByRole("main"), "main");
    const frameBox = await boxOf(frameOf(picker), "card frame");
    const cardXBox = await boxOf(cardX, "the X of the card");
    expect(
      cardXBox.y + cardXBox.height,
      "the X of the card is above the card, not over it",
    ).toBeLessThanOrEqual(frameBox.y + 1);
    looks.push({
      label: "full card",
      look: await expectX(cardX, { ...mainBox, y: cardXBox.y }, "full card"),
    });
    await expectNoOldCloseButtons(picker, "full card");
    await picker.keyboard.press("Escape");
    await expect(frameOf(picker), "Esc closes the full card").toBeHidden();
    await expect(grid.nth(1), "focus on the card that was shown").toBeFocused();
    // The selection did not change.
    await expect(grid.nth(0)).toHaveAttribute("data-selected", "true");
    await expect(grid.nth(1)).toHaveAttribute("data-selected", "false");

    // The same component everywhere.
    const firstLook = looks[0];
    if (firstLook === undefined) {
      throw new Error("no X measured");
    }
    for (const { label, look } of looks) {
      expect(look, `${label}: same X as the ${firstLook.label}`).toEqual(
        firstLook.look,
      );
    }
  });
});

// ---- AC17 -------------------------------------------------------------------

type FrameStyle = Record<string, string>;

const FRAME_PROPERTIES: readonly string[] = [
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "box-shadow",
  "background-color",
];

function appRoot(page: Page): Locator {
  return page.locator(".app");
}

async function pageBackground(page: Page): Promise<Rgba> {
  const [body, html] = await page.evaluate(() => {
    const globals = globalThis as unknown as PageGlobals;
    return [
      globals
        .getComputedStyle(globals.document.body)
        .getPropertyValue("background-color"),
      globals
        .getComputedStyle(globals.document.documentElement)
        .getPropertyValue("background-color"),
    ];
  });
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  return over(
    requireColour(body, "body background"),
    over(requireColour(html, "html background"), white),
  );
}

// The main texts: the visible headings and the first paragraph of <main>,
// the back link and the app name in the header.
async function expectTextContrast(page: Page, label: string): Promise<void> {
  // Settled first: a «Caricamento…» paragraph found visible could vanish
  // before its colours are read.
  await page.waitForLoadState("networkidle");
  const texts: Locator[] = [];
  const headings = page.locator("main :is(h1, h2)");
  for (let i = 0; i < Math.min(await headings.count(), 3); i += 1) {
    const item = headings.nth(i);
    const box = await item.boundingBox();
    // Skip visually hidden headings (the home h1).
    if (box !== null && box.width > 10 && box.height > 10) {
      texts.push(item);
    }
  }
  texts.push(page.locator("main p:visible").first());
  texts.push(page.locator("header .brand").first());
  texts.push(backLinks(page).first());
  for (const text of texts) {
    if ((await text.count()) === 0) {
      continue;
    }
    expect(
      await contrastOnBackground(text),
      `${label}: text contrast`,
    ).toBeGreaterThanOrEqual(MIN_CONTRAST);
  }
}

async function frameSeed(
  page: Page,
): Promise<{ label: string; path: string; ready: (page: Page) => Locator }[]> {
  await loginAs(page, uniqueUserName("m10t15c_frame"));
  const group = await createGroupViaApi(page);
  return [
    {
      label: "home",
      path: "/",
      ready: (p) => p.getByRole("heading", { name: HOME_HEADING, exact: true }),
    },
    { label: "playgroup", path: `/g/${group.id}`, ready: heading(group.name) },
    {
      label: "settings",
      path: "/impostazioni",
      ready: heading("Impostazioni"),
    },
  ];
}

test.describe("M10-T15 the frame on a wide screen", () => {
  test.use({
    viewport: { width: WIDE_WIDTH, height: WIDE_HEIGHT },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });

  test("M10-T15-AC17: wider than 480 px the app is a centred column ≤ 480 px with a 1 px border in --color-border, 16 px corners and a shadow, on a darker background", async ({
    page,
  }) => {
    const pages = await frameSeed(page);
    for (const item of pages) {
      await page.goto(item.path);
      await expect(item.ready(page)).toBeVisible();
      const root = appRoot(page);
      await expect(root, `${item.label}: one .app`).toHaveCount(1);
      const box = await boxOf(root, `${item.label} .app`);
      expect(box.width, `${item.label}: at most 480 px`).toBeLessThanOrEqual(
        COLUMN_MAX,
      );
      expect(box.width, `${item.label}: a column, not a strip`).toBeGreaterThan(
        COLUMN_MAX - 2,
      );
      const leftGap = box.x;
      const rightGap = WIDE_WIDTH - (box.x + box.width);
      expect(
        Math.abs(leftGap - rightGap),
        `${item.label}: centred`,
      ).toBeLessThanOrEqual(2);

      const style: FrameStyle = await styleOf(root, FRAME_PROPERTIES);
      const divider = hexColour(await rootVariable(page, "--color-border"));
      for (const side of ["top", "right", "bottom", "left"]) {
        expect(
          style[`border-${side}-width`],
          `${item.label}: ${side} border`,
        ).toBe("1px");
        expect(
          style[`border-${side}-style`],
          `${item.label}: ${side} border style`,
        ).toBe("solid");
        expect(
          requireColour(style[`border-${side}-color`] ?? "", "border colour"),
          `${item.label}: ${side} border in --color-border`,
        ).toEqual(divider);
      }
      for (const corner of [
        "top-left",
        "top-right",
        "bottom-right",
        "bottom-left",
      ]) {
        expect(
          style[`border-${corner}-radius`],
          `${item.label}: ${corner} corner`,
        ).toBe(FRAME_RADIUS);
      }
      expect(style["box-shadow"], `${item.label}: a shadow`).not.toBe("none");
      expect(style["box-shadow"] ?? "", `${item.label}: a shadow`).not.toBe("");

      const outside = await pageBackground(page);
      const column = over(
        requireColour(style["background-color"] ?? "", "column background"),
        outside,
      );
      expect(
        luminance(outside),
        `${item.label}: the background outside is darker than the column`,
      ).toBeLessThan(luminance(column));

      await expectNoHorizontalScroll(page, WIDE_WIDTH);
      await expectTextContrast(page, `${item.label} (wide)`);
    }
    await page.screenshot({ path: "test-results/m10-t15c-ac17-wide.png" });
  });
});

test.describe("M10-T15 no frame on the phone", () => {
  test("M10-T15-AC17: at 390×844 the column has no border, corners nor shadow, takes the whole width, no horizontal scroll, text contrast ≥ 4.5:1", async ({
    page,
  }) => {
    expect(page.viewportSize()).toEqual({
      width: PHONE_WIDTH,
      height: PHONE_HEIGHT,
    });
    const pages = await frameSeed(page);
    for (const item of pages) {
      await page.goto(item.path);
      await expect(item.ready(page)).toBeVisible();
      const root = appRoot(page);
      await expect(root).toHaveCount(1);
      const box = await boxOf(root, `${item.label} .app`);
      expect(Math.round(box.x), `${item.label}: from the left edge`).toBe(0);
      expect(Math.round(box.width), `${item.label}: full width`).toBe(
        PHONE_WIDTH,
      );
      const style: FrameStyle = await styleOf(root, FRAME_PROPERTIES);
      for (const side of ["top", "right", "bottom", "left"]) {
        const width = style[`border-${side}-width`];
        const lineStyle = style[`border-${side}-style`];
        expect(
          width === "0px" || lineStyle === "none",
          `${item.label}: no ${side} border (${width} ${lineStyle})`,
        ).toBe(true);
      }
      for (const corner of [
        "top-left",
        "top-right",
        "bottom-right",
        "bottom-left",
      ]) {
        expect(
          style[`border-${corner}-radius`],
          `${item.label}: no ${corner} corner`,
        ).toBe("0px");
      }
      expect(style["box-shadow"], `${item.label}: no shadow`).toBe("none");
      await expectNoHorizontalScroll(page, PHONE_WIDTH);
      await expectTextContrast(page, `${item.label} (phone)`);
    }
    await page.screenshot({ path: "test-results/m10-t15c-ac17-phone.png" });
  });
});
