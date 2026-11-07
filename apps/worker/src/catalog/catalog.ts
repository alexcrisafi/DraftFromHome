// The card catalog behind the cube import (design: Import del cubo >
// Scryfall; D-025). Scryfall is one implementation; the import, the engine
// and the web app only know this interface.

// Card data and image URLs, by card id.
export type CatalogCard = {
  id: string;
  oracleId: string | null;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: readonly string[];
  // Front image (or the only image).
  imageUrl: string;
  // Back face image of a double-faced card.
  backImageUrl: string | null;
};

export type CatalogLookup = {
  found: CatalogCard[];
  // Requested ids the catalog does not know.
  notFound: string[];
};

export interface CardCatalog {
  // One request to the provider for every id (at most IMPORT_BATCH_SIZE).
  // Throws CatalogError when the provider fails or answers something
  // unreadable.
  lookup(ids: readonly string[]): Promise<CatalogLookup>;
}

export class CatalogError extends Error {
  override readonly name = "CatalogError";
}
