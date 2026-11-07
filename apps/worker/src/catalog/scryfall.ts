// Scryfall implementation of CardCatalog (design: Import del cubo > Scryfall;
// D-025, D-037). Wired as the default catalog in createApp only.
import { SCRYFALL_API_BASE, SCRYFALL_USER_AGENT } from "../config";
import type { ExternalFetch } from "../externals";
import { CatalogError, type CardCatalog } from "./catalog";
import { parseScryfallCollection } from "./scryfall-collection";

const COLLECTION_URL = `${SCRYFALL_API_BASE}/cards/collection`;

export function createScryfallCatalog(fetch: ExternalFetch): CardCatalog {
  return {
    async lookup(ids) {
      if (ids.length === 0) {
        return { found: [], notFound: [] };
      }
      let res: Response;
      try {
        res = await fetch(COLLECTION_URL, {
          method: "POST",
          headers: {
            "User-Agent": SCRYFALL_USER_AGENT,
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ identifiers: ids.map((id) => ({ id })) }),
        });
      } catch (cause) {
        throw new CatalogError("Scryfall request failed", { cause });
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new CatalogError(`Scryfall answered ${String(res.status)}`);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch (cause) {
        throw new CatalogError("Scryfall answer is not JSON", { cause });
      }
      return parseScryfallCollection(body, ids);
    },
  };
}
