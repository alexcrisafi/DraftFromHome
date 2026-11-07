import {
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
  NOT_FOUND_SCRYFALL_ID,
  PRIVATE_CUBE_ID,
} from "@mtg-draft/fakes";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createExternalFetch } from "../src/externals";
import worker from "../src/index";
import { BlockedNetworkError, takeBlockedRequests } from "./network-guard";

// Acceptance tests for M0-T5-AC6: with EXTERNALS=fake a fake Scryfall answers
// POST /cards/collection and a fake CubeCobra answers
// GET /cube/api/cubeJSON/:id from the fixtures, with an id that gives 404
// (design: Import del cubo; D-016, D-020).
//
// Worker code calls the real URLs through `createExternalFetch(env)`; in fake
// mode the request is served in process, without network. The browser reaches
// the CubeCobra fake under /__fakes/cubecobra/*, on the same origin. The test
// env (vitest.config.ts) sets ENV=local and EXTERNALS=fake.

type WorkerModule = {
  fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Response | Promise<Response>;
};

const SCRYFALL_COLLECTION_URL = "https://api.scryfall.com/cards/collection";
const CUBECOBRA_ORIGIN = "https://cubecobra.com";
const SCRYFALL_HEADERS = {
  "User-Agent": "MtgDraftApp/0.1",
  Accept: "application/json",
  "Content-Type": "application/json",
} as const;
const MAX_IDENTIFIERS = 75;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function jsonObject(res: Response): Promise<Record<string, unknown>> {
  const body: unknown = await res.json();
  if (!isRecord(body)) {
    throw new Error(`expected a JSON object, got ${JSON.stringify(body)}`);
  }
  return body;
}

function arrayField(obj: Record<string, unknown>, key: string): unknown[] {
  const value = obj[key];
  if (!Array.isArray(value)) {
    throw new Error(`${key} is not an array`);
  }
  return value;
}

function mainboardOf(cube: Record<string, unknown>): Record<string, unknown>[] {
  const cards = cube.cards;
  if (!isRecord(cards)) {
    throw new Error("cubeJSON has no cards object");
  }
  return arrayField(cards, "mainboard").filter(isRecord);
}

function scryfallIdOf(card: Record<string, unknown>): string {
  const details = card.details;
  const id = isRecord(details) ? details.scryfall_id : undefined;
  if (typeof id !== "string" || id === "") {
    throw new Error(
      `card without details.scryfall_id: ${JSON.stringify(card)}`,
    );
  }
  return id;
}

function cubeJsonUrl(id: string): string {
  return `${CUBECOBRA_ORIGIN}/cube/api/cubeJSON/${encodeURIComponent(id)}`;
}

// Unique mainboard scryfall_ids of the fixture cube, read through the fake
// CubeCobra as the importer would.
async function fixtureScryfallIds(): Promise<string[]> {
  const res = await createExternalFetch(env)(cubeJsonUrl(FIXTURE_CUBE_ID));
  expect(res.status).toBe(200);
  const ids = mainboardOf(await jsonObject(res)).map(scryfallIdOf);
  return [...new Set(ids)];
}

function postCollection(
  identifiers: { id: string }[],
  headers: Record<string, string> = SCRYFALL_HEADERS,
): Promise<Response> {
  return createExternalFetch(env)(SCRYFALL_COLLECTION_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ identifiers }),
  });
}

function withoutHeader(name: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(SCRYFALL_HEADERS).filter(
      ([key]) => key.toLowerCase() !== name.toLowerCase(),
    ),
  );
}

// Copy of the test env with some bindings changed.
function envWith(overrides: Record<string, string>): Env {
  return { ...env, ...overrides } as unknown as Env;
}

