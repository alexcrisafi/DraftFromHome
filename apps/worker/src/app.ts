// The Worker's Hono app. Dependencies are injectable so the tests can observe
// the calls to external services (D-031).
import { cubeCobraFake, discordFake } from "@mtg-draft/fakes";
import { Hono } from "hono";
import { draftRoutes } from "./api/drafts";
import { groupRoutes } from "./api/groups";
import { getMe, putMe } from "./api/me";
import { devLogin } from "./auth/dev-login";
import { discordLoginRoutes } from "./auth/discord-login";
import { logout } from "./auth/logout";
import { requireUser, type UserEnv } from "./auth/require-user";
import { readRuntimeConfig } from "./config";
import { onError } from "./errors";
import { createExternalFetch, type ExternalFetch } from "./externals";

export type AppDeps = {
  // The fetch for external services; default createExternalFetch (D-020).
  externalFetch?: (env: Env) => ExternalFetch;
};

export function createApp(deps: AppDeps = {}) {
  const externalFetch = deps.externalFetch ?? createExternalFetch;
  const app = new Hono<{ Bindings: Env }>();
  app.onError(onError);

  // Public. Registered before the authenticated /api routes.
  app.get("/api/health", (c) => c.json({ ok: true }));

  app.route("/auth/discord", discordLoginRoutes(externalFetch));
  app.post("/auth/logout", logout);
  app.get("/auth/dev-login", devLogin);

  // User API: every route needs a session.
  const api = new Hono<UserEnv>();
  api.use(requireUser);
  api.get("/me", getMe);
  api.put("/me", putMe);
  api.route("/", groupRoutes());
  api.route("/", draftRoutes());
  app.route("/api", api);

  // Fakes for the browser (D-020): only with ENV=local and EXTERNALS=fake.
  app.use("/__fakes/*", async (c, next) => {
    if (!readRuntimeConfig(c.env).useFakes) {
      return c.notFound();
    }
    await next();
  });
  app.route("/__fakes/discord", discordFake);
  app.route("/__fakes/cubecobra", cubeCobraFake);

  return app;
}
