// Request body validation (design: Permessi e sicurezza > Regole; D-035).
// A malformed or invalid JSON body gets 400 {error: "invalid_request"}.
import type { Context } from "hono";
import type { z } from "zod";

export type ParsedBody<T> =
  { ok: true; data: T } | { ok: false; response: Response };

export async function parseJsonBody<Schema extends z.ZodType>(
  c: Context,
  schema: Schema,
): Promise<ParsedBody<z.output<Schema>>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return { ok: false, response: invalidRequest(c) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, response: invalidRequest(c) };
  }
  return { ok: true, data: parsed.data };
}

export function invalidRequest(c: Context): Response {
  return c.json({ error: "invalid_request" }, 400);
}
