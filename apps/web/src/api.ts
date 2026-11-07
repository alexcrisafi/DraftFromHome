// Typed client of the Worker API (design: API dell'app; D-035, DEV-004,
// DEV-006). Every call is same-origin and sends the session cookie.

export type User = {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  timezone: string;
};

export type GroupListItem = { id: string; name: string; ownerUserId: string };

export type Member = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
};

export type DraftStatus = "setup" | "lobby" | "running" | "done";

export type DraftSummary = {
  id: string;
  status: DraftStatus;
  cubeName: string | null;
  adminUserId: string;
  createdAt: number;
};

export type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: Member[];
  channel: { linked: boolean; status: "ok" | "invalid" | null };
  drafts: DraftSummary[];
};

export type Invite = { token: string; url: string; expiresAt: number };

// Same limit as the Worker (D-035).
export const MAX_GROUP_NAME_LENGTH = 60;

// A non-2xx answer. `code` is the `error` field of the JSON body (D-035).
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`API error ${status}: ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function isApiError(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}

async function errorCode(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => undefined);
  if (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
  ) {
    return body.error;
  }
  return "unknown";
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin" };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    throw new ApiError(res.status, await errorCode(res));
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

function segment(value: string): string {
  return encodeURIComponent(value);
}

// The user of the session, or null without a valid session.
export async function getMe(): Promise<User | null> {
  try {
    return await request<User>("GET", "/api/me");
  } catch (error) {
    if (isApiError(error, 401)) {
      return null;
    }
    throw error;
  }
}

export function putTimeZone(timezone: string): Promise<User> {
  return request<User>("PUT", "/api/me", { timezone });
}

export function listGroups(): Promise<GroupListItem[]> {
  return request<GroupListItem[]>("GET", "/api/groups");
}

export function createGroup(name: string): Promise<GroupView> {
  return request<GroupView>("POST", "/api/groups", { name });
}

export function getGroup(groupId: string): Promise<GroupView> {
  return request<GroupView>("GET", `/api/groups/${segment(groupId)}`);
}

export function createInvite(groupId: string): Promise<Invite> {
  return request<Invite>("POST", `/api/groups/${segment(groupId)}/invites`);
}

export function joinInvite(token: string): Promise<{ groupId: string }> {
  return request<{ groupId: string }>(
    "POST",
    `/api/invites/${segment(token)}/join`,
  );
}

export function logout(): Promise<void> {
  return request<void>("POST", "/auth/logout");
}
