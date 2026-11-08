// Fakes of the external services (D-020). Hono apps that use only Web APIs,
// so they run in the Worker (in process) and in Node (tests, local servers).
import { cubeCobraFake } from "./cubecobra.ts";
import { discordFake } from "./discord.ts";
import { scryfallFake } from "./scryfall.ts";

export {
  DISCORD_ISSUER,
  FAKE_CHANNEL_ID,
  FAKE_GUILD_ID,
  discordFake,
  type StoredWebhookMessage,
} from "./discord.ts";
export { cubeCobraFake } from "./cubecobra.ts";
export { MAX_COLLECTION_IDENTIFIERS, scryfallFake } from "./scryfall.ts";
export {
  ADVENTURE_SCRYFALL_ID,
  CUSTOM_IMAGE_SCRYFALL_ID,
  DFC_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  FIXTURE_CARD_COUNT,
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
  HYBRID_SCRYFALL_ID,
  NOT_FOUND_SCRYFALL_ID,
  OVERRIDE_COLORS_SCRYFALL_ID,
  PHYREXIAN_SCRYFALL_ID,
  PRIVATE_CUBE_ID,
  SPLIT_SCRYFALL_ID,
  X_COST_SCRYFALL_ID,
} from "./fixtures/cards.ts";
export { buildCubeJson, type CubeJson } from "./fixtures/cubecobra.ts";
export {
  collectionResponse,
  scryfallCardById,
  type ScryfallCard,
} from "./fixtures/scryfall.ts";
export {
  DEFAULT_FAKE_USER,
  fakeDiscordProfile,
  type DiscordProfile,
} from "./users.ts";

type FakeApp = { fetch: (request: Request) => Response | Promise<Response> };

// Real hostname -> fake.
const FAKES_BY_HOST: ReadonlyMap<string, FakeApp> = new Map([
  ["discord.com", discordFake],
  ["discordapp.com", discordFake],
  ["ptb.discord.com", discordFake],
  ["canary.discord.com", discordFake],
  ["api.scryfall.com", scryfallFake],
  ["cubecobra.com", cubeCobraFake],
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
