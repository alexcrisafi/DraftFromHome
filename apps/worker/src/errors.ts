// Last-resort error handler (D-031). The log line has only the method, the
// path and the error name: messages, query strings and headers may carry
// OAuth codes or tokens.
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export function onError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  const name = err instanceof Error ? err.name : "UnknownError";
  console.error(`${c.req.method} ${c.req.path} ${name}`);
  return c.json({ error: "internal_error" }, 500);
}
