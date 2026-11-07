// HTTP answers for engine errors (D-033, D-040). Errors a client can cause
// carry the engine code; the others mean bad data on the server: 500.
import type { EngineError } from "@mtg-draft/engine";
import type { Context } from "hono";

export function engineErrorResponse(c: Context, error: EngineError): Response {
  switch (error.code) {
    case "CARD_NOT_IN_PACK":
    case "WRONG_PICK_COUNT":
      return c.json({ error: "invalid_request", code: error.code }, 400);
    case "STALE_PICK":
      return c.json({ error: "stale_pick", code: error.code }, 409);
    case "NO_PACK":
      return c.json({ error: "no_pack", code: error.code }, 409);
    case "DRAFT_DONE":
      return c.json({ error: "draft_done", code: error.code }, 409);
    case "INVALID_LOG":
    case "INVALID_CONFIG":
    case "PACK_SIZE_NOT_MULTIPLE":
    case "CUBE_TOO_SMALL":
    case "INVALID_INPUT":
      // Only the code: the details may carry card indices.
      console.error(`engine error ${error.code}`);
      return c.json({ error: "internal_error" }, 500);
    default: {
      const unhandled: never = error;
      return unhandled;
    }
  }
}
