import { createApp } from "./app";
import { errorName } from "./background";
import { runAutopicks } from "./drafts/autopick";
import { createExternalFetch } from "./externals";
import { runMatchReminders } from "./notify/match-reminders";
import { runReminders } from "./notify/reminders";

const app = createApp();

// The crons of wrangler.jsonc (DEV-015). `scheduled` picks the work from
// controller.cron and uses the scheduled time as `now`.
const REMINDER_CRON = "0 * * * *";
const AUTOPICK_CRON = "*/5 * * * *";

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    const deps = { externalFetch: createExternalFetch(env) };
    const now = controller.scheduledTime;
    switch (controller.cron) {
      case REMINDER_CRON:
        // Hourly reminders (M5-T3, D-044).
        ctx.waitUntil(
          runReminders(env, deps, now).catch((err: unknown) => {
            console.error(`reminders failed: ${errorName(err)}`);
          }),
        );
        // Match reminders on Tuesday and Saturday evening (M10-T36, D-094).
        ctx.waitUntil(
          runMatchReminders(env, deps, now).catch((err: unknown) => {
            console.error(`match reminders failed: ${errorName(err)}`);
          }),
        );
        return;
      case AUTOPICK_CRON:
        // Autopicks of expired timers (M10-T9, D-059).
        ctx.waitUntil(
          runAutopicks(env, deps, now).catch((err: unknown) => {
            console.error(`autopicks failed: ${errorName(err)}`);
          }),
        );
        return;
      default:
        console.warn("scheduled: unknown cron, no work");
    }
  },
} satisfies ExportedHandler<Env>;
