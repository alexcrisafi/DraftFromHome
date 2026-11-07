// Fake of Scryfall `POST /cards/collection` (design: Import del cubo >
// Scryfall; D-020), answered from the fixture.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { collectionResponse } from "./fixtures/scryfall.ts";

export const MAX_COLLECTION_IDENTIFIERS = 75;

const collectionBodySchema = z.object({
  identifiers: z.array(z.record(z.string(), z.unknown())).min(1),
});

function scryfallError(c: Context, details: string) {
  return c.json(
    { object: "error", code: "bad_request", status: 400, details },
    400,
  );
}

export const scryfallFake = new Hono();

scryfallFake.post("/cards/collection", async (c) => {
  // The design requires both headers on every request.
  if (!c.req.header("user-agent") || !c.req.header("accept")) {
    return scryfallError(c, "User-Agent and Accept headers are required.");
  }
  const raw: unknown = await c.req.json().catch(() => null);
  const parsed = collectionBodySchema.safeParse(raw);
  if (!parsed.success) {
    return scryfallError(c, "The request body is not a valid collection.");
  }
  const { identifiers } = parsed.data;
  if (identifiers.length > MAX_COLLECTION_IDENTIFIERS) {
    return scryfallError(
      c,
      `At most ${MAX_COLLECTION_IDENTIFIERS} identifiers are allowed.`,
    );
  }
  return c.json(collectionResponse(identifiers));
});
