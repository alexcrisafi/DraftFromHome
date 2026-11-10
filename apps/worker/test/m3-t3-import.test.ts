import {
  ADVENTURE_SCRYFALL_ID,
  DFC_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  FIXTURE_CUBE_ID,
  NOT_FOUND_SCRYFALL_ID,
  OVERRIDE_COLORS_SCRYFALL_ID,
  SPLIT_SCRYFALL_ID,
  buildCubeJson,
  collectionResponse,
  fakeExternalFetch,
  scryfallCardById,
  type ScryfallCard,
} from "@mtg-draft/fakes";
import { parseCubeJson, type CompactCard } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import type { CardCatalog, CatalogCard } from "../src/catalog/catalog";
import type { ExternalFetch } from "../src/externals";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";

// Acceptance tests for M3-T3: the cube import in the Worker (design: Import
// del cubo, Modello dati; D-016, D-024, D-025, D-036, D-037).
//
// POST /api/drafts/:id/import (admin):
// - First call {cubecobraId, cubeName, cards} (strict, 1..1000 compact cards)
//   replaces the copy: drafts gets the cube id and name and
//   cube_synced_at NULL; cube_cards gets one row per card, card_idx 0..n-1 in
//   list order, with the provisional name, colors '[]' and no catalog data.
//   No catalog request. Answer {status: "pending", batchesLeft: ceil(n/75),
//   foundCards: 0, notFound: []}.
// - Next calls {} complete the next (at most) 75 rows without image, by
//   card_idx, with one catalog lookup. Found rows get the catalog data; not
//   found rows (also cards without a `normal` image on
//   https://cards.scryfall.io/) are deleted and reported in `notFound` of
//   that call only. With no pending row left, cube_synced_at is set and the
//   status is "done". foundCards = rows with an image (D-036).
// - Errors: 401 no session; 404 not_found (missing draft, not a member); 403
//   forbidden (member, not admin); 409 draft_started (running, done); 400
//   invalid_request (body); 409 import_not_started ({} before a first call);
//   502 catalog_unavailable (catalog failure, nothing written).
//
// The catalog is the Scryfall one over an injected, recording externalFetch
// that serves the fakes, or an injected fake CardCatalog (AC8).
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names, and every query is filtered by draft.

const BATCH_SIZE = 75;
const MAX_CARDS = 1000;
const SCRYFALL_COLLECTION_URL = "https://api.scryfall.com/cards/collection";
const IMAGE_ORIGIN = "https://cards.scryfall.io/";
// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;
// More calls than any import in this file needs: a guard against a loop that
// never reaches "done".
const MAX_IMPORT_CALLS = 20;

type ImportStatus = "pending" | "done";

type NotFoundCard = { cardIdx: number; scryfallId: string; name: string };

type ImportResponse = {
  status: ImportStatus;
  batchesLeft: number;
  foundCards: number;
  notFound: NotFoundCard[];
};

type DraftView = {
  id: string;
  status: "setup" | "lobby" | "running" | "done";
  config: {
    // D-050: null until the start.
    players: number | null;
    packsPerPlayer: number;
    packSize: number;
    picksPerPass: number;
  };
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    cardCount: number;
  };
  cubeCheck: {
    players: number;
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  // D-050: for how many players the found cards are enough, 0..8.
  maxPlayers: number;
};

type GroupView = { id: string };
type InviteView = { token: string };

type DraftRow = {
  id: string;
  status: string;
  cubecobra_id: string | null;
  cube_name: string | null;
  cube_synced_at: number | null;
};

type CubeCardRow = {
  draft_id: string;
  card_idx: number;
  scryfall_id: string;
  oracle_id: string | null;
  name: string;
  mana_cost: string | null;
  type_line: string | null;
  cmc: number | null;
  colors: string;
  image_url: string | null;
  back_image_url: string | null;
  // DEV-015 (M10-T9, D-059): the CubeCobra elo of the first call.
  elo: number | null;
};

// A row with `colors` parsed, so the comparison does not depend on JSON
// spacing.
type CardRow = Omit<CubeCardRow, "colors"> & { colors: unknown };

type Table = {
  admin: TestUser;
  member: TestUser;
  outsider: TestUser;
  groupId: string;
  draftId: string;
};

// ---- Fixture cube -----------------------------------------------------------

// The compact list the browser sends (M3-T1): 540 cards, with one duplicate
// and one card Scryfall does not know.
function fixtureCube(): { name: string; cards: CompactCard[] } {
  const parsed = parseCubeJson(JSON.parse(JSON.stringify(buildCubeJson())));
  if (!parsed.ok) {
    throw new Error(`fixture cube: ${JSON.stringify(parsed.error)}`);
  }
  return parsed.value;
}

const CUBE = fixtureCube();
const CUBE_CARDS = CUBE.cards;
const NOT_FOUND_IDX = CUBE_CARDS.findIndex(
  (card) => card.scryfallId === NOT_FOUND_SCRYFALL_ID,
);
const FOUND_IN_CUBE = CUBE_CARDS.length - 1;

function firstCallBody(
  cards: readonly CompactCard[] = CUBE_CARDS,
  cubecobraId: string = FIXTURE_CUBE_ID,
  cubeName: string = CUBE.name,
): { cubecobraId: string; cubeName: string; cards: readonly CompactCard[] } {
  return { cubecobraId, cubeName, cards };
}

function batchesFor(count: number): number {
  return Math.ceil(count / BATCH_SIZE);
}

