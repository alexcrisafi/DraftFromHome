// Work after the response (ExecutionContext.waitUntil; D-044). The task never
// changes the response: a failure is logged with the label and the error
// name only, never the message, which could hold a URL or a secret.
import type { Context } from "hono";

export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "UnknownError";
}

export function runInBackground(
  c: Pick<Context, "executionCtx">,
  label: string,
  task: () => Promise<void>,
): void {
  const run = async (): Promise<void> => {
    try {
      await task();
    } catch (err) {
      console.error(`${label} failed: ${errorName(err)}`);
    }
  };
  c.executionCtx.waitUntil(run());
}