// Calls the Worker module directly, so the test can choose the env.
async function fetchWorkerWithEnv(
  url: string,
  testEnv: Env,
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await (worker as unknown as WorkerModule).fetch(
    new Request(url),
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("M0-T5 CubeCobra and Scryfall fakes", () => {
  it("M0-T5-AC6: fake Scryfall answers POST /cards/collection from the fixture", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let networkCalls: number;
    try {
      const ids = await fixtureScryfallIds();
      expect(ids).toContain(NOT_FOUND_SCRYFALL_ID);
      const found = ids.filter((id) => id !== NOT_FOUND_SCRYFALL_ID);
      expect(found.length).toBeGreaterThanOrEqual(MAX_IDENTIFIERS);

      // A full batch of 75, with the one id that Scryfall does not know.
      const batch = [
        ...found.slice(0, MAX_IDENTIFIERS - 1),
        NOT_FOUND_SCRYFALL_ID,
      ].map((id) => ({ id }));
      expect(batch).toHaveLength(MAX_IDENTIFIERS);

      const res = await postCollection(batch);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toMatch(
        /^application\/json/,
      );
      const body = await jsonObject(res);
      expect(body.object).toBe("list");
      const data = arrayField(body, "data").filter(isRecord);
      expect(data).toHaveLength(MAX_IDENTIFIERS - 1);
      expect(data.map((card) => String(card.id)).sort()).toEqual(
        found.slice(0, MAX_IDENTIFIERS - 1).sort(),
      );
      for (const card of data) {
        expect(card.object).toBe("card");
      }
      expect(arrayField(body, "not_found")).toEqual([
        { id: NOT_FOUND_SCRYFALL_ID },
      ]);

      // More than 75 identifiers: rejected.
      const tooMany = found.slice(0, MAX_IDENTIFIERS + 1).map((id) => ({ id }));
      expect(tooMany).toHaveLength(MAX_IDENTIFIERS + 1);
      const tooManyRes = await postCollection(tooMany);
      expect(tooManyRes.status).toBeGreaterThanOrEqual(400);
      expect(tooManyRes.status).toBeLessThan(500);

      // The design requires User-Agent and Accept on every request.
      const small = found.slice(0, 3).map((id) => ({ id }));
      const noUserAgent = await postCollection(
        small,
        withoutHeader("User-Agent"),
      );
      expect(noUserAgent.status).toBe(400);
      const noAccept = await postCollection(small, withoutHeader("Accept"));
      expect(noAccept.status).toBe(400);
      const withHeaders = await postCollection(small);
      expect(withHeaders.status).toBe(200);
    } finally {
      networkCalls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
    }

    expect(networkCalls).toBe(0);
    expect(takeBlockedRequests()).toEqual([]);
  });

  it("M0-T5-AC6: fake CubeCobra answers cubeJSON and 404 for a private id", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let networkCalls: number;
    try {
      const doFetch = createExternalFetch(env);

      // UUID and short id give the same cube.
      for (const id of [FIXTURE_CUBE_ID, FIXTURE_CUBE_SHORT_ID]) {
        const res = await doFetch(cubeJsonUrl(id));
        expect(res.status, id).toBe(200);
        expect(res.headers.get("content-type") ?? "", id).toMatch(
          /^application\/json/,
        );
        const cube = await jsonObject(res);
        expect(cube.id, id).toBe(FIXTURE_CUBE_ID);
        expect(mainboardOf(cube).length, id).toBeGreaterThanOrEqual(540);
      }

      for (const id of [PRIVATE_CUBE_ID, "no-such-cube"]) {
        const res = await doFetch(cubeJsonUrl(id));
        expect(res.status, id).toBe(404);
      }
    } finally {
      networkCalls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
    }
    expect(networkCalls).toBe(0);
    expect(takeBlockedRequests()).toEqual([]);

    // Same fake for the browser, on the Worker origin, with CORS like the
    // real CubeCobra.
    const local = "http://localhost/__fakes/cubecobra/cube/api/cubeJSON";
    const res = await exports.default.fetch(
      `${local}/${encodeURIComponent(FIXTURE_CUBE_ID)}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const cube = await jsonObject(res);
    expect(cube.id).toBe(FIXTURE_CUBE_ID);
    expect(mainboardOf(cube).length).toBeGreaterThanOrEqual(540);

    const privateRes = await exports.default.fetch(
      `${local}/${encodeURIComponent(PRIVATE_CUBE_ID)}`,
    );
    expect(privateRes.status).toBe(404);

    // Outside fake mode the browser route does not exist.
    const real = await fetchWorkerWithEnv(
      `${local}/${encodeURIComponent(FIXTURE_CUBE_ID)}`,
      envWith({ EXTERNALS: "real" }),
    );
    expect(real.status).toBe(404);
  });

  it("M0-T5-AC6: with EXTERNALS=real the Worker uses the network", async () => {
    const realFetch = createExternalFetch(envWith({ EXTERNALS: "real" }));

    const scryfallError = await rejection(
      realFetch(SCRYFALL_COLLECTION_URL, {
        method: "POST",
        headers: SCRYFALL_HEADERS,
        body: JSON.stringify({ identifiers: [] }),
      }),
    );
    // The test network guard blocks the real host: no fake answered.
    expect(scryfallError).toBeInstanceOf(BlockedNetworkError);
    expect(takeBlockedRequests()).toEqual([SCRYFALL_COLLECTION_URL]);

    const cubeUrl = cubeJsonUrl(FIXTURE_CUBE_ID);
    const cubeError = await rejection(realFetch(cubeUrl));
    expect(cubeError).toBeInstanceOf(BlockedNetworkError);
    expect(takeBlockedRequests()).toEqual([cubeUrl]);
  });
});
