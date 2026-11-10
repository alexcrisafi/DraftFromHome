// A mana cost as a row of in-app SVG symbols (M10-T17, D-071). The whole cost
// is one image for screen readers, named with manaCostLabel; the single
// symbols are hidden. Glyph outlines and their provenance: mana-glyphs.ts.
import { MANA_GLYPHS } from "../mana-glyphs";
import {
  manaCostLabel,
  parseManaCost,
  type ManaColor,
  type ManaSymbol,
} from "../mana-cost";

// Card colours from the MIT Mana CSS.
const FILL: Readonly<Record<ManaColor, string>> = {
  W: "#f0f2c0",
  U: "#b5cde3",
  B: "#aca29a",
  R: "#db8664",
  G: "#93b483",
};
const NEUTRAL = "#beb9b2";
const INK = "#111";
// A Phyrexian black disc is darker than plain black, with a light Φ.
const PHYREXIAN_BLACK = "#6b625b";
const LIGHT_INK = "#f4f1ec";

// Corners of the diagonal that splits a hybrid (45° on a circle of radius 15).
const DIAGONAL = { near: 5.393, far: 26.607 };
const UPPER_LEFT = `M${DIAGONAL.far} ${DIAGONAL.near}A15 15 0 0 0 ${DIAGONAL.near} ${DIAGONAL.far}Z`;
const LOWER_RIGHT = `M${DIAGONAL.near} ${DIAGONAL.far}A15 15 0 0 0 ${DIAGONAL.far} ${DIAGONAL.near}Z`;

function Glyph({
  name,
  scale = 0.7,
  x = 16,
  y = 16,
  fill = INK,
}: {
  name: string;
  scale?: number;
  x?: number;
  y?: number;
  fill?: string;
}) {
  const d = MANA_GLYPHS[name];
  if (d === undefined) {
    return null;
  }
  return (
    <path
      d={d}
      fill={fill}
      transform={`translate(${x} ${y}) scale(${scale}) translate(-16 -16)`}
    />
  );
}

function Disc({ fill }: { fill: string }) {
  return (
    <circle cx="16" cy="16" r="15" fill={fill} stroke={INK} strokeWidth="1.5" />
  );
}

function discFill(color: ManaColor, phyrexian: boolean): string {
  return phyrexian && color === "B" ? PHYREXIAN_BLACK : FILL[color];
}

function glyphInk(color: ManaColor, phyrexian: boolean): string {
  return phyrexian && color === "B" ? LIGHT_INK : INK;
}

// Two diagonal halves. A Phyrexian hybrid has a small Φ on each half and no
// colour glyphs, as on the cards.
function Hybrid({
  left,
  right,
  phyrexian = false,
}: {
  left: ManaColor | 2;
  right: ManaColor;
  phyrexian?: boolean;
}) {
  return (
    <>
      {/* Full disc for the outline, the two halves on top. */}
      <Disc fill={NEUTRAL} />
      <path
        d={UPPER_LEFT}
        fill={left === 2 ? NEUTRAL : discFill(left, phyrexian)}
      />
      <path d={LOWER_RIGHT} fill={discFill(right, phyrexian)} />
      <circle
        cx="16"
        cy="16"
        r="15"
        fill="none"
        stroke={INK}
        strokeWidth="1.5"
      />
      {phyrexian && left !== 2 ? (
        <>
          <Glyph
            name="P"
            scale={0.34}
            x={10}
            y={10}
            fill={glyphInk(left, true)}
          />
          <Glyph
            name="P"
            scale={0.34}
            x={22}
            y={22}
            fill={glyphInk(right, true)}
          />
        </>
      ) : (
        <>
          <Glyph name={left === 2 ? "2" : left} scale={0.34} x={10} y={10} />
          <Glyph name={right} scale={0.34} x={22} y={22} />
        </>
      )}
    </>
  );
}

function Body({ symbol }: { symbol: ManaSymbol }) {
  switch (symbol.kind) {
    case "generic":
      return (
        <>
          <Disc fill={NEUTRAL} />
          <Glyph name={String(symbol.value)} />
        </>
      );
    case "color":
      return (
        <>
          <Disc fill={FILL[symbol.color]} />
          <Glyph name={symbol.color} />
        </>
      );
    case "colorless":
      return (
        <>
          <Disc fill={NEUTRAL} />
          <Glyph name="C" />
        </>
      );
    case "x":
      return (
        <>
          <Disc fill={NEUTRAL} />
          <Glyph name="X" />
        </>
      );
    case "snow":
      return (
        <>
          <Disc fill={NEUTRAL} />
          <Glyph name="S" />
        </>
      );
    case "hybrid":
      return <Hybrid left={symbol.left} right={symbol.right} />;
    case "phyrexian": {
      const [first, second] = symbol.colors;
      if (first !== undefined && second !== undefined) {
        return <Hybrid left={first} right={second} phyrexian />;
      }
      return (
        <>
          <Disc fill={first === undefined ? NEUTRAL : discFill(first, true)} />
          <Glyph
            name="P"
            fill={first === undefined ? INK : glyphInk(first, true)}
          />
        </>
      );
    }
    case "text":
      return null;
  }
}

function ManaSymbolView({ symbol }: { symbol: ManaSymbol }) {
  if (symbol.kind === "text") {
    return (
      <span className="mana-text" aria-hidden="true">
        {symbol.text}
      </span>
    );
  }
  return (
    <svg
      className="mana-symbol"
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <Body symbol={symbol} />
    </svg>
  );
}

export function ManaCost({ cost }: { cost: string | null }) {
  const faces = parseManaCost(cost);
  if (faces.length === 0) {
    return null;
  }
  return (
    <span
      className="mana-cost"
      data-testid="mana-cost"
      role="img"
      aria-label={manaCostLabel(cost)}
    >
      {faces.map((face, faceIndex) => (
        <span key={faceIndex} className="mana-face">
          {faceIndex > 0 && <span aria-hidden="true">{"//"}</span>}
          {face.map((symbol, i) => (
            <ManaSymbolView key={i} symbol={symbol} />
          ))}
        </span>
      ))}
    </span>
  );
}
