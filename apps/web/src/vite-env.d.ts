// Values that Vite and vite.config.ts define on import.meta.env.
interface ImportMetaEnv {
  readonly VITE_CUBECOBRA_BASE_URL: string;
  // true with the Vite dev server (`npm run dev`), false in a build.
  readonly DEV: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Stylesheets imported for their side effect; Vite bundles them.
declare module "*.css";
