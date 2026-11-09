import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callApi, loginAs, type TestUser } from "./helpers/auth";
import { insertGroup } from "./helpers/draft-seed";

// Acceptance tests for M10-T15 part c, worker side (DEV-017): the playgroup
// name for the back link «← <playgroup name>» (D-073, A-069, M10-T15-AC14).
//
// Contract:
// - GET /api/drafts/:id (member) and PATCH /api/drafts/:id (admin) answer the
//   DraftView with one more field, `groupName`: the name of the draft's
//   group, as stored.
// - GET /api/groups/:id/stats (member) answers the stats with one more field,
//   `groupName`.
// - Nothing else changes: a non-member still gets 404 {error: "not_found"}
//   on all three, with no `groupName` in the body.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names and its own group.

type WithGroupName = { groupName?: unknown };

function draftPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

function statsPath(groupId: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}/stats`;
}

async function jsonOf(res: Response, status: number, what: string) {
  const text = await res.text();
  expect(res.status, `${what}: ${text}`).toBe(status);
  return JSON.parse(text) as WithGroupName & Record<string, unknown>;
}

type Seeded = {
  admin: TestUser;
  member: TestUser;
  outsider: TestUser;
  groupId: string;
  groupName: string;
  draftId: string;
};

// A group with an admin and a member, a draft in setup created through the
// API by the admin, and a user outside the group.
async function seed(tag: string): Promise<Seeded> {
  const admin = await loginAs(`m10t15c_${tag}_admin`);
  const member = await loginAs(`m10t15c_${tag}_member`);
  const outsider = await loginAs(`m10t15c_${tag}_out`);
  // A name with spaces, accents and markdown-like characters: it comes back
  // as stored.
  const groupName = `Draffettari è *${tag}*`;
  const groupId = await insertGroup(env.DB, groupName, admin.userId, [
    member.userId,
  ]);
  const created = await jsonOf(
    await callApi(`/api/groups/${encodeURIComponent(groupId)}/drafts`, {
      method: "POST",
      cookie: admin.cookie,
    }),
    201,
    "POST draft",
  );
  const draftId = created.id;
  if (typeof draftId !== "string") {
    throw new Error("POST draft: no id");
  }
  return { admin, member, outsider, groupId, groupName, draftId };
}

describe("M10-T15 part c: groupName for the back link (DEV-017)", () => {
  it("M10-T15-AC14: GET /api/drafts/:id answers groupName for the admin and for a member", async () => {
    const fx = await seed("get");
    for (const user of [fx.admin, fx.member]) {
      const body = await jsonOf(
        await callApi(draftPath(fx.draftId), { cookie: user.cookie }),
        200,
        `GET draft as ${user.username}`,
      );
      expect(body.groupName, user.username).toBe(fx.groupName);
      // The rest of the view is still there.
      expect(body.id).toBe(fx.draftId);
      expect(body.groupId).toBe(fx.groupId);
    }
  });

  it("M10-T15-AC14: PATCH /api/drafts/:id answers groupName", async () => {
    const fx = await seed("patch");
    const body = await jsonOf(
      await callApi(draftPath(fx.draftId), {
        method: "PATCH",
        cookie: fx.admin.cookie,
        json: { packSize: 14 },
      }),
      200,
      "PATCH draft",
    );
    expect(body.groupName).toBe(fx.groupName);
    expect(body.id).toBe(fx.draftId);
  });

  it("M10-T15-AC14: GET /api/groups/:id/stats answers groupName", async () => {
    const fx = await seed("stats");
    const body = await jsonOf(
      await callApi(statsPath(fx.groupId), { cookie: fx.member.cookie }),
      200,
      "GET stats",
    );
    expect(body.groupName).toBe(fx.groupName);
  });

  it("M10-T15-AC14: a non-member still gets 404 not_found, without groupName", async () => {
    const fx = await seed("outsider");
    const answers: [string, Response][] = [
      [
        "GET draft",
        await callApi(draftPath(fx.draftId), { cookie: fx.outsider.cookie }),
      ],
      [
        "PATCH draft",
        await callApi(draftPath(fx.draftId), {
          method: "PATCH",
          cookie: fx.outsider.cookie,
          json: { packSize: 14 },
        }),
      ],
      [
        "GET stats",
        await callApi(statsPath(fx.groupId), { cookie: fx.outsider.cookie }),
      ],
    ];
    for (const [what, res] of answers) {
      const body = await jsonOf(res, 404, what);
      expect(body, what).toEqual({ error: "not_found" });
    }
  });
});
