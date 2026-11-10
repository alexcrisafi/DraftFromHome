import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { FIXTURE_CUBE_ID } from "../../../fakes/src/fixtures/cards.ts";
import { fakeDiscordProfile } from "../../../fakes/src/users.ts";
import { parseCubeJson } from "../../../packages/shared/src/cube.ts";

// Shared Playwright fixtures for the e2e tests (D-038).
//
// networkGuard (auto): no request of the browser may leave localhost. Every
// request to another host is aborted and recorded, and the test fails at the
// end if the list is not empty. The default context is guarded; contexts
// opened with the `openContext` fixture are guarded too.
//
// Card images (D-021, D-041): the images come from cards.scryfall.io, which
// has no fake. `routeCardImages` answers them with a local SVG of 488×680.
// Playwright runs page routes before context routes, and the context routes
// in the opposite order of registration, so `watch()` registers the image
// route after the catch-all: the image route runs first and fulfils, every
// other request still reaches the guard. Do not add cards.scryfall.io to
// LOCAL_HOSTS: no request may reach the network. The `.invalid` host of the
// fixture `imgUrl` stays blocked: the app must never use `imgUrl`.
//
// Discord avatars (D-078, DEV-020): the images come from cdn.discordapp.com,
// which has no fake either. `routeAvatarImages` answers
// https://cdn.discordapp.com/avatars/** with a local SVG of 128×128, the
// same way and in the same place as the card images. Do not add
// cdn.discordapp.com to LOCAL_HOSTS.

const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);
const LOCAL_PROTOCOLS: ReadonlySet<string> = new Set(["data:", "blob:"]);

export function isLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    LOCAL_PROTOCOLS.has(parsed.protocol) || LOCAL_HOSTS.has(parsed.hostname)
  );
}

export type NetworkGuard = {
  // Guards a context created in the test with browser.newContext().
  watch(context: BrowserContext): Promise<void>;
  // Requests outside localhost seen so far.
  readonly blocked: readonly string[];
};

type Fixtures = {
  networkGuard: NetworkGuard;
  // A new browser context with the project options (phone viewport,
  // baseURL), guarded and closed at the end of the test.
  openContext: () => Promise<BrowserContext>;
};

export const test = base.extend<Fixtures>({
  networkGuard: [
    async ({ context }, use) => {
      const blocked: string[] = [];

      const watch = async (target: BrowserContext): Promise<void> => {
        // Route handlers only see the first URL of a redirect chain, so the
        // redirect hops are checked on the request event.
        target.on("request", (request) => {
          if (request.redirectedFrom() !== null && !isLocalUrl(request.url())) {
            blocked.push(request.url());
          }
        });
        await target.route("**/*", async (route, request) => {
          if (isLocalUrl(request.url())) {
            await route.continue();
            return;
          }
          blocked.push(request.url());
          await route.abort("blockedbyclient");
        });
        // Registered last, so they run before the catch-all above.
        await routeCardImages(target);
        await routeAvatarImages(target);
      };

      await watch(context);
      await use({ watch, blocked });
      expect(blocked, "requests outside localhost").toEqual([]);
    },
    { auto: true },
  ],

  openContext: async ({ browser, networkGuard }, use) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      opened.push(context);
      await networkGuard.watch(context);
      return context;
    });
    for (const context of opened) {
      await context.close();
    }
  },
});

export { expect };

// Logs in through /auth/dev-login (D-020) and waits for the home.
export async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto(`/auth/dev-login?user=${encodeURIComponent(name)}`);
  await page.waitForURL("/");
}

