# Draft From Home

A web app for **asynchronous Magic: The Gathering drafts** with friends, from your phone.

Everyone opens their packs when they have time, picks their cards and passes the pack on, just like at a real table. A draft can last days. At the end every player has the list of cards they picked, and the group meets in person to play with physical decks.

## How it works

1. **Sign in with Discord.** The app has no passwords: your Discord account identifies you at the table and in notifications.
2. **Create a group** and link it to your friends' Discord channel. Others join with an invite.
3. **Create a draft** from a cube on [CubeCobra](https://cubecobra.com). Choose how many packs, how many cards per pack and how many cards per pick (for example pick 1 or pick 2). If the cube doesn't have enough cards, the draft can't start.
4. **Players join** (2 to 8). When the draft starts, the app randomizes the seats and opens the packs.
5. **Pick in turns.** Open the pack, pick, and the pack moves to the next player. Direction flips every round, and a new round starts only when everyone has finished the previous one.
6. **Discord keeps everyone posted.** The channel gets a message when the draft starts, after each pick cycle and at each round. Players who fall behind get a reminder every 4 hours, never between midnight and 8 a.m. in their own time zone.
7. **15-minute timer.** Once you open a pack you have 15 minutes to pick. When time runs out, the app picks for you.

## Screens

<p>
  <img src="docs/screenshots/table.png" width="200" alt="The draft table">
  <img src="docs/screenshots/pick.png" width="200" alt="Picking cards from a pack">
  <img src="docs/screenshots/deck.png" width="200" alt="Building a deck">
  <img src="docs/screenshots/standings.png" width="200" alt="Matches and standings">
</p>

_Screenshots from the end-to-end tests, with fake cards and test users._

- **The table**: an oval table with seats around it. A lit seat means that player still has to pick. Each seat shows how long the player has been waiting and how many packs are queued.
- **The pick**: the cards in the pack, with images from [Scryfall](https://scryfall.com). If an image doesn't load, a text card is shown instead.
- **Your cards and your deck**: the cards you've picked, during and after the draft. When the draft is over you split them into main deck and sideboard and add basic lands.
- **Matches and standings**: after the draft the group plays in person and enters match results, and the app keeps the standings.
- **Replay and stats**: replay a finished draft pick by pick, and see the group's stats across drafts: records, deck colors, first picks, average pick position and win rate by card.
- **Light** and **dark** themes, designed for phone screens first.

## Stack

| | |
| :-- | :-- |
| Backend | [Cloudflare Workers](https://workers.cloudflare.com) with [Hono](https://hono.dev) |
| Database | Cloudflare D1 (SQLite) with [Drizzle](https://orm.drizzle.team) |
| Frontend | React with Vite and wouter |
| Validation | zod |
| Tests | Vitest with `@cloudflare/vitest-plugin`, Playwright for end-to-end, fast-check for property tests |
| External services | Discord (sign-in and notifications), CubeCobra (cubes), Scryfall (cards) |

Everything runs on free-tier services.

## Layout

| Folder | Contents |
| :-- | :-- |
| `apps/worker/` | API, Discord auth, notifications, reminder crons and D1 migrations |
| `apps/web/` | React client, with end-to-end tests in `e2e/` |
| `packages/engine/` | The draft engine: pure, deterministic functions for packs, seats, passing, rounds and pick validation. A draft's state is rebuilt by replaying its pick log. |
| `packages/shared/` | Types and zod schemas shared by worker and web |
| `fakes/` | Fake Discord, CubeCobra and Scryfall for development and tests, so no test ever calls a real service |
| `scripts/` | Acceptance-criteria coverage and deploy |
| `docs/` | Requirements, technical design, milestone plan, decisions and task status (in Italian) |

## Running locally

Requires Node 22.18 or later.

```bash
npm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
npm run dev
```

Locally the app uses fakes instead of Discord, CubeCobra and Scryfall, and has a development login. To use the real services:

```bash
EXTERNALS=real npm run dev
```

For that you need your own Discord app (client ID and secret) and the right values in `apps/worker/.dev.vars`. Never commit this file: `.gitignore` already excludes it.

## Checks

| Command | What it does |
| :-- | :-- |
| `npm run check` | Typecheck, lint, unit and integration tests, acceptance-criteria coverage |
| `npm run test:unit` | Unit tests |
| `npm run test:int` | Integration tests in the Workers runtime, with a local D1 |
| `npm run test:e2e` | End-to-end tests on a phone viewport (390×844) |
| `npm run db:reset` | Recreates the local D1 database |

## Deploy

`scripts/deploy.sh` builds in a clean worktree, applies D1 migrations, publishes the Worker and checks `/api/health`. You need your own Cloudflare account, a D1 database (set in `apps/worker/wrangler.jsonc`) and these Worker secrets:

- `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`
- `WEBHOOK_ENCRYPTION_KEY`: 32 random bytes in base64, used to encrypt Discord webhook tokens

## How it was built

The project is built with [Claude Code](https://claude.com/claude-code). Every task in the plan has acceptance criteria with an id (for example `M1-T3-AC2`), and every criterion has a test with that id in its name. Each task goes through separate agents: planning, tests, implementation, verification and design review. A task is done only when `npm run check` is green. Instructions and agents live in `CLAUDE.md` and `.claude/`, the plan in `docs/03-piano-milestone.md`.

## License

The code is released under the [MIT](LICENSE) license.

Draft From Home is unofficial fan content, not affiliated with or endorsed by Wizards of the Coast. Magic: The Gathering and card names and images are property of Wizards of the Coast. Card data and images come from Scryfall, cubes from CubeCobra.
