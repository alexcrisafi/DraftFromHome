// Fakes of the external services (D-020). Hono apps that use only Web APIs,
// so they run in the Worker (in process) and in Node (tests, local servers).
import { discordFake } from "./discord.ts";

export {
  DISCORD_ISSUER,
  FAKE_CHANNEL_ID,
  FAKE_GUILD_ID,
  discordFake,
  type StoredWebhookMessage,
} from "./discord.ts";
export {
  DEFAULT_FAKE_USER,
  fakeDiscordProfile,
  type DiscordProfile,
} from "./users.ts";

type FakeApp = { fetch: (request: Request) => Response | Promise<Response> };

// Real hostname -> fake. M0-T5b adds api.scryfall.com and cubecobra.com.
const FAKES_BY_HOST: ReadonlyMap<string, FakeApp> = new Map([
  ["discord.com", discordFake],
  ["discordapp.com", discordFake],
]);

export class UnknownFakeHostError extends Error {
  override readonly name = "UnknownFakeHostError";

  // Only the hostname: a full URL may carry a secret (webhook token).
  constructor(hostname: string) {
    super(`No fake for host ${hostname}: add one to fakes/src/index.ts`);
  }
}

// Serves a request to a real external URL with the matching fake, without
// network. An unknown host fails loudly instead of reaching the network.
export async function fakeExternalFetch(request: Request): Promise<Response> {
  const { hostname } = new URL(request.url);
  const fake = FAKES_BY_HOST.get(hostname);
  if (fake === undefined) {
    throw new UnknownFakeHostError(hostname);
  }
  return fake.fetch(request);
}
