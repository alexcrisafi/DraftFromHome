// Mana costs as data (M10-T17, D-071, A-067). Pure: no React.
// A Scryfall cost looks like `{2}{W}{U}`; a two-face card joins the costs of
// its faces with " // ".

export type ManaColor = "W" | "U" | "B" | "R" | "G";

export type ManaSymbol =
  | { kind: "generic"; value: number }
  | { kind: "color"; color: ManaColor }
  | { kind: "colorless" }
  | { kind: "x" }
  | { kind: "snow" }
  | { kind: "hybrid"; left: ManaColor | 2; right: ManaColor }
  | { kind: "phyrexian"; colors: ManaColor[] }
  | { kind: "text"; text: string };

// The symbols of one face.
export type ManaCost = ManaSymbol[];

const COLOR_NAMES: Readonly<Record<ManaColor, string>> = {
  W: "bianco",
  U: "blu",
  B: "nero",
  R: "rosso",
  G: "verde",
};

// The two-colour pairs printed on cards.
const HYBRID_PAIRS: ReadonlySet<string> = new Set([
  "W/U",
  "W/B",
  "U/B",
  "U/R",
  "B/R",
  "B/G",
  "R/G",
  "R/W",
  "G/W",
  "G/U",
]);

function isColor(value: string | undefined): value is ManaColor {
  return value !== undefined && value in COLOR_NAMES;
}

function parseSymbol(inner: string): ManaSymbol {
  if (/^(\d|1\d|20)$/.test(inner)) {
    return { kind: "generic", value: Number(inner) };
  }
  if (isColor(inner)) {
    return { kind: "color", color: inner };
  }
  if (inner === "C") {
    return { kind: "colorless" };
  }
  if (inner === "X") {
    return { kind: "x" };
  }
  if (inner === "S") {
    return { kind: "snow" };
  }
  const parts = inner.split("/");
  const [first, second, third] = parts;
  const count = parts.length;
  if (count === 2 && isColor(second)) {
    if (first === "2") {
      return { kind: "hybrid", left: 2, right: second };
    }
    if (isColor(first) && HYBRID_PAIRS.has(inner)) {
      return { kind: "hybrid", left: first, right: second };
    }
  }
  if (count === 2 && isColor(first) && second === "P") {
    return { kind: "phyrexian", colors: [first] };
  }
  if (
    count === 3 &&
    isColor(first) &&
    isColor(second) &&
    third === "P" &&
    HYBRID_PAIRS.has(`${first}/${second}`)
  ) {
    return { kind: "phyrexian", colors: [first, second] };
  }
  return { kind: "text", text: `{${inner}}` };
}

export function parseManaCost(cost: string | null): ManaCost[] {
  if (cost === null) {
    return [];
  }
  return (
    cost
      .split("//")
      .map((face) => face.trim())
      .filter((face) => face !== "")
      .map((face) =>
        [...face.matchAll(/\{([^}]*)\}/g)].map((match) =>
          parseSymbol(match[1] ?? ""),
        ),
      )
      // A face without any braced symbol has nothing to show.
      .filter((symbols) => symbols.length > 0)
  );
}

function colorName(color: ManaColor | 2): string {
  return color === 2 ? "2" : COLOR_NAMES[color];
}

function symbolLabel(symbol: ManaSymbol): string {
  switch (symbol.kind) {
    case "generic":
      return String(symbol.value);
    case "color":
      return COLOR_NAMES[symbol.color];
    case "colorless":
      return "incolore";
    case "x":
      return "X";
    case "snow":
      return "neve";
    case "hybrid":
      return `${colorName(symbol.left)} o ${colorName(symbol.right)}`;
    case "phyrexian":
      return `${symbol.colors.map(colorName).join(" o ")} phyrexiano`;
    case "text":
      return symbol.text.replace(/^\{|\}$/g, "");
  }
}

// The Italian reading of a cost, for screen readers.
export function manaCostLabel(cost: string | null): string {
  return parseManaCost(cost)
    .map((face) => face.map(symbolLabel).join(", "))
    .join(" oppure ");
}
