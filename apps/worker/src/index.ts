import { cubeCobraFake, discordFake } from "@mtg-draft/fakes";
import { Hono } from "hono";
import { devLogin } from "./auth/dev-login";
import { readRuntimeConfig } from "./config";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/auth/dev-login", devLogin);

// Fakes for the browser (D-020): only with ENV=local and EXTERNALS=fake.
app.use("/__fakes/*", async (c, next) => {
  if (!readRuntimeConfig(c.env).useFakes) {
    return c.notFound();
  }
  await next();
});
app.route("/__fakes/discord", discordFake);
app.route("/__fakes/cubecobra", cubeCobraFake);

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
