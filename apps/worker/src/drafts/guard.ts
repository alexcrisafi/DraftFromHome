// The checks of the started-draft endpoints (M4-T2, M6; design: Permessi e
// sicurezza; D-033, D-040, D-042), in order: membership (404, same answer for
// a missing draft), started (409), seat (403, when `needSeat`).
import type { Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import {
  findDraftForMember,
  listDraftPlayers,
  type Draft,
  type DraftPlayer,
} from "./store";

export type Guarded =
  | {
      ok: true;
      draft: Draft;
      players: DraftPlayer[];
      seatNo: number | null;
    }
  | { ok: false; response: Response };

export async function guardStartedDraft(
  c: Context<UserEnv>,
  needSeat: boolean,
): Promise<Guarded> {
  const userId = c.var.user.id;
  const draft = await findDraftForMember(
    c.env.DB,
    c.req.param("id") ?? "",
    userId,
  );
  if (draft === undefined) {
    return { ok: false, response: c.json({ error: "not_found" }, 404) };
  }
  if (draft.status !== "running" && draft.status !== "done") {
    return {
      ok: false,
      response: c.json({ error: "draft_not_started" }, 409),
    };
  }
  const players = await listDraftPlayers(c.env.DB, draft.id);
  const seatNo =
    players.find((player) => player.userId === userId)?.seatNo ?? null;
  if (needSeat && seatNo === null) {
    return { ok: false, response: c.json({ error: "not_a_player" }, 403) };
  }
  return { ok: true, draft, players, seatNo };
}

// The seat of a guard that needed one.
export function requireSeat(seatNo: number | null): number {
  if (seatNo === null) {
    throw new Error("guard let a seatless caller through");
  }
  return seatNo;
}