// A dev-login user name that no other test uses: ^[a-z0-9_.]{2,32}$.
export function uniqueUserName(prefix: string): string {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${prefix}_${suffix}`;
}

// The name the app shows for a fake Discord user (its global_name).
export function displayNameOf(name: string): string {
  return fakeDiscordProfile(name).global_name ?? name;
}

// ---- Card images (D-021, D-041) ---------------------------------------------

export const CARD_IMAGE_HOST_PATTERN = "https://cards.scryfall.io/**";
export const CARD_IMAGE_WIDTH = 488;
export const CARD_IMAGE_HEIGHT = 680;
// The bottom band of the local image: the artist and copyright line that a
// real card image carries, so a screenshot shows when the UI covers it.
export const CARD_IMAGE_CREDIT = "Illus. Fixture Artist ™ & ©";

// The SVG is XML: a bare "&" or "<" in text makes the browser reject the image.
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CARD_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_IMAGE_WIDTH}" height="${CARD_IMAGE_HEIGHT}" viewBox="0 0 ${CARD_IMAGE_WIDTH} ${CARD_IMAGE_HEIGHT}">
<rect width="${CARD_IMAGE_WIDTH}" height="${CARD_IMAGE_HEIGHT}" rx="24" fill="#2b2b2b"/>
<rect x="20" y="20" width="448" height="40" fill="#d9d2c0"/>
<text x="32" y="48" font-family="sans-serif" font-size="24" fill="#111">Fixture card</text>
<rect x="20" y="70" width="448" height="330" fill="#6b8fb3"/>
<rect x="20" y="410" width="448" height="200" fill="#e8e2d0"/>
<rect x="0" y="626" width="${CARD_IMAGE_WIDTH}" height="54" fill="#000"/>
<text x="24" y="660" font-family="sans-serif" font-size="22" fill="#fff">${escapeXml(CARD_IMAGE_CREDIT)}</text>
</svg>`;

// Answers every card image request with the local SVG, so no image ever
// leaves localhost. `watch()` installs it on every guarded context.
export async function routeCardImages(context: BrowserContext): Promise<void> {
  await context.route(CARD_IMAGE_HOST_PATTERN, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      headers: { "cache-control": "no-store" },
      body: CARD_IMAGE_SVG,
    });
  });
}

// ---- Discord avatars (D-078, DEV-020) ----------------------------------------

export const AVATAR_IMAGE_HOST_PATTERN =
  "https://cdn.discordapp.com/avatars/**";
export const AVATAR_IMAGE_SIZE = 128;
// Set on every answer of routeAvatarImages: a test can tell that an avatar
// came from the local route.
export const AVATAR_FAKE_HEADER = "x-fake-avatar";

