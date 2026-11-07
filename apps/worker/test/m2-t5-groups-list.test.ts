import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  callApi,
  expiredSessionCookie,
  loginAs,
  type TestUser,
} from "./helpers/auth";

// Acceptance tests for M2-T5 (worker side): GET /api/groups lists the groups
// of which the caller is a member, for the home of the web app (DEV-006).
//
// - 200 with a JSON array of {id, name, ownerUserId}: no members, no channel
//   and never the webhook fields (design: Permessi e sicurezza).
// - Order: when the caller joined the group (group_members.joined_at), then
//   group id.
// - Without a valid session: 401 {error:"unauthorized"} (D-035).
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names.

type GroupListItem = { id: string; name: string; ownerUserId: string };

type GroupView = { id: string; name: string; ownerUserId: string };

type InviteView = { token: string };

// ---- API ------------------------------------------------------------------

function listGroups(cookie?: string): Promise<Response> {
  return callApi("/api/groups", cookie === undefined ? {} : { cookie });
}

async function createGroup(owner: TestUser, name: string): Promise<GroupView> {
  const res = await callApi("/api/groups", {
    method: "POST",
    cookie: owner.cookie,
    json: { name },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as GroupView;
}

async function joinGroupOf(
  owner: TestUser,
  groupId: string,
  user: TestUser,
): Promise<void> {
  const inviteRes = await callApi(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
    { method: "POST", cookie: owner.cookie },
  );
  expect(inviteRes.status).toBe(201);
  const invite = (await inviteRes.json()) as InviteView;
  const joinRes = await callApi(
    `/api/invites/${encodeURIComponent(invite.token)}/join`,
    { method: "POST", cookie: user.cookie },
  );
  expect(joinRes.status).toBe(200);
}

// The list in the response body. DEV-006: a plain JSON array.
async function listOf(res: Response): Promise<{
  text: string;
  items: unknown;
}> {
  const text = await res.text();
  return { text, items: JSON.parse(text) as unknown };
}

// ---- D1 -------------------------------------------------------------------

async function setJoinedAt(
  groupId: string,
  userId: string,
  joinedAt: number,
): Promise<void> {
  const result = await env.DB.prepare(
    "UPDATE group_members SET joined_at = ? WHERE group_id = ? AND user_id = ?",
  )
    .bind(joinedAt, groupId, userId)
    .run();
  expect(result.meta.changes).toBe(1);
}

async function setWebhook(
  groupId: string,
  webhookId: string,
  webhookToken: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE groups
        SET discord_guild_id = ?, discord_channel_id = ?,
            webhook_id = ?, webhook_token = ?, webhook_status = 'ok'
      WHERE id = ?`,
  )
    .bind(
      "111111111111111111",
      "222222222222222222",
      webhookId,
      webhookToken,
      groupId,
    )
    .run();
}

function item(group: GroupView): GroupListItem {
  return { id: group.id, name: group.name, ownerUserId: group.ownerUserId };
}

function byId(a: GroupView, b: GroupView): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---- Tests ----------------------------------------------------------------

describe("M2-T5 GET /api/groups", () => {
  it("M2-T5-AC1: GET /api/groups lists only the caller's groups", async () => {
    const alice = await loginAs("m2t5_list_alice");
    const bob = await loginAs("m2t5_list_bob");
    const carol = await loginAs("m2t5_list_carol");
    const dave = await loginAs("m2t5_list_dave");

    // Alice owns G1 and G4, joins G2 (owned by Carol). G3 is Bob's only.
    const g1 = await createGroup(alice, "Alice uno");
    const g2 = await createGroup(carol, "Carol due");
    await joinGroupOf(carol, g2.id, alice);
    const g3 = await createGroup(bob, "Bob tre");
    const g4 = await createGroup(alice, "Alice quattro");

    // Joined first: G2. Then G1 and G4 at the same time, so by id.
    await setJoinedAt(g2.id, alice.userId, 1_000);
    await setJoinedAt(g1.id, alice.userId, 2_000);
    await setJoinedAt(g4.id, alice.userId, 2_000);

    // A linked channel must not leak its webhook.
    const webhookId = "333333333333333333";
    const webhookToken = "m2t5-secret-webhook-token";
    await setWebhook(g1.id, webhookId, webhookToken);

    const aliceRes = await listGroups(alice.cookie);
    expect(aliceRes.status).toBe(200);
    expect(aliceRes.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    const aliceList = await listOf(aliceRes);
    expect(aliceList.items).toEqual([
      item(g2),
      ...[g1, g4].sort(byId).map(item),
    ]);
    expect(aliceList.text).not.toContain(webhookToken);
    expect(aliceList.text).not.toContain(webhookId);
    expect(aliceList.text).not.toContain("webhook");

    const bobRes = await listGroups(bob.cookie);
    expect(bobRes.status).toBe(200);
    expect((await listOf(bobRes)).items).toEqual([item(g3)]);

    const carolRes = await listGroups(carol.cookie);
    expect(carolRes.status).toBe(200);
    expect((await listOf(carolRes)).items).toEqual([item(g2)]);

    // A user without groups gets an empty list.
    const daveRes = await listGroups(dave.cookie);
    expect(daveRes.status).toBe(200);
    expect((await listOf(daveRes)).items).toEqual([]);
  });

  it("M2-T5-AC1: GET /api/groups without session is 401", async () => {
    const erin = await loginAs("m2t5_list_erin");
    await createGroup(erin, "Erin cinque");

    const cases: [string, string | undefined][] = [
      ["no cookie", undefined],
      ["unknown session", "__Host-session=not-a-session"],
      ["expired session", await expiredSessionCookie(erin.userId)],
    ];
    for (const [label, cookie] of cases) {
      const res = await listGroups(cookie);
      expect(res.status, label).toBe(401);
      expect(await res.json(), label).toEqual({ error: "unauthorized" });
    }
  });
});
