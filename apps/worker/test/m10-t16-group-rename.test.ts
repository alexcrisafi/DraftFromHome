import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { loginAs, type TestUser } from "./helpers/auth";
import {
  discordRecorder,
  linkChannel,
  messagesFor,
} from "./helpers/discord-channel";
import { insertGroup } from "./helpers/draft-seed";
import {
  expectJsonError,
  groupRow,
  linkCall,
  type LinkCallOptions,
} from "./helpers/webhook-link";

// Acceptance tests for M10-T16, worker side: the owner renames the playgroup
// (D-068, A-065, DEV-018; design: API dell'app, Chi vede cosa; D-035).
//
// Contract:
// - PATCH /api/groups/:id with {name}: strict schema, the name is trimmed,
//   then 1–60 characters (D-035). 200 with the GroupView of GET
//   /api/groups/:id, with the new name.
// - Checks in this order: 401 without a session, 404 {error:"not_found"} for
//   a non-member or a missing group, 403 {error:"forbidden"} for a member who
//   is not the owner, then 400 {error:"invalid_request"} for the body.
// - On every error the group row does not change. No Discord call and no
//   message, also when the channel is linked.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// users and groups.

const MAX_NAME = 60;

type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: { userId: string }[];
  channel: {
    linked: boolean;
    status: string | null;
    guildId: string | null;
    channelId: string | null;
  };
  drafts: unknown[];
};

type GroupListItem = { id: string; name: string; ownerUserId: string };

type Playgroup = {
  owner: TestUser;
  member: TestUser;
  stranger: TestUser;
  groupId: string;
  name: string;
};

// A playgroup with an owner and one more member, plus a user outside it.
async function playgroup(tag: string): Promise<Playgroup> {
  const owner = await loginAs(`m10t16_${tag}_owner`);
  const member = await loginAs(`m10t16_${tag}_member`);
  const stranger = await loginAs(`m10t16_${tag}_stranger`);
  const name = `M10-T16 ${tag}`;
  const groupId = await insertGroup(env.DB, name, owner.userId, [
    member.userId,
  ]);
  return { owner, member, stranger, groupId, name };
}

