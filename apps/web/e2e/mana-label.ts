// Test-only mirror of the reading of a mana cost (M10-T17-AC1, AC2; D-071,
// A-067), so the e2e tests check the accessible name of a cost without
// importing the app code. Symbols joined by ", ", faces by " oppure "; an
// empty face is dropped; an unknown symbol is read without its braces and is
// shown as text (not as an SVG).

const COLOR_NAMES: Readonly<Record<string, string>> = {
  W: "bianco",
  U: "blu",
  B: "nero",
  R: "rosso",
  G: "verde",
};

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

export type ExpectedSymbol = { known: boolean; label: string; text: string };

function symbolOf(inner: string): ExpectedSymbol {
  const text = `{${inner}}`;
  const known = (label: string): ExpectedSymbol => ({
    known: true,
    label,
    text,
  });
  if (/^(\d|1\d|20)$/.test(inner)) {
    return known(String(Number(inner)));
  }
  const color = COLOR_NAMES[inner];
  if (color !== undefined) {
    return known(color);
  }
  if (inner === "C") {
    return known("incolore");
  }
  if (inner === "X") {
    return known("X");
  }
  if (inner === "S") {
    return known("neve");
  }
  if (HYBRID_PAIRS.has(inner)) {
    const [left = "", right = ""] = inner.split("/");
    return known(`${COLOR_NAMES[left]} o ${COLOR_NAMES[right]}`);
  }
  const twoHybrid = /^2\/([WUBRG])$/.exec(inner);
  if (twoHybrid !== null) {
    return known(`2 o ${COLOR_NAMES[twoHybrid[1] ?? ""]}`);
  }
  const phyrexian = /^([WUBRG])\/P$/.exec(inner);
  if (phyrexian !== null) {
    return known(`${COLOR_NAMES[phyrexian[1] ?? ""]} phyrexiano`);
  }
  const hybridPhyrexian = /^([WUBRG])\/([WUBRG])\/P$/.exec(inner);
  if (
    hybridPhyrexian !== null &&
    HYBRID_PAIRS.has(`${hybridPhyrexian[1]}/${hybridPhyrexian[2]}`)
  ) {
    const left = COLOR_NAMES[hybridPhyrexian[1] ?? ""];
    const right = COLOR_NAMES[hybridPhyrexian[2] ?? ""];
    return known(`${left} o ${right} phyrexiano`);
  }
  return { known: false, label: inner, text };
}

// The faces of a cost, each the list of its symbols.
export function expectedFaces(cost: string | null): ExpectedSymbol[][] {
  if (cost === null) {
    return [];
  }
  return cost
    .split("//")
    .map((face) => face.trim())
    .filter((face) => face !== "")
    .map((face) =>
      [...face.matchAll(/\{([^}]*)\}/g)].map((match) =>
        symbolOf(match[1] ?? ""),
      ),
    );
}

export function expectedManaCostLabel(cost: string | null): string {
  return expectedFaces(cost)
    .map((face) => face.map((symbol) => symbol.label).join(", "))
    .join(" oppure ");
}
