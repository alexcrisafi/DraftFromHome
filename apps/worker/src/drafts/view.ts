// What GET and PATCH /api/drafts/:id return (M3-T2, DEV-005).
import { cubeShortfall, type DraftConfig } from "@mtg-draft/engine";
import type { Draft } from "./store";

export type DraftView = {
  id: string;
  groupId: string;
  adminUserId: string;
  adminPlays: boolean;
  status: Draft["status"];
  config: DraftConfig;
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    // Found cards only (D-036).
    cardCount: number;
  };
  cubeCheck: {
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  createdAt: number;
};

export function draftConfig(draft: Draft): DraftConfig {
  return {
    players: draft.players,
    packsPerPlayer: draft.packsPerPlayer,
    packSize: draft.packSize,
    picksPerPass: draft.picksPerPass,
  };
}

export function toDraftView(draft: Draft, foundCards: number): DraftView {
  const config = draftConfig(draft);
  const shortfall = cubeShortfall(config, foundCards);
  return {
    id: draft.id,
    groupId: draft.groupId,
    adminUserId: draft.adminUserId,
    adminPlays: draft.adminPlays === 1,
    status: draft.status,
    config,
    cube: {
      cubecobraId: draft.cubecobraId,
      name: draft.cubeName,
      syncedAt: draft.cubeSyncedAt,
      cardCount: foundCards,
    },
    cubeCheck: { ...shortfall, enough: shortfall.missing === 0 },
    createdAt: draft.createdAt,
  };
}