function groupPath(groupId: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}`;
}

type Body = { json: unknown } | { rawBody: string };

function patchGroup(
  user: TestUser | undefined,
  groupId: string,
  body: Body,
  options: LinkCallOptions = {},
): Promise<Response> {
  return linkCall(
    groupPath(groupId),
    {
      method: "PATCH",
      ...(user === undefined ? {} : { cookie: user.cookie }),
      ...body,
    },
    options,
  );
}

function rename(
  user: TestUser | undefined,
  groupId: string,
  name: unknown,
  options: LinkCallOptions = {},
): Promise<Response> {
  return patchGroup(user, groupId, { json: { name } }, options);
}

async function getGroupView(
  user: TestUser,
  groupId: string,
): Promise<GroupView> {
  const res = await linkCall(groupPath(groupId), { cookie: user.cookie });
  const text = await res.text();
  expect(res.status, `GET group: ${text}`).toBe(200);
  return JSON.parse(text) as GroupView;
}

async function listedName(
  user: TestUser,
  groupId: string,
): Promise<string | undefined> {
  const res = await linkCall("/api/groups", { cookie: user.cookie });
  const text = await res.text();
  expect(res.status, `GET groups: ${text}`).toBe(200);
  const list = JSON.parse(text) as GroupListItem[];
  return list.find((item) => item.id === groupId)?.name;
}

async function okView(res: Response, what: string): Promise<GroupView> {
  const text = await res.text();
  expect(`${String(res.status)} ${text}`, what).toMatch(/^200 /);
  return JSON.parse(text) as GroupView;
}

// Invalid bodies: each gives 400 invalid_request for the owner.
const INVALID_BODIES: { label: string; body: Body }[] = [
  { label: "empty name", body: { json: { name: "" } } },
  { label: "blank name", body: { json: { name: "   " } } },
  {
    label: "61 characters",
    body: { json: { name: "a".repeat(MAX_NAME + 1) } },
  },
  {
    label: "61 characters after the trim",
    body: { json: { name: `  ${"b".repeat(MAX_NAME + 1)}  ` } },
  },
  { label: "extra field", body: { json: { name: "Nuovo", extra: true } } },
  { label: "number", body: { json: { name: 123 } } },
  { label: "null name", body: { json: { name: null } } },
  { label: "empty object", body: { json: {} } },
  { label: "array", body: { json: [] } },
  { label: "string", body: { json: "x" } },
  { label: "not JSON", body: { rawBody: "{name: nope" } },
];

// ---- AC1: the owner renames, strict schema ---------------------------------

describe("M10-T16 PATCH /api/groups/:id (owner)", () => {
  it("M10-T16-AC1: the owner renames the playgroup; the name is trimmed and the answer is the full group view", async () => {
    const fx = await playgroup("ac1_ok");
    const before = await getGroupView(fx.owner, fx.groupId);

    const view = await okView(
      await rename(fx.owner, fx.groupId, "  Nuovo nome  "),
      "PATCH",
    );

    expect(view).toEqual({ ...before, name: "Nuovo nome" });
    expect(Object.keys(view).sort()).toEqual(
      ["channel", "drafts", "id", "members", "name", "ownerUserId"].sort(),
    );
    expect(view.id).toBe(fx.groupId);
    expect(view.ownerUserId).toBe(fx.owner.userId);
    expect(view.members.map((m) => m.userId).sort()).toEqual(
      [fx.owner.userId, fx.member.userId].sort(),
    );

    // Stored: GET of the group and of the list, for the owner and a member.
    expect((await getGroupView(fx.owner, fx.groupId)).name).toBe("Nuovo nome");
    expect((await getGroupView(fx.member, fx.groupId)).name).toBe("Nuovo nome");
    expect(await listedName(fx.owner, fx.groupId)).toBe("Nuovo nome");
    expect(await listedName(fx.member, fx.groupId)).toBe("Nuovo nome");
    expect((await groupRow(fx.groupId)).name).toBe("Nuovo nome");
  });

  it("M10-T16-AC1: a 60-character name passes, also with spaces around it; 61 characters give 400", async () => {
    const fx = await playgroup("ac1_len");
    const sixty = "x".repeat(MAX_NAME);

    const exact = await okView(await rename(fx.owner, fx.groupId, sixty), "60");
    expect(exact.name).toBe(sixty);

    const padded = "y".repeat(MAX_NAME);
    const trimmed = await okView(
      await rename(fx.owner, fx.groupId, `   ${padded}   `),
      "60 with spaces",
    );
    expect(trimmed.name).toBe(padded);
    expect((await groupRow(fx.groupId)).name).toBe(padded);

    await expectJsonError(
      await rename(fx.owner, fx.groupId, "z".repeat(MAX_NAME + 1)),
      400,
      "invalid_request",
      "61",
    );
    expect((await groupRow(fx.groupId)).name).toBe(padded);
  });

  it("M10-T16-AC1: invalid bodies give 400 invalid_request and the playgroup does not change", async () => {
    const fx = await playgroup("ac1_bad");
    // The route exists for the owner: a valid rename first.
    await okView(await rename(fx.owner, fx.groupId, "Prima"), "valid rename");
    const before = await groupRow(fx.groupId);
    expect(before.name).toBe("Prima");

    for (const { label, body } of INVALID_BODIES) {
      await expectJsonError(
        await patchGroup(fx.owner, fx.groupId, body),
        400,
        "invalid_request",
        label,
      );
      expect(await groupRow(fx.groupId), label).toEqual(before);
    }
    expect((await getGroupView(fx.member, fx.groupId)).name).toBe("Prima");
  });
});

// ---- AC2: who may rename ----------------------------------------------------

describe("M10-T16 PATCH /api/groups/:id (permissions)", () => {
  it("M10-T16-AC2: without a session the answer is 401 and nothing changes", async () => {
    const fx = await playgroup("ac2_anon");
    const before = await groupRow(fx.groupId);

    await expectJsonError(
      await rename(undefined, fx.groupId, "Anonimo"),
      401,
      "unauthorized",
    );

    expect(await groupRow(fx.groupId)).toEqual(before);
  });

  it("M10-T16-AC2: a non-member and a missing playgroup get 404 not_found, before the body is checked", async () => {
    const fx = await playgroup("ac2_404");
    const before = await groupRow(fx.groupId);

    await expectJsonError(
      await rename(fx.stranger, fx.groupId, "Estraneo"),
      404,
      "not_found",
      "non-member",
    );
    await expectJsonError(
      await rename(fx.owner, crypto.randomUUID(), "Nessuno"),
      404,
      "not_found",
      "missing group, owner of another one",
    );
    await expectJsonError(
      await rename(fx.stranger, crypto.randomUUID(), "Nessuno"),
      404,
      "not_found",
      "missing group",
    );
    // 404 before 400.
    await expectJsonError(
      await patchGroup(fx.stranger, fx.groupId, {
        json: { name: "", extra: 1 },
      }),
      404,
      "not_found",
      "non-member with an invalid body",
    );
    await expectJsonError(
      await patchGroup(fx.stranger, fx.groupId, { rawBody: "not json" }),
      404,
      "not_found",
      "non-member with a body that is not JSON",
    );

    expect(await groupRow(fx.groupId)).toEqual(before);
    // The owner still renames: the 404 above is not a missing route.
    await okView(await rename(fx.owner, fx.groupId, "Ancora mio"), "owner");
  });

  it("M10-T16-AC2: a member who is not the owner gets 403 forbidden, also with an invalid body, and nothing changes", async () => {
    const fx = await playgroup("ac2_403");
    const before = await groupRow(fx.groupId);

    await expectJsonError(
      await rename(fx.member, fx.groupId, "Mio adesso"),
      403,
      "forbidden",
      "valid body",
    );
    // 403 before 400.
    for (const { label, body } of INVALID_BODIES) {
      await expectJsonError(
        await patchGroup(fx.member, fx.groupId, body),
        403,
        "forbidden",
        label,
      );
    }

    expect(await groupRow(fx.groupId)).toEqual(before);
    expect((await getGroupView(fx.owner, fx.groupId)).name).toBe(fx.name);
    expect(await listedName(fx.member, fx.groupId)).toBe(fx.name);
  });

  it("M10-T16-AC2: with a linked channel, renaming makes no Discord call and sends no message", async () => {
    const fx = await playgroup("ac2_discord");
    const webhookId = await linkChannel(fx.owner, fx.groupId);
    const linkedBefore = await groupRow(fx.groupId);
    const recorder = discordRecorder();

    const view = await okView(
      await rename(fx.owner, fx.groupId, "Con canale", {
        deps: recorder.deps,
      }),
      "owner rename",
    );
    expect(view.name).toBe("Con canale");
    expect(view.channel.linked).toBe(true);

    // The errors make no call either.
    await expectJsonError(
      await rename(fx.member, fx.groupId, "Membro", { deps: recorder.deps }),
      403,
      "forbidden",
    );
    await expectJsonError(
      await rename(fx.stranger, fx.groupId, "Estraneo", {
        deps: recorder.deps,
      }),
      404,
      "not_found",
    );

    expect(recorder.discordCalls()).toEqual([]);
    expect(recorder.requests).toEqual([]);
    // Only the test message of the link (M2-T4-AC3).
    expect(await messagesFor(webhookId)).toHaveLength(1);
    // The channel fields are untouched.
    expect(await groupRow(fx.groupId)).toEqual({
      ...linkedBefore,
      name: "Con canale",
    });
  });
});
