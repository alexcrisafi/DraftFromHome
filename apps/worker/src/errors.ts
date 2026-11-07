// Last-resort error handler (D-031). The log line has only the method, the
// route pattern and the error name: messages, query strings, headers and
// concrete paths may carry OAuth codes or tokens (invite tokens are path
// segments, for example /api/invites/:token/join).
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";

export function onError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  const name = err instanceof Error ? err.name : "UnknownError";
  // The pattern registered for the handler that threw, never the real path.
  const route = routePath(c) || "(no route)";
  console.error(`${c.req.method} ${route} ${name}`);
  return c.json({ error: "internal_error" }, 500);
}
