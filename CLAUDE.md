# MTG Draft asincrono

Web app, pensata per il telefono, per fare draft asincroni di Magic: The Gathering tra amici. Login e notifiche con Discord. Cubi da CubeCobra, dati e immagini delle carte da Scryfall. Proprietario del progetto: Alex.

## Documenti: la fonte di verità

| File | Contenuto |
| --- | --- |
| `docs/01-requisiti-v1.md` | Cosa deve fare l'app |
| `docs/02-design-tecnico-v1.md` | Come la costruiamo: architettura, modello dati, motore, integrazioni, API, permessi |
| `docs/03-piano-milestone.md` | Milestone, task e criteri di accettazione (AC) |
| `docs/decisions.md` | Decisioni prese, assunzioni in attesa di conferma, deviazioni dal design |
| `docs/progress.md` | Stato di ogni task |

Se il codice e il design non sono d'accordo, vale il design. L'unica eccezione è una deviazione scritta in `docs/decisions.md`.

## Regole fisse

- Tutto in locale. Non eseguire mai `wrangler deploy`, `git push` o comandi che creano risorse su account reali.
- Unica eccezione: la sessione principale può lanciare `scripts/deploy.sh --yes` quando Alex lo chiede esplicitamente in quel momento (anche da remoto). Mai i subagent, mai di propria iniziativa, e solo dopo `npm run check` e i test e2e completi verdi.
- Nei test, nessuna chiamata a servizi reali. Usare solo i fake e le fixture (`EXTERNALS=fake`).
- Nessun segreto reale nel repository. I segreti locali stanno in `.dev.vars`, che git ignora.
- Un task alla volta. Non fare lavoro che non appartiene al task corrente.
- Prima i test, poi il codice. Il nome di ogni test di accettazione contiene l'id dell'AC, per esempio `M1-T3-AC2`.
- Chi scrive il codice non modifica i test di accettazione. Se un test sembra sbagliato, lo segnala all'orchestratore.
- Un task è finito solo con `npm run check` verde e la review di design PASS.
- Un commit locale per task, con messaggio `M1-T3: <titolo del task>`.
- Codice, nomi e commenti in inglese. Documenti e messaggi per Alex in italiano, con frasi brevi e dirette.
- Prima di usare una libreria o un'API esterna, controllare la documentazione attuale e la versione. Non fidarsi della memoria. Esempio: per i test dei Worker oggi si usa `@cloudflare/vitest-plugin`, che sostituisce `@cloudflare/vitest-pool-workers`.
- Domande aperte: implementare l'assunzione di default di `docs/decisions.md` e tenerla facile da cambiare.

## Stack

TypeScript in modalità strict, npm workspaces, Hono nel Worker, D1 con Drizzle, React con Vite, zod per la validazione, Vitest con `@cloudflare/vitest-plugin`, Playwright per i test end-to-end, fast-check per i test di proprietà.

## Harness di sviluppo

La sessione principale fa da orchestratore. Il lavoro di ogni task passa per subagent con ruoli separati, definiti in `.claude/agents/`:

| Agente | Ruolo | Scrive codice? |
| --- | --- | --- |
| `task-planner` | Legge scheda del task, design e codice. Scrive il piano e segnala dubbi. | No |
| `test-author` | Scrive i test di accettazione, uno o più per AC, e controlla che falliscano per il motivo giusto. | Solo test e fixture |
| `implementer` | Scrive il codice minimo che fa passare i test, senza toccare i test di accettazione. | Sì |
| `verifier` | Esegue `npm run check` (e i test e2e per i task di interfaccia) e riporta l'esito. | No |
| `design-reviewer` | Con occhi nuovi, confronta il diff con il design, gli AC e le regole di sicurezza. Dà PASS o FAIL. | No |
| `ui-reviewer` | Per i task di interfaccia: fa screenshot a 390×844 e li confronta con i requisiti. | No |

Il ciclo di un task è nella skill `/next-task`. La chiusura di una milestone è nella skill `/milestone-review`.

Parallelismo: i task con «Parallelo con» nel piano possono girare insieme. In quel caso l'orchestratore lancia ogni `implementer` in un worktree separato e poi integra un task alla volta, ripetendo verifica e review dopo ogni merge. `verifier`, `design-reviewer` e `ui-reviewer` sono in sola lettura e possono girare in parallelo tra loro.

## Quando fermarsi e chiedere ad Alex

- Requisiti, design e AC non sono d'accordo, o un AC non si può verificare.
- Serve una deviazione dal design.
- Tre cicli correttivi di fila non bastano a chiudere un task.
- Fine di ogni milestone.
- Qualsiasi azione fuori dal locale: account, deploy, app Discord reale.

Quando ti fermi, scrivi ad Alex un riepilogo breve: cosa è fatto, cosa blocca, le domande con una proposta per ognuna. Aggiungi le domande nuove alla tabella delle assunzioni in `docs/decisions.md`.

## Comandi

| Comando | Cosa fa |
| --- | --- |
| `npm run dev` | Worker e web in locale, con i fake |
| `npm run check` | Typecheck, lint, test unit e di integrazione, copertura degli AC |
| `npm run test:unit` | Test unit |
| `npm run test:int` | Test di integrazione nel runtime dei Worker, con D1 locale |
| `npm run test:e2e` | Test end-to-end, viewport 390×844 |
| `npm run db:reset` | Ricrea il D1 locale |
| `npm run ac:coverage` | Controlla che ogni AC dei task `done` abbia un test |
| `scripts/deploy.sh [--yes] [commit]` | Deploy su Cloudflare (Alex, oppure la sessione principale su sua richiesta esplicita): build in un worktree, migrazioni D1 con conferma (`--yes` conferma da solo), deploy, controllo di `/api/health`, annuncio su Discord |

I comandi esistono dopo la milestone M0.

## Glossario

- Gruppo: amici con un canale Discord in comune.
- Admin: chi crea il draft, di solito il proprietario del cubo.
- Sedia (`seat_no`): posto di un giocatore al tavolo, casuale all'avvio.
- Round: un giro di pacchetti. La direzione si inverte a ogni round.
- Pick: una decisione di una sedia, da 1 a `picks_per_pass` carte.
- Barriera: il round successivo inizia solo quando tutti i pacchetti del round sono vuoti.