function scryfallCard(id: string): ScryfallCard {
  const card = scryfallCardById.get(id);
  if (card === undefined) {
    throw new Error(`no Scryfall fixture card ${id}`);
  }
  return card;
}

// ---- Recording externalFetch -------------------------------------------------

type RecordedRequest = {
  url: string;
  method: string;
  headers: Headers;
  body: string;
};

type Spy = { requests: RecordedRequest[]; deps: AppDeps };

// Records every external request, then answers it with `respond` (default:
// the in-process fakes, D-020).
function spyDeps(
  respond: (request: Request) => Promise<Response> = fakeExternalFetch,
): Spy {
  const requests: RecordedRequest[] = [];
  const externalFetch = (): ExternalFetch => async (input, init) => {
    const request = new Request(input, init);
    requests.push({
      url: request.url,
      method: request.method,
      headers: new Headers(request.headers),
      body: await request.clone().text(),
    });
    return respond(request);
  };
  return { requests, deps: { externalFetch } };
}

function requestedIds(request: RecordedRequest): string[] {
  const body = JSON.parse(request.body) as { identifiers?: unknown };
  expect(Array.isArray(body.identifiers), request.body).toBe(true);
  const identifiers = body.identifiers as unknown[];
  for (const identifier of identifiers) {
    expect(identifier).toEqual({ id: expect.any(String) });
  }
  return identifiers.map((identifier) => (identifier as { id: string }).id);
}

function expectScryfallRequest(request: RecordedRequest): string[] {
  expect(request.url).toBe(SCRYFALL_COLLECTION_URL);
  expect(request.method).toBe("POST");
  expect(request.headers.get("user-agent")).toBe("MtgDraftApp/0.1");
  expect(request.headers.get("accept")).toBe("application/json");
  const ids = requestedIds(request);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.length).toBeLessThanOrEqual(BATCH_SIZE);
  // One lookup per batch, with the ids of the batch once each.
  expect(new Set(ids).size).toBe(ids.length);
  return ids;
}

// ---- API ----------------------------------------------------------------------

function importPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}/import`;
}

function postImport(
  user: TestUser | undefined,
  draftId: string,
  body: unknown,
  deps: AppDeps,
): Promise<Response> {
  const options: ApiRequestOptions = { method: "POST", json: body };
  if (user !== undefined) {
    options.cookie = user.cookie;
  }
  return callApp(apiRequest(importPath(draftId), options), deps);
}

function postImportRaw(
  user: TestUser,
  draftId: string,
  rawBody: string,
  deps: AppDeps,
): Promise<Response> {
  return callApp(
    apiRequest(importPath(draftId), {
      method: "POST",
      cookie: user.cookie,
      rawBody,
    }),
    deps,
  );
}

async function importOk(
  user: TestUser,
  draftId: string,
  body: unknown,
  deps: AppDeps,
): Promise<ImportResponse> {
  const res = await postImport(user, draftId, body, deps);
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text) as ImportResponse;
}

type ImportCall = { response: ImportResponse; requests: RecordedRequest[] };

// Calls {} until the import is done. Each call records its own requests.
async function continueToDone(
  user: TestUser,
  draftId: string,
  spy: Spy,
): Promise<ImportCall[]> {
  const calls: ImportCall[] = [];
  for (let i = 0; i < MAX_IMPORT_CALLS; i += 1) {
    const before = spy.requests.length;
    const response = await importOk(user, draftId, {}, spy.deps);
    calls.push({ response, requests: spy.requests.slice(before) });
    if (response.status === "done") {
      return calls;
    }
  }
  throw new Error(`import not done after ${MAX_IMPORT_CALLS} calls`);
}

async function fullImport(
  user: TestUser,
  draftId: string,
  spy: Spy,
  cards: readonly CompactCard[] = CUBE_CARDS,
): Promise<ImportCall[]> {
  await importOk(user, draftId, firstCallBody(cards), spy.deps);
  return continueToDone(user, draftId, spy);
}

async function expectJsonError(
  res: Response,
  status: number,
  body: Record<string, unknown>,
  label?: string,
): Promise<void> {
  expect(res.status, label).toBe(status);
  expect(await res.json(), label).toEqual(body);
}

async function createGroup(owner: TestUser, name: string): Promise<string> {
  const res = await callApi("/api/groups", {
    method: "POST",
    cookie: owner.cookie,
    json: { name },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as GroupView).id;
}

async function joinGroup(
  owner: TestUser,
  groupId: string,
  members: TestUser[],
): Promise<void> {
  const res = await callApi(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
    { method: "POST", cookie: owner.cookie },
  );
  expect(res.status).toBe(201);
  const invite = (await res.json()) as InviteView;
  for (const member of members) {
    const joined = await callApi(
      `/api/invites/${encodeURIComponent(invite.token)}/join`,
      { method: "POST", cookie: member.cookie },
    );
    expect(joined.status).toBe(200);
  }
}

async function createDraft(admin: TestUser, groupId: string): Promise<string> {
  const res = await callApi(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
    { method: "POST", cookie: admin.cookie },
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as DraftView).id;
}

// The admin owns the group, the member is another member of the group, the
// outsider is not in the group.
async function setupTable(prefix: string): Promise<Table> {
  const admin = await loginAs(`${prefix}_admin`);
  const member = await loginAs(`${prefix}_member`);
  const outsider = await loginAs(`${prefix}_outsider`);
  const groupId = await createGroup(admin, `${prefix} Group`);
  await joinGroup(admin, groupId, [member]);
  const draftId = await createDraft(admin, groupId);
  return { admin, member, outsider, groupId, draftId };
}

async function getDraftView(
  user: TestUser,
  draftId: string,
): Promise<DraftView> {
  const res = await callApi(`/api/drafts/${encodeURIComponent(draftId)}`, {
    cookie: user.cookie,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as DraftView;
}

function patchDraft(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return callApi(`/api/drafts/${encodeURIComponent(draftId)}`, {
    method: "PATCH",
    cookie: user.cookie,
    json: body,
  });
}

// ---- D1 -------------------------------------------------------------------

async function draftRow(draftId: string): Promise<DraftRow | null> {
  return env.DB.prepare(
    "SELECT id, status, cubecobra_id, cube_name, cube_synced_at FROM drafts WHERE id = ?",
  )
    .bind(draftId)
    .first<DraftRow>();
}

async function cubeRows(draftId: string): Promise<CardRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM cube_cards WHERE draft_id = ? ORDER BY card_idx",
  )
    .bind(draftId)
    .all<CubeCardRow>();
  return results.map((row) => ({
    ...row,
    colors: JSON.parse(row.colors) as unknown,
  }));
}

async function foundRowCount(draftId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM cube_cards WHERE draft_id = ? AND image_url IS NOT NULL",
  )
    .bind(draftId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Forces a status, like the start of M4-T1 would.
async function forceStatus(
  draftId: string,
  status: "lobby" | "running" | "done",
): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE drafts SET status = ?, seed = ?, started_at = ?, finished_at = ? WHERE id = ?",
  )
    .bind(
      status,
      status === "lobby" ? null : "seed-m3-t3",
      status === "lobby" ? null : now - 10_000,
      status === "done" ? now : null,
      draftId,
    )
    .run();
}

// Row right after the first call: the compact card, no catalog data.
function pendingRow(
  draftId: string,
  cardIdx: number,
  card: CompactCard,
): CardRow {
  return {
    draft_id: draftId,
    card_idx: cardIdx,
    scryfall_id: card.scryfallId,
    oracle_id: null,
    name: card.name,
    mana_cost: null,
    type_line: null,
    cmc: null,
    colors: [],
    image_url: null,
    back_image_url: null,
    // DEV-015 (M10-T9, D-059): elo comes from the first call.
    elo: card.elo ?? null,
  };
}

function pendingRows(
  draftId: string,
  cards: readonly CompactCard[],
): CardRow[] {
  return cards.map((card, i) => pendingRow(draftId, i, card));
}

// Row after the catalog lookup, from the Scryfall card. Double-faced cards
// have no top-level image, mana cost or colors: the front face gives them,
// and the back face gives the back image (design: Immagini).
function foundRow(
  draftId: string,
  cardIdx: number,
  card: ScryfallCard,
  // DEV-015 (M10-T9, D-059): the elo of the first call, kept by the batches.
  elo: number | null = null,
): CardRow {
  const [front, back] = card.card_faces ?? [];
  const topImage = card.image_uris?.normal;
  return {
    draft_id: draftId,
    card_idx: cardIdx,
    scryfall_id: card.id,
    oracle_id: card.oracle_id,
    name: card.name,
    mana_cost: card.mana_cost ?? front?.mana_cost ?? null,
    type_line: card.type_line,
    cmc: card.cmc,
    colors: card.colors ?? front?.colors ?? [],
    image_url: topImage ?? front?.image_uris?.normal ?? null,
    back_image_url:
      topImage === undefined ? (back?.image_uris?.normal ?? null) : null,
    elo,
  };
}

// Every row of the fixture cube after a full import.
function importedCubeRows(draftId: string): CardRow[] {
  return CUBE_CARDS.flatMap((card, i) =>
    card.scryfallId === NOT_FOUND_SCRYFALL_ID
      ? []
      : [foundRow(draftId, i, scryfallCard(card.scryfallId), card.elo ?? null)],
  );
}

function rowOf(rows: readonly CardRow[], scryfallId: string): CardRow {
  const row = rows.find((r) => r.scryfall_id === scryfallId);
  if (row === undefined) {
    throw new Error(`no row for ${scryfallId}`);
  }
  return row;
}

function expectRecent(value: number | null, before: number, after: number) {
  expect(value).not.toBeNull();
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

function sortedNotFound(calls: readonly ImportCall[]): NotFoundCard[] {
  return calls
    .flatMap((call) => call.response.notFound)
    .sort((a, b) => a.cardIdx - b.cardIdx);
}

// ---- Fake catalog (AC8) ---------------------------------------------------

function inventedId(n: number): string {
  return `c0ffee00-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function inventedCompactCard(n: number): CompactCard {
  return {
    scryfallId: inventedId(n),
    name: `Invented Card ${String(n)}`,
    type: "Creature",
    cmc: 2,
    colors: ["G"],
    parsedCost: ["g", "1"],
    layout: "normal",
  };
}

function inventedCatalogCard(id: string, withBack: boolean): CatalogCard {
  return {
    id,
    oracleId: `oracle-${id}`,
    name: `Catalog Name ${id}`,
    manaCost: "{1}{G}{G}",
    typeLine: "Creature — Invented Beast",
    cmc: 3,
    colors: ["G"],
    imageUrl: `${IMAGE_ORIGIN}normal/front/c/0/${id}.jpg`,
    backImageUrl: withBack ? `${IMAGE_ORIGIN}normal/back/c/0/${id}.jpg` : null,
  };
}

