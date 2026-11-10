// CubeCobra cube import, browser side (design: Import del cubo > CubeCobra;
// D-024, D-026, D-032). Pure functions: they never throw and never fetch.
import { z } from "zod";

export type CubeError =
  | { code: "INVALID_CUBE_LINK" }
  | { code: "INVALID_CUBE_JSON"; path: string; message: string };

export type CubeResult<T> =
  { ok: true; value: T } | { ok: false; error: CubeError };

// UUID, short id or custom slug. The id goes into a URL the browser calls, so
// only URL-safe characters.
export const CUBE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
// Cube pages whose link the admin may paste: `/cube/<section>/<id>`.
export const CUBE_LINK_SECTIONS: readonly string[] = ["list", "overview"];
const CUBE_HOSTS: readonly string[] = ["cubecobra.com", "www.cubecobra.com"];
const CUBE_PROTOCOLS: readonly string[] = ["https:", "http:"];
const CUBE_PATH = /^\/cube\/([^/]+)\/([^/]+)\/?$/;
const HAS_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export const CARD_COLORS = ["W", "U", "B", "R", "G"] as const;

// Limits of a compact card, shared by the parser and the Worker.
export const CARD_NAME_MAX = 200;
export const CARD_TYPE_MAX = 200;
export const CARD_LAYOUT_MAX = 50;
export const PARSED_COST_MAX_ITEMS = 40;
export const PARSED_COST_SYMBOL_MAX = 20;

const cardName = z.string().min(1).max(CARD_NAME_MAX);
const cardType = z.string().max(CARD_TYPE_MAX);
const cardCmc = z.number().nonnegative();
const cardColors = z.array(z.enum(CARD_COLORS)).max(CARD_COLORS.length);
const parsedCost = z
  .array(z.string().max(PARSED_COST_SYMBOL_MAX))
  .max(PARSED_COST_MAX_ITEMS);
const cardLayout = z.string().min(1).max(CARD_LAYOUT_MAX);

// CubeCobra elo (M10-T9, D-059, A-057): a finite number in [0, ELO_MAX].
export const ELO_MAX = 10000;
const cardElo = z.number().finite().min(0).max(ELO_MAX).nullable().optional();

// Anything that is not a finite number in range becomes null: the elo never
// makes a cube fail.
function normalizeElo(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= ELO_MAX
    ? value
    : null;
}

// The compact card that the browser sends to the Worker.
export const compactCardSchema = z.strictObject({
  scryfallId: z.guid(),
  name: cardName,
  type: cardType,
  cmc: cardCmc,
  colors: cardColors,
  parsedCost,
  layout: cardLayout,
  elo: cardElo,
});
export type CompactCard = z.infer<typeof compactCardSchema>;

export type ParsedCube = { name: string; cards: CompactCard[] };

// Strip mode: zod reads only the keys of the shape, so imgUrl, imgBackUrl,
// details.image_normal and the owner changes on the card are never read.
const cubeJsonSchema = z.object({
  name: z.string(),
  cards: z.object({
    mainboard: z.array(
      z.object({
        details: z.object({
          scryfall_id: z.guid(),
          name: cardName,
          type: cardType,
          cmc: cardCmc,
          colors: cardColors,
          parsed_cost: parsedCost,
          layout: cardLayout,
          elo: z.unknown().optional(),
        }),
      }),
    ),
  }),
});

const INVALID_LINK: CubeResult<never> = {
  ok: false,
  error: { code: "INVALID_CUBE_LINK" },
};

export function parseCubeLink(input: string): CubeResult<string> {
  const text = input.trim();
  if (CUBE_ID_PATTERN.test(text)) {
    return { ok: true, value: text };
  }
  let url: URL;
  try {
    url = new URL(HAS_SCHEME.test(text) ? text : `https://${text}`);
  } catch {
    return INVALID_LINK;
  }
  if (
    !CUBE_PROTOCOLS.includes(url.protocol) ||
    !CUBE_HOSTS.includes(url.hostname) ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return INVALID_LINK;
  }
  // The pathname stays percent-encoded, so an encoded id fails the pattern.
  const match = CUBE_PATH.exec(url.pathname);
  const section = match?.[1];
  const id = match?.[2];
  if (
    section === undefined ||
    id === undefined ||
    !CUBE_LINK_SECTIONS.includes(section) ||
    !CUBE_ID_PATTERN.test(id)
  ) {
    return INVALID_LINK;
  }
  return { ok: true, value: id };
}

function invalidJson(path: string, message: string): CubeResult<never> {
  return { ok: false, error: { code: "INVALID_CUBE_JSON", path, message } };
}

export function parseCubeJson(json: unknown): CubeResult<ParsedCube> {
  let parsed: ReturnType<typeof cubeJsonSchema.safeParse>;
  try {
    parsed = cubeJsonSchema.safeParse(json);
  } catch {
    // A hostile value (e.g. a throwing getter) must not crash the caller.
    return invalidJson("", "The cube JSON could not be read.");
  }
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue === undefined) {
      return invalidJson("", "The cube JSON is not valid.");
    }
    return invalidJson(z.core.toDotPath(issue.path), issue.message);
  }
  const { name, cards } = parsed.data;
  return {
    ok: true,
    value: {
      name,
      cards: cards.mainboard.map(({ details }) => ({
        scryfallId: details.scryfall_id,
        name: details.name,
        type: details.type,
        cmc: details.cmc,
        colors: details.colors,
        parsedCost: details.parsed_cost,
        layout: details.layout,
        elo: normalizeElo(details.elo),
      })),
    },
  };
}
