// Drafts in D1 (M3-T2; design: Modello dati; D-036).
import { and, count, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cubeCards, drafts, groupMembers } from "../db/schema";

export type Draft = typeof drafts.$inferSelect;

// Statuses in which the configuration can still change (D-036).
export const EDITABLE_STATUSES = ["setup", "lobby"] as const;

export async function insertDraft(db: D1Database, draft: Draft): Promise<void> {
  await drizzle(db).insert(drafts).values(draft);
}

// The draft when `userId` is a member of its group; undefined when the draft
// does not exist or the user is not a member, so callers answer the same 404.
export async function findDraftForMember(
  db: D1Database,
  draftId: string,
  userId: string,
): Promise<Draft | undefined> {
  const [row] = await drizzle(db)
    .select({ draft: drafts })
    .from(drafts)
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, drafts.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .where(eq(drafts.id, draftId))
    .limit(1);
  return row?.draft;
}

export type DraftPatch = Partial<
  Pick<
    Draft,
    | "adminPlays"
    | "status"
    | "players"
    | "packsPerPlayer"
    | "packSize"
    | "picksPerPass"
  >
>;

// Applies `patch` only while the draft is not started. Returns the updated
// draft, or undefined when the draft started in the meantime.
export async function updateDraftBeforeStart(
  db: D1Database,
  draftId: string,
  patch: DraftPatch,
): Promise<Draft | undefined> {
  const [row] = await drizzle(db)
    .update(drafts)
    .set(patch)
    .where(
      and(eq(drafts.id, draftId), inArray(drafts.status, EDITABLE_STATUSES)),
    )
    .returning();
  return row;
}

// Found cards of the cube: rows with an image (D-036).
export async function countFoundCards(
  db: D1Database,
  draftId: string,
): Promise<number> {
  const [row] = await drizzle(db)
    .select({ found: count() })
    .from(cubeCards)
    .where(and(eq(cubeCards.draftId, draftId), isNotNull(cubeCards.imageUrl)));
  return row?.found ?? 0;
}

export type DraftSummary = {
  id: string;
  status: Draft["status"];
  cubeName: string | null;
  adminUserId: string;
  createdAt: number;
};

// Every draft of the group, newest first.
export async function listGroupDrafts(
  db: D1Database,
  groupId: string,
): Promise<DraftSummary[]> {
  return drizzle(db)
    .select({
      id: drafts.id,
      status: drafts.status,
      cubeName: drafts.cubeName,
      adminUserId: drafts.adminUserId,
      createdAt: drafts.createdAt,
    })
    .from(drafts)
    .where(eq(drafts.groupId, groupId))
    .orderBy(desc(drafts.createdAt), desc(drafts.id));
}
