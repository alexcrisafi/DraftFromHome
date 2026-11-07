// Runtime switches read from the Worker env on every request (D-020).
// wrangler.jsonc defaults are ENV=production and EXTERNALS=real; `npm run dev`
// and the tests set ENV=local and EXTERNALS=fake.
export type RuntimeEnv = { ENV?: string; EXTERNALS?: string };

export type RuntimeConfig = {
  // Local development: enables /auth/dev-login.
  isLocal: boolean;
  // External services answered by the fakes, and /__fakes/* routes enabled.
  useFakes: boolean;
};

export function readRuntimeConfig(env: RuntimeEnv): RuntimeConfig {
  const isLocal = env.ENV === "local";
  return { isLocal, useFakes: isLocal && env.EXTERNALS === "fake" };
}
