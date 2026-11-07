// Fake of CubeCobra `GET /cube/api/cubeJSON/:id` (design: Import del cubo >
// CubeCobra; D-020). The fixture cube answers by UUID or short id; any other
// id, like a private cube, answers 404. CORS open, like the real API.
import { Hono } from "hono";
import { FIXTURE_CUBE_ID, FIXTURE_CUBE_SHORT_ID } from "./fixtures/cards.ts";
import { buildCubeJson } from "./fixtures/cubecobra.ts";

const FIXTURE_IDS: ReadonlySet<string> = new Set([
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
]);

// Serialized once: the cube is large and never changes.
let cubeBody: string | undefined;

export const cubeCobraFake = new Hono();

cubeCobraFake.get("/cube/api/cubeJSON/:id", (c) => {
  c.header("Access-Control-Allow-Origin", "*");
  if (!FIXTURE_IDS.has(c.req.param("id"))) {
    return c.text("Cube not found.", 404);
  }
  cubeBody ??= JSON.stringify(buildCubeJson());
  c.header("Content-Type", "application/json; charset=utf-8");
  return c.body(cubeBody);
});
