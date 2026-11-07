// Values that vite.config.ts defines on import.meta.env.
interface ImportMetaEnv {
  readonly VITE_CUBECOBRA_BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
