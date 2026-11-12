// The Worker's Hono app. Dependencies are injectable so the tests can observe
// the calls to external services (D-031).
import { cubeCobraFake, discordFake } from "@mtg-draft/fakes";
import { Hono } from "hono";
import { draftDeckRoutes } from "./api/draft-deck";
import { postDraftImport } from "./api/draft-import";
import { lobbyRoutes } from "./api/draft-lobby";
import { draftPlayRoutes } from "./api/draft-play";
import { draftPoolRoutes } from "./api/draft-pool";
import { draftReplayRoutes } from "./api/draft-replay";
import { draftRoutes } from "./api/drafts";
import { groupRoutes } from "./api/groups";
import { matchRoutes } from "./api/matches";
import { getMe, putMe } from "./api/me";
import { myDraftsRoutes } from "./api/my-drafts";
import { statsRoutes } from "./api/stats";
import { devLogin } from "./auth/dev-login";
import { discordLoginRoutes } from "./auth/discord-login";
import { logout } from "./auth/logout";
import { requireUser, type UserEnv } from "./auth/require-user";
import type { CardCatalog } from "./catalog/catalog";
import { createScryfallCatalog } from "./catalog/scryfall";
import { readRuntimeConfig } from "./config";
import type { Sleep } from "./discord/webhook-client";
import { onError } from "./errors";
import { createExternalFetch, type ExternalFetch } from "./externals";
import {
  discordDraftEvents,
  type DraftEventsFactory,
} from "./notify/draft-notifier";

export type AppDeps = {
  // The fetch for external services; default createExternalFetch (D-020).
  externalFetch?: (env: Env) => ExternalFetch;
  // The card catalog of the import, over the external fetch; default
  // Scryfall (D-025, D-037).
  catalog?: (env: Env, fetch: ExternalFetch) => CardCatalog;
  // Receives the notices of each start and committed pick, in the
  // background; default the group's Discord channel over the external
  // fetch (M4-T1-AC5, M5-T2, D-044).
  draftEvents?: DraftEventsFactory;
  // The wait before retrying a Discord 429 (M5-T4, D-045); default a real
  // setTimeout.
  sleep?: Sleep;
};

// The only place that knows the catalog is Scryfall (D-025).
const defaultCatalog = (_env: Env, fetch: ExternalFetch): CardCatalog =>
  createScryfallCatalog(fetch);

export function createApp(deps: AppDeps = {}) {
  const externalFetch = deps.externalFetch ?? createExternalFetch;
  const catalog = deps.catalog ?? defaultCatalog;
  const draftEvents =
    deps.draftEvents ?? discordDraftEvents(externalFetch, deps.sleep);
  const app = new Hono<{ Bindings: Env }>();
  app.onError(onError);

  // Public. Registered before the authenticated /api routes.
  app.get("/api/health", (c) => c.json({ ok: true }));

  app.route("/auth/discord", discordLoginRoutes(externalFetch, deps.sleep));
  app.post("/auth/logout", logout);
  app.get("/auth/dev-login", devLogin);

  // User API: every route needs a session.
  const api = new Hono<UserEnv>();
  api.use(requireUser);
  api.get("/me", getMe);
  api.put("/me", putMe);
  api.route("/", myDraftsRoutes());
  api.route("/", groupRoutes(externalFetch, deps.sleep));
  api.route("/", draftRoutes(externalFetch, deps.sleep));
  api.route("/", lobbyRoutes(draftEvents, externalFetch, deps.sleep));
  api.route("/", draftPlayRoutes(draftEvents));
  api.route("/", draftPoolRoutes());
  api.route("/", draftDeckRoutes());
  api.route("/", draftReplayRoutes());
  api.route("/", matchRoutes(externalFetch, deps.sleep));
  api.route("/", statsRoutes());
  api.post(
    "/drafts/:id/import",
    postDraftImport((env) => catalog(env, externalFetch(env))),
  );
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
