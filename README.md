# Draft From Home

Una web app per fare **draft asincroni di Magic: The Gathering** tra amici, dal telefono.

Ognuno apre i pacchetti quando ha tempo, sceglie le sue carte e le passa al vicino, come a un tavolo vero. Il draft può durare giorni. Alla fine ogni giocatore ha la lista delle carte scelte, e il gruppo si trova dal vivo per giocare con i mazzi fisici.

## Come funziona

1. **Entri con Discord.** L'app non ha password: l'account Discord identifica il giocatore al tavolo e nelle notifiche.
2. **Crei un gruppo** e lo colleghi al canale Discord dei tuoi amici. Gli altri entrano con un invito.
3. **Crei un draft** partendo da un cubo su [CubeCobra](https://cubecobra.com). Scegli quanti pacchetti, quante carte per pacchetto e quante carte per ogni pick (per esempio pick 1 o pick 2). Se il cubo non ha abbastanza carte, il draft non parte.
4. **I giocatori si iscrivono** (da 2 a 8). All'avvio l'app sorteggia le sedie e apre i pacchetti.
5. **Si sceglie a turni.** Apri il pacchetto, scegli, e il pacchetto passa al prossimo. La direzione cambia a ogni round, e un round nuovo parte solo quando tutti hanno finito quello prima.
6. **Discord tiene tutti aggiornati.** Il canale riceve un messaggio all'inizio, a ogni giro di pick e a ogni round. Chi è in ritardo riceve un promemoria ogni 4 ore, mai tra mezzanotte e le 8 del mattino nel suo fuso orario.
7. **Timer di 15 minuti.** Quando apri un pacchetto hai 15 minuti per scegliere. Se il tempo finisce, l'app sceglie al posto tuo.

## Le schermate

- **Il tavolo**: un tavolo ovale con le sedie intorno. Una sedia accesa vuol dire che quel giocatore deve ancora scegliere. Su ogni sedia si vede da quanto tempo aspetta e quanti pacchetti ha in coda.
- **Il pick**: le carte del pacchetto con le immagini di [Scryfall](https://scryfall.com). Se un'immagine non carica, c'è una carta di testo.
- **Le tue carte**: quelle che hai già scelto, durante e dopo il draft.
- Tema **chiaro** e **scuro**, pensato prima di tutto per lo schermo del telefono.

## Stack

| | |
| :-- | :-- |
| Backend | [Cloudflare Workers](https://workers.cloudflare.com) con [Hono](https://hono.dev) |
| Database | Cloudflare D1 (SQLite) con [Drizzle](https://orm.drizzle.team) |
| Frontend | React con Vite e wouter |
| Validazione | zod |
| Test | Vitest con `@cloudflare/vitest-plugin`, Playwright per gli end-to-end, fast-check per i test di proprietà |
| Servizi esterni | Discord (login e notifiche), CubeCobra (cubi), Scryfall (carte) |

Il progetto gira tutto su servizi con un piano gratuito.

## Struttura

| Cartella | Contenuto |
| :-- | :-- |
| `apps/worker/` | API, autenticazione Discord, notifiche, cron dei promemoria e migrazioni D1 |
| `apps/web/` | Client React, con i test end-to-end in `e2e/` |
| `packages/engine/` | Il motore del draft: funzioni pure e deterministiche per pacchetti, sedie, passaggi, round e validazione dei pick. Lo stato di un draft si ricostruisce rigiocando il log dei pick. |
| `packages/shared/` | Tipi e schemi zod condivisi tra worker e web |
| `fakes/` | Finti Discord, CubeCobra e Scryfall per sviluppo e test, così nessun test chiama servizi reali |
| `scripts/` | Copertura dei criteri di accettazione e deploy |
| `docs/` | Requisiti, design tecnico, piano a milestone, decisioni e stato dei task |

## Avvio in locale

Prerequisiti: Node 22.18 o superiore.

```bash
npm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
npm run dev
```

In locale l'app usa i fake al posto di Discord, CubeCobra e Scryfall, e ha un login di sviluppo. Per provare i servizi veri:

```bash
EXTERNALS=real npm run dev
```

Per questo servono un'app Discord tua (client ID e secret) e i valori giusti in `apps/worker/.dev.vars`. Questo file non va mai committato: `.gitignore` lo esclude già.

## Verifiche

| Comando | Cosa fa |
| :-- | :-- |
| `npm run check` | Typecheck, lint, test unit e di integrazione, copertura dei criteri di accettazione |
| `npm run test:unit` | Test unit |
| `npm run test:int` | Test di integrazione nel runtime dei Worker, con D1 locale |
| `npm run test:e2e` | Test end-to-end su un viewport da telefono (390×844) |
| `npm run db:reset` | Ricrea il database D1 locale |

## Deploy

`scripts/deploy.sh` fa la build in un worktree pulito, applica le migrazioni D1, pubblica il Worker e controlla `/api/health`. Per usarlo servono un account Cloudflare tuo, un database D1 (da indicare in `apps/worker/wrangler.jsonc`) e i segreti del Worker:

- `DISCORD_CLIENT_ID` e `DISCORD_CLIENT_SECRET`
- `WEBHOOK_ENCRYPTION_KEY`: 32 byte casuali in base64, per cifrare i token dei webhook Discord

## Come è stato costruito

Il progetto è sviluppato con [Claude Code](https://claude.com/claude-code). Ogni task del piano ha criteri di accettazione con un id (per esempio `M1-T3-AC2`), e ogni criterio ha un test con quell'id nel nome. Un task passa da agenti separati: pianificazione, test, implementazione, verifica e review del design. È chiuso solo quando `npm run check` è verde. Le istruzioni e gli agenti sono in `CLAUDE.md` e in `.claude/`, il piano è in `docs/03-piano-milestone.md`.

## Licenza

Il codice è rilasciato con licenza [MIT](LICENSE).

Draft From Home è un progetto non ufficiale di fan, non affiliato né approvato da Wizards of the Coast. Magic: The Gathering e i nomi e le immagini delle carte sono proprietà di Wizards of the Coast. I dati e le immagini delle carte arrivano da Scryfall, i cubi da CubeCobra.
