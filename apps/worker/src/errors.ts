// Last-resort error handler (D-031). The log line has only the method, the
// route pattern and the error name: messages, query strings, headers and
// concrete paths may carry OAuth codes or tokens (invite tokens are path
// segments, for example /api/invites/:token/join).
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { DraftGoneError } from "./drafts/play";

const DRAFT_ROUTE = /^\/api\/drafts\/([^/]+)/;

// True when the request is on /api/drafts/:id... and that draft no longer
// exists: a delete in flight (M10-T20, D-077). A failing lookup is "no".
async function draftIsGone(c: Context): Promise<boolean> {
  const id = DRAFT_ROUTE.exec(new URL(c.req.url).pathname)?.[1];
  if (id === undefined) {
    return false;
  }
  try {
    const row = await (c.env as Env).DB.prepare(
      "SELECT 1 AS found FROM drafts WHERE id = ?",
    )
      .bind(id)
      .first();
    return row === null;
  } catch {
    return false;
  }
}

export async function onError(err: Error, c: Context): Promise<Response> {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  // The draft was deleted under the request: 404, nothing to log.
  if (err instanceof DraftGoneError || (await draftIsGone(c))) {
    return c.json({ error: "not_found" }, 404);
  }
  const name = err instanceof Error ? err.name : "UnknownError";
  // The pattern registered for the handler that threw, never the real path.
  const route = routePath(c) || "(no route)";
  console.error(`${c.req.method} ${route} ${name}`);
  return c.json({ error: "internal_error" }, 500);
}