// ---- Tests ----------------------------------------------------------------

describe("M3-T3 cube import in the Worker", () => {
  it("M3-T3-AC1: the first call stores the compact list without images and answers the batches left", async () => {
    const table = await setupTable("m3t3_ac1");
    const spy = spyDeps();

    const response = await importOk(
      table.admin,
      table.draftId,
      firstCallBody(),
      spy.deps,
    );

    expect(CUBE_CARDS).toHaveLength(540);
    expect(response).toEqual({
      status: "pending",
      batchesLeft: 8,
      foundCards: 0,
      notFound: [],
    });
    // The list only: no catalog request.
    expect(spy.requests).toEqual([]);

    // One row per card, in list order; the duplicate is two rows.
    const rows = await cubeRows(table.draftId);
    expect(rows).toEqual(pendingRows(table.draftId, CUBE_CARDS));
    expect(
      rows.filter((row) => row.scryfall_id === DUPLICATE_SCRYFALL_ID),
    ).toHaveLength(2);
    expect(await foundRowCount(table.draftId)).toBe(0);

    expect(await draftRow(table.draftId)).toEqual({
      id: table.draftId,
      status: "setup",
      cubecobra_id: FIXTURE_CUBE_ID,
      cube_name: CUBE.name,
      cube_synced_at: null,
    });
    const view = await getDraftView(table.admin, table.draftId);
    expect(view.cube).toEqual({
      cubecobraId: FIXTURE_CUBE_ID,
      name: CUBE.name,
      syncedAt: null,
      cardCount: 0,
    });
  });

  it("M3-T3-AC2: each next call completes at most 75 cards with one Scryfall request with User-Agent and Accept", async () => {
    const table = await setupTable("m3t3_ac2");
    const spy = spyDeps();
    await importOk(table.admin, table.draftId, firstCallBody(), spy.deps);

    const calls: ImportCall[] = [];
    for (let i = 0; i < MAX_IMPORT_CALLS; i += 1) {
      const before = Date.now();
      const requestsBefore = spy.requests.length;
      const response = await importOk(table.admin, table.draftId, {}, spy.deps);
      const after = Date.now();
      const call = { response, requests: spy.requests.slice(requestsBefore) };
      calls.push(call);
      const label = `call ${String(i + 1)}`;

      // One Scryfall request, for the next 75 cards by card_idx.
      expect(call.requests, label).toHaveLength(1);
      const [request] = call.requests;
      if (request === undefined) {
        throw new Error(label);
      }
      const ids = expectScryfallRequest(request);
      const batch = CUBE_CARDS.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE);
      expect(new Set(ids), label).toEqual(
        new Set(batch.map((card) => card.scryfallId)),
      );

      // batchesLeft goes down by one; foundCards counts the found rows.
      const processed = Math.min((i + 1) * BATCH_SIZE, CUBE_CARDS.length);
      const missing = processed > NOT_FOUND_IDX ? 1 : 0;
      expect(response.batchesLeft, label).toBe(8 - (i + 1));
      expect(response.foundCards, label).toBe(processed - missing);
      expect(await foundRowCount(table.draftId), label).toBe(
        processed - missing,
      );

      const row = await draftRow(table.draftId);
      if (response.status === "done") {
        expect(response.batchesLeft, label).toBe(0);
        expectRecent(row?.cube_synced_at ?? null, before, after);
        break;
      }
      expect(response.status, label).toBe("pending");
      expect(row?.cube_synced_at, label).toBeNull();
    }
    expect(calls).toHaveLength(8);
    expect(calls.at(-1)?.response.status).toBe("done");

    // Every found card has the Scryfall data, in card_idx order.
    const rows = await cubeRows(table.draftId);
    expect(rows).toEqual(importedCubeRows(table.draftId));
    for (const row of rows) {
      expect(row.image_url?.startsWith(IMAGE_ORIGIN), row.scryfall_id).toBe(
        true,
      );
      if (row.back_image_url !== null) {
        expect(row.back_image_url.startsWith(IMAGE_ORIGIN)).toBe(true);
      }
    }

    // Double-faced card: front and back images.
    const dfc = rowOf(rows, DFC_SCRYFALL_ID);
    expect(dfc.image_url).not.toBeNull();
    expect(dfc.back_image_url).not.toBeNull();
    expect(dfc.back_image_url).not.toBe(dfc.image_url);
    expect(dfc.colors).toEqual(["G"]);

    // Split and adventure: one top-level image, no back image.
    for (const id of [SPLIT_SCRYFALL_ID, ADVENTURE_SCRYFALL_ID]) {
      const row = rowOf(rows, id);
      expect(row.image_url, id).toBe(scryfallCard(id).image_uris?.normal);
      expect(row.back_image_url, id).toBeNull();
    }
    expect(rowOf(rows, SPLIT_SCRYFALL_ID).name).toBe(
      scryfallCard(SPLIT_SCRYFALL_ID).name,
    );

    // The owner's color change on the cube is ignored: Scryfall colors.
    const overridden = rowOf(rows, OVERRIDE_COLORS_SCRYFALL_ID);
    expect(overridden.colors).toEqual(
      scryfallCard(OVERRIDE_COLORS_SCRYFALL_ID).colors,
    );
    expect(overridden.colors).not.toEqual(["U", "R"]);

    // The duplicate: two complete rows.
    const duplicates = rows.filter(
      (row) => row.scryfall_id === DUPLICATE_SCRYFALL_ID,
    );
    expect(duplicates).toHaveLength(2);
    expect(duplicates.every((row) => row.image_url !== null)).toBe(true);

    // A call after the end changes nothing and asks nothing.
    const requestsBefore = spy.requests.length;
    const again = await importOk(table.admin, table.draftId, {}, spy.deps);
    expect(again).toEqual({
      status: "done",
      batchesLeft: 0,
      foundCards: FOUND_IN_CUBE,
      notFound: [],
    });
    expect(spy.requests).toHaveLength(requestsBefore);
    expect(await cubeRows(table.draftId)).toEqual(rows);
    expect((await draftRow(table.draftId))?.cube_synced_at).not.toBeNull();
  });

  it("M3-T3-AC3: not found cards are reported to the admin, left out of the draft and not counted as found", async () => {
    const table = await setupTable("m3t3_ac3");
    const spy = spyDeps();

    const first = await importOk(
      table.admin,
      table.draftId,
      firstCallBody(),
      spy.deps,
    );
    expect(first.notFound).toEqual([]);
    const calls = await continueToDone(table.admin, table.draftId, spy);

    // Reported once, in the call of its batch.
    const notFoundCard = CUBE_CARDS[NOT_FOUND_IDX];
    expect(notFoundCard).toBeDefined();
    expect(sortedNotFound(calls)).toEqual([
      {
        cardIdx: NOT_FOUND_IDX,
        scryfallId: NOT_FOUND_SCRYFALL_ID,
        name: notFoundCard?.name,
      },
    ]);
    expect(calls.at(-1)?.response.foundCards).toBe(FOUND_IN_CUBE);

    // Not in the draft.
    const rows = await cubeRows(table.draftId);
    expect(rows).toHaveLength(FOUND_IN_CUBE);
    expect(rows.some((row) => row.scryfall_id === NOT_FOUND_SCRYFALL_ID)).toBe(
      false,
    );
    expect(rows.some((row) => row.card_idx === NOT_FOUND_IDX)).toBe(false);

    // 5 x 18 = 90 cards a player: the 540-card list would be enough for 6
    // players (540), but only 539 are found, so the cube is enough for 5
    // (D-050: the players are the joined members, maxPlayers 0..8).
    const patched = await patchDraft(table.admin, table.draftId, {
      packsPerPlayer: 5,
      packSize: 18,
    });
    expect(patched.status).toBe(200);
    const view = await getDraftView(table.admin, table.draftId);
    expect(view.cube.cardCount).toBe(FOUND_IN_CUBE);
    expect(view.cube.syncedAt).not.toBeNull();
    expect(view.cubeCheck).toEqual({
      players: 2,
      required: 180,
      available: FOUND_IN_CUBE,
      missing: 0,
      enough: true,
    });
    expect(view.maxPlayers).toBe(5);
    expect((await draftRow(table.draftId))?.status).toBe("setup");
  });

  it("M3-T3-AC3: cards without a normal image on https://cards.scryfall.io/ count as not found (D-037)", async () => {
    const table = await setupTable("m3t3_ac3_img");
    const cards = CUBE_CARDS.slice(0, 10);
    const badImage: Record<number, (card: Record<string, unknown>) => void> = {
      2: (card) => {
        delete card.image_uris;
      },
      4: (card) => {
        card.image_uris = {
          normal: "https://images.example.invalid/normal/card.jpg",
        };
      },
      6: (card) => {
        const uris = card.image_uris as Record<string, string>;
        uris.normal = uris.normal?.replace("https://", "http://") ?? "";
      },
      8: (card) => {
        const uris = card.image_uris as Record<string, string>;
        uris.normal =
          uris.normal?.replace(
            "https://cards.scryfall.io/",
            "https://cards.scryfall.io.example.invalid/",
          ) ?? "";
      },
    };
    const badIds = new Map(
      Object.entries(badImage).map(([idx, edit]) => [
        cards[Number(idx)]?.scryfallId,
        edit,
      ]),
    );
    // Scryfall answers from the fixture, with the images of four cards
    // missing or elsewhere. A deep copy: the fixture objects are shared.
    const spy = spyDeps(async (request) => {
      const body = (await request.clone().json()) as {
        identifiers: { id: string }[];
      };
      const answer = JSON.parse(
        JSON.stringify(collectionResponse(body.identifiers)),
      ) as { data: Record<string, unknown>[] };
      for (const card of answer.data) {
        badIds.get(card.id as string)?.(card);
      }
      return Response.json(answer);
    });

    await importOk(table.admin, table.draftId, firstCallBody(cards), spy.deps);
    const calls = await continueToDone(table.admin, table.draftId, spy);

    expect(calls).toHaveLength(1);
    expect(sortedNotFound(calls)).toEqual(
      [2, 4, 6, 8].map((idx) => ({
        cardIdx: idx,
        scryfallId: cards[idx]?.scryfallId,
        name: cards[idx]?.name,
      })),
    );
    expect(calls[0]?.response.foundCards).toBe(6);
    const rows = await cubeRows(table.draftId);
    expect(rows.map((row) => row.card_idx)).toEqual([0, 1, 3, 5, 7, 9]);
    expect(rows.every((row) => row.image_url?.startsWith(IMAGE_ORIGIN))).toBe(
      true,
    );
  });

  it("M3-T3-AC4: a new sync replaces the previous copy", async () => {
    const table = await setupTable("m3t3_ac4");
    const spy = spyDeps();
    await fullImport(table.admin, table.draftId, spy);
    const firstSyncedAt = (await draftRow(table.draftId))?.cube_synced_at;
    expect(firstSyncedAt).not.toBeNull();

    // Another draft of the group, with its own copy, must not change.
    const otherDraftId = await createDraft(table.admin, table.groupId);
    const otherCards = CUBE_CARDS.slice(400, 420);
    await importOk(
      table.admin,
      otherDraftId,
      firstCallBody(otherCards, "other-draft-cube", "Other Draft Cube"),
      spy.deps,
    );
    const otherRowsBefore = await cubeRows(otherDraftId);
    expect(otherRowsBefore).toHaveLength(20);

    // New first call: 100 cards of another cube.
    const newCards = CUBE_CARDS.slice(200, 300);
    const response = await importOk(
      table.admin,
      table.draftId,
      firstCallBody(newCards, "m3t3-replacement", "Replacement Cube"),
      spy.deps,
    );
    expect(response).toEqual({
      status: "pending",
      batchesLeft: 2,
      foundCards: 0,
      notFound: [],
    });
    expect(await cubeRows(table.draftId)).toEqual(
      pendingRows(table.draftId, newCards),
    );
    expect(await draftRow(table.draftId)).toEqual({
      id: table.draftId,
      status: "setup",
      cubecobra_id: "m3t3-replacement",
      cube_name: "Replacement Cube",
      cube_synced_at: null,
    });
    const pendingView = await getDraftView(table.admin, table.draftId);
    expect(pendingView.cube).toEqual({
      cubecobraId: "m3t3-replacement",
      name: "Replacement Cube",
      syncedAt: null,
      cardCount: 0,
    });

    // cube_synced_at stays NULL until the new import is done.
    const before = Date.now();
    const calls = await continueToDone(table.admin, table.draftId, spy);
    const after = Date.now();
    expect(calls.map((call) => call.response)).toEqual([
      { status: "pending", batchesLeft: 1, foundCards: 75, notFound: [] },
      { status: "done", batchesLeft: 0, foundCards: 100, notFound: [] },
    ]);
    expect(await cubeRows(table.draftId)).toEqual(
      newCards.map((card, i) =>
        foundRow(
          table.draftId,
          i,
          scryfallCard(card.scryfallId),
          card.elo ?? null,
        ),
      ),
    );
    expectRecent(
      (await draftRow(table.draftId))?.cube_synced_at ?? null,
      before,
      after,
    );

    expect(await cubeRows(otherDraftId)).toEqual(otherRowsBefore);
  });

  it("M3-T3-AC4: a new sync while an import is pending replaces the copy", async () => {
    const table = await setupTable("m3t3_ac4_pending");
    const spy = spyDeps();
    await importOk(table.admin, table.draftId, firstCallBody(), spy.deps);
    await importOk(table.admin, table.draftId, {}, spy.deps);
    expect(await foundRowCount(table.draftId)).toBe(74);

    const newCards = CUBE_CARDS.slice(0, 100);
    const response = await importOk(
      table.admin,
      table.draftId,
      firstCallBody(newCards, "m3t3-pending-replacement", "Pending Cube"),
      spy.deps,
    );
    expect(response).toEqual({
      status: "pending",
      batchesLeft: 2,
      foundCards: 0,
      notFound: [],
    });
    expect(await cubeRows(table.draftId)).toEqual(
      pendingRows(table.draftId, newCards),
    );
    expect((await draftRow(table.draftId))?.cube_name).toBe("Pending Cube");

    const calls = await continueToDone(table.admin, table.draftId, spy);
    expect(calls).toHaveLength(2);
    expect(sortedNotFound(calls)).toEqual([
      {
        cardIdx: NOT_FOUND_IDX,
        scryfallId: NOT_FOUND_SCRYFALL_ID,
        name: newCards[NOT_FOUND_IDX]?.name,
      },
    ]);
    expect(calls.at(-1)?.response.foundCards).toBe(99);
    expect(await cubeRows(table.draftId)).toHaveLength(99);
    expect((await draftRow(table.draftId))?.cube_synced_at).not.toBeNull();
  });

  for (const status of ["running", "done"] as const) {
    it(`M3-T3-AC5: with the draft ${status}, the import answers 409 draft_started and changes nothing`, async () => {
      const table = await setupTable(`m3t3_ac5_${status}`);
      const setupSpy = spyDeps();
      await importOk(
        table.admin,
        table.draftId,
        firstCallBody(),
        setupSpy.deps,
      );
      await importOk(table.admin, table.draftId, {}, setupSpy.deps);
      await forceStatus(table.draftId, status);
      const rowsBefore = await cubeRows(table.draftId);
      const draftBefore = await draftRow(table.draftId);

      const spy = spyDeps();
      await expectJsonError(
        await postImport(
          table.admin,
          table.draftId,
          firstCallBody(CUBE_CARDS.slice(0, 10), "m3t3-late", "Late Cube"),
          spy.deps,
        ),
        409,
        { error: "draft_started" },
        "first call",
      );
      await expectJsonError(
        await postImport(table.admin, table.draftId, {}, spy.deps),
        409,
        { error: "draft_started" },
        "next call",
      );

      expect(spy.requests).toEqual([]);
      expect(await cubeRows(table.draftId)).toEqual(rowsBefore);
      expect(await draftRow(table.draftId)).toEqual(draftBefore);
    });
  }

  it("M3-T3-AC5: the import is allowed in lobby (D-037)", async () => {
    const table = await setupTable("m3t3_ac5_lobby");
    const spy = spyDeps();
    await forceStatus(table.draftId, "lobby");
    const cards = CUBE_CARDS.slice(0, 5);

    expect(
      await importOk(
        table.admin,
        table.draftId,
        firstCallBody(cards),
        spy.deps,
      ),
    ).toEqual({
      status: "pending",
      batchesLeft: 1,
      foundCards: 0,
      notFound: [],
    });
    expect(await importOk(table.admin, table.draftId, {}, spy.deps)).toEqual({
      status: "done",
      batchesLeft: 0,
      foundCards: 5,
      notFound: [],
    });
  });

  it("M3-T3-AC6: only the draft admin imports: another member gets 403, a non-member 404", async () => {
    const table = await setupTable("m3t3_ac6");
    const setupSpy = spyDeps();
    await importOk(
      table.admin,
      table.draftId,
      firstCallBody(CUBE_CARDS.slice(0, 30)),
      setupSpy.deps,
    );
    const rowsBefore = await cubeRows(table.draftId);
    const draftBefore = await draftRow(table.draftId);

    const spy = spyDeps();
    const bodies: [string, unknown][] = [
      [
        "first call",
        firstCallBody(CUBE_CARDS.slice(100, 110), "m3t3-hijack", "Hijack"),
      ],
      ["next call", {}],
    ];
    for (const [label, body] of bodies) {
      await expectJsonError(
        await postImport(table.member, table.draftId, body, spy.deps),
        403,
        { error: "forbidden" },
        `member, ${label}`,
      );
      await expectJsonError(
        await postImport(table.outsider, table.draftId, body, spy.deps),
        404,
        { error: "not_found" },
        `outsider, ${label}`,
      );
      await expectJsonError(
        await postImport(table.admin, crypto.randomUUID(), body, spy.deps),
        404,
        { error: "not_found" },
        `missing draft, ${label}`,
      );
      const anonymous = await postImport(
        undefined,
        table.draftId,
        body,
        spy.deps,
      );
      expect(anonymous.status, `no session, ${label}`).toBe(401);
    }

    expect(spy.requests).toEqual([]);
    expect(await cubeRows(table.draftId)).toEqual(rowsBefore);
    expect(await draftRow(table.draftId)).toEqual(draftBefore);
  });

  it("M3-T3-AC8: the import works the same with a fake CardCatalog instead of Scryfall", async () => {
    const table = await setupTable("m3t3_ac8");
    const cards = Array.from({ length: 80 }, (_, i) => inventedCompactCard(i));
    const unknownId = inventedId(5);
    const backId = inventedId(7);
    const lookups: string[][] = [];
    const catalog: CardCatalog = {
      lookup: (ids) => {
        lookups.push([...ids]);
        return Promise.resolve({
          found: ids
            .filter((id) => id !== unknownId)
            .map((id) => inventedCatalogCard(id, id === backId)),
          notFound: ids.filter((id) => id === unknownId),
        });
      },
    };
    const spy = spyDeps();
    const deps: AppDeps = { ...spy.deps, catalog: () => catalog };

    expect(
      await importOk(
        table.admin,
        table.draftId,
        firstCallBody(cards, "invented-cube", "Invented Cube"),
        deps,
      ),
    ).toEqual({
      status: "pending",
      batchesLeft: 2,
      foundCards: 0,
      notFound: [],
    });
    expect(lookups).toEqual([]);

    expect(await importOk(table.admin, table.draftId, {}, deps)).toEqual({
      status: "pending",
      batchesLeft: 1,
      foundCards: 74,
      notFound: [
        { cardIdx: 5, scryfallId: unknownId, name: "Invented Card 5" },
      ],
    });
    expect(await importOk(table.admin, table.draftId, {}, deps)).toEqual({
      status: "done",
      batchesLeft: 0,
      foundCards: 79,
      notFound: [],
    });

    // One lookup per call, with the ids of the batch.
    expect(lookups.map((ids) => new Set(ids))).toEqual([
      new Set(cards.slice(0, BATCH_SIZE).map((card) => card.scryfallId)),
      new Set(cards.slice(BATCH_SIZE).map((card) => card.scryfallId)),
    ]);
    // Rows hold the catalog data, not Scryfall data.
    expect(await cubeRows(table.draftId)).toEqual(
      cards.flatMap((card, i) => {
        if (card.scryfallId === unknownId) {
          return [];
        }
        const data = inventedCatalogCard(
          card.scryfallId,
          card.scryfallId === backId,
        );
        return [
          {
            draft_id: table.draftId,
            card_idx: i,
            scryfall_id: card.scryfallId,
            oracle_id: data.oracleId,
            name: data.name,
            mana_cost: data.manaCost,
            type_line: data.typeLine,
            cmc: data.cmc,
            colors: data.colors,
            image_url: data.imageUrl,
            back_image_url: data.backImageUrl,
            // DEV-015 (M10-T9, D-059): elo comes from the first call.
            elo: card.elo ?? null,
          },
        ];
      }),
    );
    expect((await draftRow(table.draftId))?.cube_synced_at).not.toBeNull();
    // No external request at all.
    expect(spy.requests).toEqual([]);
  });

  it("M3-T3: an invalid body answers 400 invalid_request and changes nothing", async () => {
    const table = await setupTable("m3t3_400");
    const spy = spyDeps();
    const tooMany = Array.from(
      { length: MAX_CARDS + 1 },
      (_, i) => CUBE_CARDS[i % CUBE_CARDS.length] as CompactCard,
    );
    const valid = firstCallBody(CUBE_CARDS.slice(0, 3));
    const [card] = CUBE_CARDS;
    const invalidBodies: [string, unknown][] = [
      ["array", []],
      ["string", "import"],
      ["null", null],
      ["unknown key", { ...valid, extra: 1 }],
      ["unknown key on next call", { continue: true }],
      ["no cards", { cubecobraId: FIXTURE_CUBE_ID, cubeName: CUBE.name }],
      ["only cards", { cards: valid.cards }],
      ["zero cards", { ...valid, cards: [] }],
      ["1001 cards", { ...valid, cards: tooMany }],
      ["cards not an array", { ...valid, cards: "x" }],
      ["unknown card key", { ...valid, cards: [{ ...card, imgUrl: "x" }] }],
      [
        "bad scryfallId",
        { ...valid, cards: [{ ...card, scryfallId: "not-a-uuid" }] },
      ],
      ["card without name", { ...valid, cards: [{ ...card, name: "" }] }],
      ["cubecobraId with space", { ...valid, cubecobraId: "bad id" }],
      ["cubecobraId with slash", { ...valid, cubecobraId: "a/b" }],
      ["empty cubecobraId", { ...valid, cubecobraId: "" }],
      ["cubecobraId too long", { ...valid, cubecobraId: "a".repeat(101) }],
      ["cubecobraId not a string", { ...valid, cubecobraId: 42 }],
      ["cubeName too long", { ...valid, cubeName: "n".repeat(201) }],
      ["cubeName not a string", { ...valid, cubeName: 42 }],
    ];

    for (const [label, body] of invalidBodies) {
      await expectJsonError(
        await postImport(table.admin, table.draftId, body, spy.deps),
        400,
        { error: "invalid_request" },
        label,
      );
    }
    await expectJsonError(
      await postImportRaw(table.admin, table.draftId, "{not json", spy.deps),
      400,
      { error: "invalid_request" },
      "malformed JSON",
    );
    expect(spy.requests).toEqual([]);
    expect(await cubeRows(table.draftId)).toEqual([]);
    expect(await draftRow(table.draftId)).toEqual({
      id: table.draftId,
      status: "setup",
      cubecobra_id: null,
      cube_name: null,
      cube_synced_at: null,
    });

    // The limits themselves are accepted.
    const maxCards = tooMany.slice(0, MAX_CARDS);
    expect(
      await importOk(
        table.admin,
        table.draftId,
        firstCallBody(maxCards, "a".repeat(100), "n".repeat(200)),
        spy.deps,
      ),
    ).toEqual({
      status: "pending",
      batchesLeft: batchesFor(MAX_CARDS),
      foundCards: 0,
      notFound: [],
    });
    expect(await cubeRows(table.draftId)).toHaveLength(MAX_CARDS);
    expect(spy.requests).toEqual([]);
  });

  it("M3-T3: a next call before any first call answers 409 import_not_started", async () => {
    const table = await setupTable("m3t3_not_started");
    const spy = spyDeps();

    await expectJsonError(
      await postImport(table.admin, table.draftId, {}, spy.deps),
      409,
      { error: "import_not_started" },
    );
    expect(spy.requests).toEqual([]);
    expect(await cubeRows(table.draftId)).toEqual([]);
    expect((await draftRow(table.draftId))?.cube_synced_at).toBeNull();
  });

  it("M3-T3: a catalog failure answers 502 catalog_unavailable and writes nothing", async () => {
    const table = await setupTable("m3t3_502");
    const setupSpy = spyDeps();
    await importOk(table.admin, table.draftId, firstCallBody(), setupSpy.deps);
    const rowsBefore = await cubeRows(table.draftId);
    const draftBefore = await draftRow(table.draftId);

    const failures: [string, (request: Request) => Promise<Response>][] = [
      [
        "Scryfall 500",
        () =>
          Promise.resolve(
            Response.json(
              { object: "error", status: 500, details: "boom" },
              { status: 500 },
            ),
          ),
      ],
      [
        "Scryfall 429",
        () =>
          Promise.resolve(
            Response.json(
              { object: "error", status: 429, details: "slow down" },
              { status: 429 },
            ),
          ),
      ],
      [
        "network error",
        () => Promise.reject(new TypeError("Network connection lost")),
      ],
      [
        "not a collection",
        () => Promise.resolve(Response.json({ object: "list" })),
      ],
      [
        "not JSON",
        () =>
          Promise.resolve(
            new Response("<html>oops</html>", {
              headers: { "content-type": "text/html" },
            }),
          ),
      ],
    ];
    for (const [label, respond] of failures) {
      const spy = spyDeps(respond);
      await expectJsonError(
        await postImport(table.admin, table.draftId, {}, spy.deps),
        502,
        { error: "catalog_unavailable" },
        label,
      );
      expect(spy.requests, label).toHaveLength(1);
      expect(await cubeRows(table.draftId), label).toEqual(rowsBefore);
      expect(await draftRow(table.draftId), label).toEqual(draftBefore);
    }

    // The same batch is done on the next good call.
    expect(
      await importOk(table.admin, table.draftId, {}, setupSpy.deps),
    ).toEqual({
      status: "pending",
      batchesLeft: 7,
      foundCards: BATCH_SIZE - 1,
      notFound: [
        {
          cardIdx: NOT_FOUND_IDX,
          scryfallId: NOT_FOUND_SCRYFALL_ID,
          name: CUBE_CARDS[NOT_FOUND_IDX]?.name,
        },
      ],
    });
  });
});
