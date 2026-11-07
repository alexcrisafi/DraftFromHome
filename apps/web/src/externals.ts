// URLs of the external services the browser calls. With `npm run dev` and
// EXTERNALS=fake they point to the fakes on the same origin (D-016, D-020);
// the value is set in vite.config.ts.
export const CUBECOBRA_BASE_URL: string = import.meta.env
  .VITE_CUBECOBRA_BASE_URL;

// GET cubeJSON of a cube (design: Import del cubo > CubeCobra).
export function cubeJsonUrl(cubeId: string): string {
  return `${CUBECOBRA_BASE_URL}/cube/api/cubeJSON/${encodeURIComponent(cubeId)}`;
}
