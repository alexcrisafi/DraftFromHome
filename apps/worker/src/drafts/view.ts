// What GET and PATCH /api/drafts/:id return (M3-T2, M10-T6, DEV-005,
// DEV-013).
import { cubeShortfall, type DraftConfig } from "@mtg-draft/engine";
import { PLAYER_LIMITS, maxPlayersForCube } from "@mtg-draft/shared";
import type { Draft } from "./store";

export type DraftView = {
  id: string;
  groupId: string;
  // The name of the group, for the back link (DEV-017).
  groupName: string;
  adminUserId: string;
  adminPlays: boolean;
  // M10-T14: the name given by the admin, null when none.
  name: string | null;
  status: Draft["status"];
  // D-050: players is null until the start, then drafts.players.
  config: Omit<DraftConfig, "players"> & { players: number | null };
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    // Found cards only (D-036).
    cardCount: number;
  };
  // D-050: for max(joined, 2) players before the start, drafts.players after.
  cubeCheck: {
    players: number;
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  // D-050: for how many players the found cards are enough, 0..8.
  maxPlayers: number;
  createdAt: number;
};

// The engine config of a started draft: drafts.players is the seat count.
// Before the start drafts.players is a placeholder (DEV-013): read it only
// through `configFor`.
export function draftConfig(draft: Draft): DraftConfig {
  return {
    players: draft.players,
    packsPerPlayer: draft.packsPerPlayer,
    packSize: draft.packSize,
    picksPerPass: draft.picksPerPass,
  };
}

// The engine config with `players` players (D-050: the joined members).
export function configFor(draft: Draft, players: number): DraftConfig {
  return { ...draftConfig(draft), players };
}

export function isStartedDraft(draft: Pick<Draft, "status">): boolean {
  return draft.status === "running" || draft.status === "done";
}

// `joined`: the rows of draft_players, read only before the start.
export function toDraftView(
  draft: Draft,
  foundCards: number,
  joined: number,
  groupName: string,
): DraftView {
  const started = isStartedDraft(draft);
  const players = started ? draft.players : Math.max(joined, PLAYER_LIMITS.min);
  const config = configFor(draft, players);
  const shortfall = cubeShortfall(config, foundCards);
  return {
    id: draft.id,
    groupId: draft.groupId,
    groupName,
    adminUserId: draft.adminUserId,
    adminPlays: draft.adminPlays === 1,
    name: draft.name,
    status: draft.status,
    config: { ...config, players: started ? draft.players : null },
    cube: {
      cubecobraId: draft.cubecobraId,
      name: draft.cubeName,
      syncedAt: draft.cubeSyncedAt,
      cardCount: foundCards,
    },
    cubeCheck: { players, ...shortfall, enough: shortfall.missing === 0 },
    maxPlayers: maxPlayersForCube(config, foundCards),
    createdAt: draft.createdAt,
  };
}