const AVATAR_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${AVATAR_IMAGE_SIZE}" height="${AVATAR_IMAGE_SIZE}" viewBox="0 0 ${AVATAR_IMAGE_SIZE} ${AVATAR_IMAGE_SIZE}">
<rect width="${AVATAR_IMAGE_SIZE}" height="${AVATAR_IMAGE_SIZE}" fill="#d9822b"/>
<circle cx="64" cy="50" r="26" fill="#f4e1c1"/>
<rect x="24" y="84" width="80" height="44" rx="22" fill="#2f6fb3"/>
</svg>`;

// Answers every Discord avatar request with the local SVG, so no avatar ever
// leaves localhost. `watch()` installs it on every guarded context.
export async function routeAvatarImages(
  context: BrowserContext,
): Promise<void> {
  await context.route(AVATAR_IMAGE_HOST_PATTERN, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      headers: { "cache-control": "no-store", [AVATAR_FAKE_HEADER]: "1" },
      body: AVATAR_IMAGE_SVG,
    });
  });
}

// The avatar URL the app shows for a fake Discord user: the CDN URL of its
// fake profile (size 128, png), or null when the fake gives no avatar (only
// names starting with "avatar" have one).
export function avatarUrlOf(name: string): string | null {
  const profile = fakeDiscordProfile(name);
  if (profile.avatar === null) {
    return null;
  }
  return `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png?size=128`;
}

// ---- Foreground -------------------------------------------------------------

// The tab goes to the background and comes back (D-041: the draft screens
// refresh on the return to the foreground). Playwright pages are always
// visible, so the visibility is forced and the events are sent by hand.
export async function returnToForeground(page: Page): Promise<void> {
  await page.evaluate(() => {
    type VisibilityDocument = {
      dispatchEvent(event: Event): boolean;
    };
    const doc = (globalThis as unknown as { document: VisibilityDocument })
      .document;
    const setVisibility = (state: "hidden" | "visible"): void => {
      Object.defineProperty(doc, "visibilityState", {
        configurable: true,
        get: () => state,
      });
      Object.defineProperty(doc, "hidden", {
        configurable: true,
        get: () => state === "hidden",
      });
      doc.dispatchEvent(new Event("visibilitychange"));
    };
    setVisibility("hidden");
    setVisibility("visible");
  });
}

// ---- Seeded drafts through the API -----------------------------------------

export type DraftConfigInput = {
  // How many people join the draft (D-050: the players are the joined
  // members, not a setting). Only seedRunningDraft and seedDoneDraft read
  // it; seedLobbyDraft uses `members`, `joinedMembers` and `adminJoins`.
  players?: number;
  // Defaults: 1 pack of 15 cards, pick 1 (small, fast drafts).
  packsPerPlayer?: number;
  packSize?: number;
  picksPerPass?: number;
};

export type SeededUser = { page: Page; name: string; userId: string };

export type SeededMember = SeededUser & { joined: boolean };

export type SeededPlayer = SeededUser & { seatNo: number };

export type LobbyDraft = {
  draftId: string;
  groupId: string;
  admin: SeededUser & { joined: boolean };
  // The other members of the group, in creation order.
  members: SeededMember[];
};

export type RunningDraft = {
  draftId: string;
  groupId: string;
  admin: SeededUser & { plays: boolean };
  // Everyone who plays, the admin included when they play, by seat.
  players: SeededPlayer[];
};

// An existing group and the people of a seeded draft, to seed another draft
// in the same group with the same people (M8-T3: statistics over drafts).
export type SeededGroup = {
  groupId: string;
  admin: SeededUser;
  // The other members, in creation order.
  members: SeededUser[];
};

export type DraftPlayerView = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  seatNo: number | null;
  joinedAt: number;
};

type ImportAnswer = { status: "pending" | "done"; batchesLeft: number };

// More calls than any fixture import needs (540 rows, 75 per batch).
const MAX_IMPORT_CALLS = 50;

function seedGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

async function okJson<T>(
  response: {
    status(): number;
    text(): Promise<string>;
    json(): Promise<unknown>;
  },
  status: number,
  what: string,
): Promise<T> {
  expect(response.status(), `${what}: ${await response.text()}`).toBe(status);
  return (await response.json()) as T;
}

async function currentUserId(page: Page): Promise<string> {
  const me = await okJson<{ id: string }>(
    await page.request.get("/api/me"),
    200,
    "GET /api/me",
  );
  return me.id;
}

async function newUser(
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<SeededUser> {
  const page = await (await openContext()).newPage();
  const name = uniqueUserName(prefix);
  await loginAs(page, name);
  return { page, name, userId: await currentUserId(page) };
}

// Imports the fixture cube the way the browser does (D-024, D-037): the
// cubeJSON of the CubeCobra fake, the compact list, then {} until done.
// With `cardCount`, only the first `cardCount` cards of the list are sent: a
// small cube (the found cards are then what GET /api/drafts/:id says).
export async function importFixtureCube(
  page: Page,
  draftId: string,
  cardCount?: number,
): Promise<void> {
  const cubeJson = await okJson<unknown>(
    await page.request.get(
      `/__fakes/cubecobra/cube/api/cubeJSON/${encodeURIComponent(FIXTURE_CUBE_ID)}`,
    ),
    200,
    "GET cubeJSON",
  );
  const cube = parseCubeJson(cubeJson);
  if (!cube.ok) {
    throw new Error(`fixture cube rejected: ${JSON.stringify(cube.error)}`);
  }
  const importPath = `/api/drafts/${encodeURIComponent(draftId)}/import`;
  let answer = await okJson<ImportAnswer>(
    await page.request.post(importPath, {
      data: {
        cubecobraId: FIXTURE_CUBE_ID,
        cubeName: cube.value.name.slice(0, 200),
        cards:
          cardCount === undefined
            ? cube.value.cards
            : cube.value.cards.slice(0, cardCount),
      },
    }),
    200,
    "import start",
  );
  for (let call = 0; answer.status !== "done"; call += 1) {
    if (call >= MAX_IMPORT_CALLS) {
      throw new Error("the fixture import did not finish");
    }
    answer = await okJson<ImportAnswer>(
      await page.request.post(importPath, { data: {} }),
      200,
      "import next",
    );
  }
}

export async function joinDraftViaApi(
  page: Page,
  draftId: string,
): Promise<void> {
  await okJson<unknown>(
    await page.request.post(`/api/drafts/${encodeURIComponent(draftId)}/join`),
    200,
    "POST join",
  );
}

export async function leaveDraftViaApi(
  page: Page,
  draftId: string,
): Promise<void> {
  await okJson<unknown>(
    await page.request.delete(
      `/api/drafts/${encodeURIComponent(draftId)}/join`,
    ),
    200,
    "DELETE join",
  );
}

export async function startDraftViaApi(
  page: Page,
  draftId: string,
): Promise<void> {
  await okJson<unknown>(
    await page.request.post(`/api/drafts/${encodeURIComponent(draftId)}/start`),
    200,
    "POST start",
  );
}

export async function getPlayersViaApi(
  page: Page,
  draftId: string,
): Promise<DraftPlayerView[]> {
  const body = await okJson<{ players: DraftPlayerView[] }>(
    await page.request.get(
      `/api/drafts/${encodeURIComponent(draftId)}/players`,
    ),
    200,
    "GET players",
  );
  return body.players;
}

// A draft in the lobby, with the fixture cube imported and the given
// configuration. `page` is the admin's page, not logged in yet. The admin
// joins unless `adminJoins` is false; `members` other members join the
// group, and the first `joinedMembers` of them join the draft too.
//
// With `group`, the draft goes in that group with its people: `page` is
// `group.admin.page` (already logged in), the admin creates the draft and
// the first `members` of `group.members` are the other members.
export async function seedLobbyDraft(
  options: DraftConfigInput & {
    page: Page;
    openContext: () => Promise<BrowserContext>;
    members: number;
    joinedMembers?: number;
    adminJoins?: boolean;
    prefix?: string;
    group?: SeededGroup;
  },
): Promise<LobbyDraft> {
  if (options.group !== undefined) {
    return seedLobbyDraftInGroup({ ...options, group: options.group });
  }
  const {
    page,
    openContext,
    members,
    joinedMembers = 0,
    adminJoins = true,
    prefix = "seed",
  } = options;

  const adminName = uniqueUserName(`${prefix}_admin`);
  await loginAs(page, adminName);
  const adminUserId = await currentUserId(page);

  const group = await okJson<{ id: string }>(
    await page.request.post("/api/groups", { data: { name: seedGroupName() } }),
    201,
    "POST group",
  );
  const draftId = await createConfiguredDraft(page, group.id, options);
  if (adminJoins) {
    await joinDraftViaApi(page, draftId);
  }

  const seeded: SeededMember[] = [];
  if (members > 0) {
    const invite = await okJson<{ token: string }>(
      await page.request.post(
        `/api/groups/${encodeURIComponent(group.id)}/invites`,
      ),
      201,
      "POST invite",
    );
    for (let i = 0; i < members; i += 1) {
      const member = await newUser(openContext, `${prefix}_m${i + 1}`);
      await okJson<unknown>(
        await member.page.request.post(
          `/api/invites/${encodeURIComponent(invite.token)}/join`,
        ),
        200,
        "POST invite join",
      );
      const joined = i < joinedMembers;
      if (joined) {
        await joinDraftViaApi(member.page, draftId);
      }
      seeded.push({ ...member, joined });
    }
  }

  return {
    draftId,
    groupId: group.id,
    admin: { page, name: adminName, userId: adminUserId, joined: adminJoins },
    members: seeded,
  };
}

// seedLobbyDraft in an existing group, with its people.
async function seedLobbyDraftInGroup(
  options: DraftConfigInput & {
    members: number;
    joinedMembers?: number;
    adminJoins?: boolean;
    group: SeededGroup;
  },
): Promise<LobbyDraft> {
  const { group, members, joinedMembers = 0, adminJoins = true } = options;
  if (members > group.members.length) {
    throw new Error(
      `seedLobbyDraft: the group has ${group.members.length} members, ${members} needed`,
    );
  }
  const page = group.admin.page;
  const draftId = await createConfiguredDraft(page, group.groupId, options);
  if (adminJoins) {
    await joinDraftViaApi(page, draftId);
  }
  const seeded: SeededMember[] = [];
  for (const [i, member] of group.members.slice(0, members).entries()) {
    const joined = i < joinedMembers;
    if (joined) {
      await joinDraftViaApi(member.page, draftId);
    }
    seeded.push({ ...member, joined });
  }
  return {
    draftId,
    groupId: group.groupId,
    admin: { ...group.admin, joined: adminJoins },
    members: seeded,
  };
}

// The group and the people of a seeded draft, for seedLobbyDraft's `group`.
// The members are the players other than the admin, in seat order.
export function groupOf(run: RunningDraft): SeededGroup {
  return {
    groupId: run.groupId,
    admin: {
      page: run.admin.page,
      name: run.admin.name,
      userId: run.admin.userId,
    },
    members: run.players
      .filter((player) => player.userId !== run.admin.userId)
      .map(({ page, name, userId }) => ({ page, name, userId })),
  };
}

// A new draft in the group, with the fixture cube and the configuration,
// moved to the lobby. Returns its id. The players are not configured: they
// are the joined members (D-050).
async function createConfiguredDraft(
  page: Page,
  groupId: string,
  options: DraftConfigInput,
): Promise<string> {
  const config = {
    packsPerPlayer: options.packsPerPlayer ?? 1,
    packSize: options.packSize ?? 15,
    picksPerPass: options.picksPerPass ?? 1,
  };
  const draft = await okJson<{ id: string }>(
    await page.request.post(
      `/api/groups/${encodeURIComponent(groupId)}/drafts`,
    ),
    201,
    "POST draft",
  );
  const draftPath = `/api/drafts/${encodeURIComponent(draft.id)}`;

  await importFixtureCube(page, draft.id);
  await okJson<unknown>(
    await page.request.patch(draftPath, { data: config }),
    200,
    "PATCH config",
  );
  await okJson<unknown>(
    await page.request.patch(draftPath, { data: { status: "lobby" } }),
    200,
    "PATCH lobby",
  );
  return draft.id;
}

// A started draft: `players` people joined (the admin among them unless
// `adminPlays` is false) and the admin started it. The players come back in
// seat order, with the seat the engine gave them.
export async function seedRunningDraft(
  options: DraftConfigInput & {
    players: number;
    page: Page;
    openContext: () => Promise<BrowserContext>;
    adminPlays?: boolean;
    prefix?: string;
    group?: SeededGroup;
  },
): Promise<RunningDraft> {
  const adminPlays = options.adminPlays ?? true;
  const others = adminPlays ? options.players - 1 : options.players;
  const lobby = await seedLobbyDraft({
    ...options,
    members: others,
    joinedMembers: others,
    adminJoins: adminPlays,
  });
  await startDraftViaApi(lobby.admin.page, lobby.draftId);

  const seats = await getPlayersViaApi(lobby.admin.page, lobby.draftId);
  const people: SeededUser[] = [
    ...(adminPlays ? [lobby.admin] : []),
    ...lobby.members,
  ];
  const players = people.map((person): SeededPlayer => {
    const seat = seats.find((row) => row.userId === person.userId);
    if (seat === undefined || seat.seatNo === null) {
      throw new Error(`no seat for ${person.name}`);
    }
    return {
      page: person.page,
      name: person.name,
      userId: person.userId,
      seatNo: seat.seatNo,
    };
  });
  expect(players).toHaveLength(seats.length);
  players.sort((a, b) => a.seatNo - b.seatNo);

  return {
    draftId: lobby.draftId,
    groupId: lobby.groupId,
    admin: {
      page: lobby.admin.page,
      name: lobby.admin.name,
      userId: lobby.admin.userId,
      plays: adminPlays,
    },
    players,
  };
}

// ---- Playing a draft through the API (M4-T2, D-040) -------------------------

export type PackCardView = {
  cardIdx: number;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

export type SeatPackBody =
  | { pack: null }
  | {
      seatPickNo: number;
      pack: {
        round: number;
        pickNo: number;
        picksPerPass: number;
        cards: PackCardView[];
      };
    };

export type InfoBarView = {
  round: number;
  totalRounds: number;
  pick: number;
  totalPicks: number;
  direction: 1 | -1;
  cardsTaken: number;
  cardsInHand: number;
  packsInQueue: number;
};

export type TableSeatView = {
  seatNo: number;
  queueLength: number;
  cardsTaken: number;
  lit: boolean;
  headArrivedAt: number | null;
};

export type TableBody = {
  status: "running" | "done";
  round: number;
  totalRounds: number;
  direction: 1 | -1;
  seats: TableSeatView[];
  me: { seatNo: number; info: InfoBarView } | null;
  now: number;
};

export async function getTableViaApi(
  page: Page,
  draftId: string,
): Promise<TableBody> {
  return okJson<TableBody>(
    await page.request.get(`/api/drafts/${encodeURIComponent(draftId)}/table`),
    200,
    "GET table",
  );
}

export async function getPackViaApi(
  page: Page,
  draftId: string,
): Promise<SeatPackBody> {
  return okJson<SeatPackBody>(
    await page.request.get(`/api/drafts/${encodeURIComponent(draftId)}/pack`),
    200,
    "GET pack",
  );
}

// The player of `page` picks the first `count` cards of the head pack
// (default: picks_per_pass). Returns the new state of the seat.
export async function pickViaApi(
  page: Page,
  draftId: string,
  count?: number,
): Promise<SeatPackBody> {
  const current = await getPackViaApi(page, draftId);
  if (current.pack === null) {
    throw new Error("pickViaApi: the seat has no pack");
  }
  const cards = current.pack.cards.slice(0, count ?? current.pack.picksPerPass);
  return okJson<SeatPackBody>(
    await page.request.post(
      `/api/drafts/${encodeURIComponent(draftId)}/picks`,
      {
        data: {
          seatPickNo: current.seatPickNo,
          cardIdxs: cards.map((card) => card.cardIdx),
        },
      },
    ),
    200,
    "POST picks",
  );
}

// ---- Finished drafts (M6) ---------------------------------------------------

export type DoneDraftInput = Partial<DraftConfigInput> & {
  page: Page;
  openContext: () => Promise<BrowserContext>;
  adminPlays?: boolean;
  prefix?: string;
  // Seed the draft in this group, with its people (see seedLobbyDraft).
  group?: SeededGroup;
};

// A draft played to the end through the API. Defaults: 2 players, 1 pack of
// 5 cards, pick 1. Every sweep each seat with a pack picks once; the loop
// stops when GET /table says "done".
export async function seedDoneDraft(
  options: DoneDraftInput,
): Promise<RunningDraft> {
  const config = {
    players: options.players ?? 2,
    packsPerPlayer: options.packsPerPlayer ?? 1,
    packSize: options.packSize ?? 5,
    picksPerPass: options.picksPerPass ?? 1,
  };
  const run = await seedRunningDraft({ ...options, ...config });
  const watcher = run.players[0];
  if (watcher === undefined) {
    throw new Error("seedDoneDraft: no players");
  }
  const decisionsPerSeat = Math.ceil(
    (config.packsPerPlayer * config.packSize) / config.picksPerPass,
  );
  const maxSweeps = decisionsPerSeat * config.players + 1;
  for (let sweep = 0; ; sweep += 1) {
    const table = await getTableViaApi(watcher.page, run.draftId);
    if (table.status === "done") {
      return run;
    }
    if (sweep >= maxSweeps) {
      throw new Error("seedDoneDraft: the draft did not finish");
    }
    let picked = false;
    for (const player of run.players) {
      const current = await getPackViaApi(player.page, run.draftId);
      if (current.pack !== null) {
        await pickViaApi(player.page, run.draftId);
        picked = true;
      }
    }
    if (!picked) {
      throw new Error("seedDoneDraft: no seat has a pack");
    }
  }
}

// The caller's pool (GET /pool), in pick order (D-042).
export async function getPoolViaApi(
  page: Page,
  draftId: string,
): Promise<PackCardView[]> {
  const body = await okJson<{ cards: PackCardView[] }>(
    await page.request.get(`/api/drafts/${encodeURIComponent(draftId)}/pool`),
    200,
    "GET pool",
  );
  return body.cards;
}

export type DeckBasics = Partial<Record<"W" | "U" | "B" | "R" | "G", number>>;

// The user of `page` saves their deck (PUT /deck, M6-T3): `main` card
// indexes of their pool, the rest in the side.
export async function saveDeckViaApi(
  page: Page,
  draftId: string,
  main: readonly number[],
  basics: DeckBasics = {},
): Promise<void> {
  await okJson<unknown>(
    await page.request.put(`/api/drafts/${encodeURIComponent(draftId)}/deck`, {
      data: { main, basics },
    }),
    200,
    "PUT deck",
  );
}

// ---- Matches and standings (M7, D-043) --------------------------------------

export type MatchStatus = "pending" | "reported" | "not_played";

export type MatchView = {
  id: string;
  round: number;
  homeUserId: string;
  awayUserId: string;
  status: MatchStatus;
  gamesHome: number | null;
  gamesAway: number | null;
  gamesDraw: number | null;
  reportedBy: string | null;
  reportedAt: number | null;
  editedByAdminAt: number | null;
};

export type StandingView = {
  rank: number;
  userId: string;
  seatNo: number;
  points: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  gamesPlayed: number;
  // gamesWon ÷ gamesPlayed, null with no games (A-003).
  gameWinRate: number | null;
};

export type MatchResultInput = {
  gamesHome: number;
  gamesAway: number;
  gamesDraw: number;
};

export async function getMatchesViaApi(
  page: Page,
  draftId: string,
): Promise<MatchView[]> {
  const body = await okJson<{ matches: MatchView[] }>(
    await page.request.get(
      `/api/drafts/${encodeURIComponent(draftId)}/matches`,
    ),
    200,
    "GET matches",
  );
  return body.matches;
}

export async function getStandingsViaApi(
  page: Page,
  draftId: string,
): Promise<StandingView[]> {
  const body = await okJson<{ standings: StandingView[] }>(
    await page.request.get(
      `/api/drafts/${encodeURIComponent(draftId)}/standings`,
    ),
    200,
    "GET standings",
  );
  return body.standings;
}

// The user of `page` (a player of the match, or the admin) reports the
// result of the match.
export async function reportResultViaApi(
  page: Page,
  matchId: string,
  result: MatchResultInput,
): Promise<void> {
  await okJson<unknown>(
    await page.request.post(
      `/api/matches/${encodeURIComponent(matchId)}/result`,
      { data: result },
    ),
    200,
    "POST result",
  );
}
