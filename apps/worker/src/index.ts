import { createApp } from "./app";
import { errorName } from "./background";
import { createExternalFetch } from "./externals";
import { runReminders } from "./notify/reminders";

const app = createApp();

export default {
  fetch: app.fetch,
  // Hourly cron "0 * * * *" (wrangler.jsonc): the reminders (M5-T3, D-044),
  // at the scheduled time of the run, not the real clock.
  scheduled(controller, env, ctx) {
    ctx.waitUntil(
      runReminders(
        env,
        { externalFetch: createExternalFetch(env) },
        controller.scheduledTime,
      ).catch((err: unknown) => {
        console.error(`reminders failed: ${errorName(err)}`);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
