# Decisioni, assunzioni e deviazioni

Questo file è il registro delle scelte. Gli agenti lo leggono prima di ogni task e lo aggiornano quando serve.

## Decisioni prese

Decise con Alex il 7 novembre 2026.

| Id | Decisione |
| --- | --- |
| D-001 | Hosting su Cloudflare Workers e D1, con il dominio gratuito `*.workers.dev`. Per ora tutto in locale, fino alla milestone M9. |
| D-002 | Frontend in React. |
| D-003 | Server centrale. Un draft senza server centrale è un'idea per il futuro. |
| D-004 | Il cubo si legge da `cubeJSON` di CubeCobra, nel browser dell'admin. |
| D-005 | Un canale Discord per gruppo, collegato una volta con `webhook.incoming`. L'URL incollato è il piano B. |
| D-006 | Qualsiasi utente può creare un gruppo e collegare un canale. Ogni membro del gruppo può creare un draft. Chi crea il draft ne è l'admin. |
| D-007 | Ordine delle sedie sempre casuale. |
| D-008 | Promemoria ogni 4 ore, mai tra le 00:00 e le 08:00 nel fuso orario del partecipante. |
| D-009 | Motore deterministico a eventi: la tabella `picks` è il registro, con passi nel pacchetto e barriera di fine round. |
| D-010 | Partite tutti contro tutti. Classifica 3-1-0, a parità conta la percentuale di game vinte. Torneo e classifica generale nella v2. |
| D-011 | Login e notifiche solo con Discord. Nessun timer sulla scelta. Nessuna gestione degli abbandoni nella v1. |
| D-012 | Il codice si scrive in Claude Code con un harness a più agenti, un task piccolo alla volta. |

Decise da Claude il 7 novembre 2026. Approvate per delega alla review di M0: le scelte tecniche, le lingue e le versioni le decide Claude; Alex decide le scelte di prodotto.

| Id | Decisione |
| --- | --- |
| D-013 | TypeScript fissato a `6.0.x` (6.0.3). La 7 è uscita, ma typescript-eslint 8.72 supporta solo TypeScript < 6.1. |
| D-014 | Drizzle ORM `0.45.x` e drizzle-kit `0.31.x`, le ultime stabili. La 1.0 è ancora release candidate. |
| D-015 | Versioni di partenza (verificate su npm il 7 novembre 2026): wrangler 4.158, `@cloudflare/vitest-plugin` 1.6, vitest 5.1, hono 4.13, vite 8.3, `@vitejs/plugin-react` 6.2, react 19.3, `@playwright/test` 1.65, fast-check 4.10, zod 4.6. Node ≥ 22. |
| D-016 | Correzioni al piano dalla review iniziale: harness di test in M0-T2, `npm run check` che cresce per task, fake locali di CubeCobra e Scryfall (M0-T5-AC6), logout (M2-T1-AC7), revoca degli inviti (M2-T3-AC6), test unico «404 ai non membri» (M4-T2-AC7), tempo d'attesa sempre visibile (M4-T3-AC3), soglia di prestazione tollerante (M3-T3-AC7). |
| D-017 | Dev locale con `@cloudflare/vite-plugin`: un solo `vite dev` avvia Worker e web sulla stessa origine. Static Assets con fallback SPA e `run_worker_first: ["/api/*", "/auth/*", "/__fakes/*"]` (`/__fakes/*` da M0-T5). `compatibility_date` = `2026-11-01`, la data massima del workerd incluso nei plugin; si aggiorna con i plugin. AC3 di M0-T2 si verifica solo in e2e, perché `exports` dei test di integrazione non serve gli asset. |
| D-018 | Migrazioni D1 scritte a mano in `apps/worker/migrations/` e gestite da wrangler, numerate da `0001`. Lo schema Drizzle in `apps/worker/src/db/schema.ts` deve restare uguale: lo controlla un test di allineamento. drizzle-kit non si usa, perché numera da `0000` e non si allinea con wrangler. Id `TEXT` (UUID), `picks.id` `INTEGER AUTOINCREMENT`, date in millisecondi epoch (`INTEGER`), JSON in `TEXT`. `users.discord_id` è `UNIQUE`, serve all'upsert del login. `groups.webhook_status` vale `ok` anche senza webhook: un canale collegato si riconosce da `webhook_id` (M5-T4). |
| D-019 | Harness di test (M0-T4). D1 nei test è isolato per file, non per test: i test di uno stesso file usano id nuovi. Niente MSW e niente `fetchMock` (rimosso dal plugin): un guard su `globalThis.fetch` blocca gli host esterni, con un secondo blocco `outboundService` di miniflare. Gli host permessi (locali e fake) stanno in `apps/worker/test/network-allowlist.ts`. I test dei pacchetti stanno in `packages/<pkg>/test/`. Limiti noti: `connect()` di `cloudflare:sockets` non passa dal guard (oggi non si usa); un redirect da un host permesso a uno esterno è bloccato solo dal secondo livello (502), senza registrazione. M0-T5 deve testare l'inoltro verso un fake locale nel secondo livello. |
| D-020 | Fake dei servizi esterni (M0-T5). Workspace `fakes/` con app Hono che usano solo Web API. Il codice del Worker chiama gli URL reali con `createExternalFetch(env)`: con `ENV=local` e `EXTERNALS=fake` la richiesta va al fake nello stesso processo, senza rete. Le rotte che servono al browser stanno sotto `/__fakes/*` e rispondono 404 fuori da quel caso. In `wrangler.jsonc` i default sono `ENV=production`, `EXTERNALS=real`; `npm run dev` e i test mettono `local` e `fake`, quindi `.dev.vars` è facoltativo. I messaggi del webhook finto stanno in memoria. Fixture generate da codice deterministico, nomi di carte inventati. `/auth/dev-login` crea utente e sessione: M2-T1 riusa `upsertUser`, `createSession` e `hashSessionToken`. Il cookie contiene un token casuale; `sessions.id` è lo SHA-256 del token, così chi legge il database non può usare le sessioni. Il fake non controlla le credenziali del client: M2-T1 deve testare che la richiesta del token le mandi. Rimandati a M5: rifiuto di `allowed_mentions` con `parse` e `users` insieme, e il 404 «Unknown Webhook». Nomi delle variabili: `WEBHOOK_ENCRYPTION_KEY`, `APP_BASE_URL`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`. Il task è diviso in M0-T5a (AC1, AC4, AC5) e M0-T5b (AC2, AC3, AC6). |
| D-021 | Immagini nei test di interfaccia (da M3-T4 e M4-T4). Le immagini delle carte vengono da `cards.scryfall.io` e da `imgUrl`, host che non hanno un fake. Gli e2e e la ui-review devono rispondere a quegli host con un'immagine locale (`page.route` condiviso), così nessuna richiesta esce da localhost. Nella fixture `imgUrl` usa un host `.invalid`. Da verificare in M0-T6-AC3 sul `cubeJSON` vero: `parsed_cost` delle carte senza costo (`[]` o `[""]`), costi ibridi, X e phyrexiani, layout `modal_dfc`, `split` e `adventure`, `details` facoltativo, override del proprietario del cubo (`colors`, `cmc`, `type_line`). |
| D-022 | `ac:coverage` (M0-T7) legge i titoli di `it`, `test` e `describe` con l'albero sintattico di TypeScript, in `scripts/`, `packages/`, `apps/` e `fakes/`. Limite accettato: conta anche un `describe` vuoto, `.skip` e `.todo`. La review di design controlla che ogni AC abbia un test vero. Node `>= 22.18`, per eseguire `.ts` senza flag. |
| D-027 | Generatore casuale del motore (M1-T1): sfc32 inizializzato con xmur3, senza dipendenze, solo operazioni intere a 32 bit (stesso risultato in workerd e nei browser). `createRng(seed, stream)` con flussi separati per uso (`"seats"`, `"packs"`), così un uso nuovo non cambia gli altri. `shuffle` è Fisher–Yates su una copia. Un test con valori fissi blocca l'algoritmo: cambiarlo cambierebbe i pacchetti dei draft salvati e richiede una nuova decisione. Il seed si crea nel Worker all'avvio del draft (M4-T1): 16 byte da `crypto.getRandomValues`, in esadecimale. Regole di lint di purezza su `packages/engine/src` (niente `Math.random`, `crypto`, `Date.now`, `new Date()`); il loro test sta in `scripts/` per avere i tipi di Node. fast-check aggiunto come devDependency. |
| D-028 | Errori del motore (M1-T3): il motore non lancia eccezioni, restituisce `EngineResult` con un `code` (unione estendibile da T2 e T5). Codice in più rispetto al design: `INVALID_CONFIG`, per numeri senza senso (non interi, minori di 1); i limiti di A-009 restano a zod. La lista dei passi termina con un `pass` anche a pacchetto vuoto, come dice il design: il replay di M1-T4 deve scartare i pacchetti vuoti, senza passarli alla sedia vicina. |
| D-029 | Pacchetti e sedie (M1-T2). `buildPacks(config, cardIdxs, seed)` riceve la lista dei `card_idx` delle carte trovate (D-024), non la dimensione del cubo: gli indici possono avere buchi. Il motore ordina gli indici e poi mescola con il flusso `"packs"`; il pezzo i va al round `floor(i / players) + 1` e alla sedia `i % players`; le carte in più si ignorano. Sedie da 0, round e pick da 1; si accede ai pacchetti solo con `packFor(packs, round, seat)`. `assignSeats` ordina gli id utente (confronto per codice, non `localeCompare`) e mescola con il flusso `"seats"`. Nuovi codici: `CUBE_TOO_SMALL` (con `missing`) e `INVALID_INPUT`. M3-T3 e M4-T1 devono passare la stessa lista di carte trovate. `UNIQUE (draft_id, seat_no)` va in M4-T1. Valori fissi nei test, come D-027. |
| D-030 | Replay (M1-T4). `replay({config, cardIdxs, seed, startedAt, picks})` ricalcola lo stato e verifica i campi salvati (`round`, `pack_origin_seat`, `pick_no`): un disaccordo dà `INVALID_LOG` con `index` e `reason`. `pick_no` = numero della decisione nel pacchetto, da 1 a `pack_size / picks_per_pass`; le righe di una decisione hanno lo stesso `pick_no`. Ogni decisione è un blocco contiguo di righe; una decisione incompleta è un errore. I pacchetti vuoti si scartano. Lo stato contiene `config`, `status`, `round` e per ogni sedia `queue`, `pool`, `decisions`. Nessuna API incrementale: T5 rigioca il log con le righe nuove. |
| D-031 | Login (M2-T1). Cookie dello state `__Host-oauth_state` (HttpOnly, Secure, SameSite=Lax, 10 minuti). `redirect_uri` = `APP_BASE_URL` + `/auth/discord/callback`. In modalità fake l'authorize punta a `/__fakes/discord/oauth2/authorize`. Credenziali del client in HTTP Basic, come l'esempio di Discord. Le rotte stanno in `createApp(deps)` per poter osservare le chiamate esterne nei test. `onError` scrive nei log solo metodo, percorso e nome dell'errore. `APP_BASE_URL` di default `https://mtg-draft.invalid` fino a M9. |
| D-032 | Parser di `cubeJSON` (M3-T1) in `packages/shared`. `parseCubeLink` accetta link `cubecobra.com/cube/<sezione>/<id>` e id nudi. `parseCubeJson` legge solo `cards.mainboard[].details` con zod in modalità strip (non legge mai `imgUrl`, `imgBackUrl`, `image_normal` né le modifiche del proprietario); una carta con forma sbagliata fa fallire tutto il cubo, con il percorso del problema; restituisce anche il nome del cubo. Errori con `code` e `path`; il testo in italiano lo scrive la schermata (M3-T4). La fixture si aggiorna con le forme di D-026; di conseguenza il test M0-T5-AC3 confronta nome e tipo secondo il layout (faccia davanti per transform, modal_dfc e adventure; nome intero e tipo della prima metà per split). |

| Id | Decisione di prodotto (Alex) |
| --- | --- |
| D-023 | Deciso da Alex il 7 novembre 2026. La configurazione si sceglie in quest'ordine: numero di giocatori, formato (pick 1, 2 o 3), carte per pacchetto. Le carte per pacchetto sono un multiplo esatto del formato, senza resto: ogni pick prende sempre lo stesso numero di carte. Cambiano il design («Passi di un pacchetto») e gli AC M1-T3-AC2, M1-T5-AC4, M1-T8-AC1, M3-T2-AC2, M4-T4-AC3, M4-T5-AC2, M4-T5-AC3; nuovo M3-T4-AC6. Il requisito online va aggiornato da Alex. |
| D-024 | Deciso da Alex il 7 novembre 2026. Nella v1 il draft usa solo carte che esistono su Scryfall, con i dati di Scryfall. Le modifiche del proprietario del cubo (colori, costo, tipo, nome) si ignorano, comprese le immagini personalizzate (`imgUrl`, `imgBackUrl`): le immagini vengono solo da Scryfall. Le carte che Scryfall non trova (`not_found`) si mostrano all'admin e non entrano nel draft; il controllo «carte sufficienti» conta solo le carte trovate. Cambiano il design («CubeCobra» su `imgUrl`, «Scryfall» passo 5) e gli AC M3-T1-AC3, M3-T3-AC3, M4-T4-AC6. La carta con `imgUrl` nella fixture resta, per scoprire un parser che la usa per errore. |
| D-025 | Deciso da Alex il 7 novembre 2026. Scryfall resta dietro un'interfaccia (`CardCatalog`: cerca le carte per id, dà dati e URL delle immagini, elenca quelle non trovate), perché un giorno il fornitore potrebbe cambiare. Import, motore e interfaccia web non dipendono da Scryfall. In D-024 «Scryfall» vale come «il fornitore del catalogo». Nella v1 l'id delle carte resta quello di Scryfall, che arriva da CubeCobra (`cube_cards.scryfall_id`); un nuovo fornitore richiederà una migrazione dell'id. Nuovo AC M3-T3-AC8. |
| D-026 | Prova M0-T6-AC3 fatta sul cubo di Alex (7 novembre 2026): la forma di `cubeJSON` conferma il design. Prima di M3-T1 la fixture va aggiornata: chiavi `cards.id` e `cards.basics`, `addedTmsp` stringa, simboli ibridi (`r-w`), phyrexiani (`b-p`), `x` e separatore `split` in `parsed_cost`, layout `split` e `adventure`, `colors` modificati sulla carta (da ignorare). Dettagli in `docs/spikes.md`. |

## Assunzioni in attesa di conferma

Domande aperte per Alex. Fino alla risposta, gli agenti implementano l'assunzione di default e la tengono facile da cambiare (una costante o un'opzione, non logica sparsa).

| Id | Domanda | Assunzione di default | Dove pesa |
| --- | --- | --- | --- |
| A-001 | «Tocca a te» di notte: lo mandiamo silenzioso? | Sì, con `flags = 4096` (`SUPPRESS_NOTIFICATIONS`). | M5-T1 |
| A-002 | Risultati inseriti insieme: serve la regola del giocatore di casa? | No. D1 esegue le scritture una alla volta: vince il primo inserimento. | M7-T2 |
| A-003 | Formato delle partite e percentuale di game vinte. | Al meglio di 3 game. Si inseriscono le game vinte da ciascuno e le patte. Percentuale semplice: vinte ÷ giocate. | M7 |
| A-004 | Il mazzo è obbligatorio? | Facoltativo. Le statistiche sui mazzi usano solo i mazzi segnati. | M6-T3, M8 |
| A-005 | Numero di giocatori: fisso o uguale agli iscritti? | Fisso nella configurazione. L'avvio richiede iscritti = `players`. | M4-T1 |
| A-006 | Formato dell'export in testo. | Una riga per carta: `1 Nome carta`. | M6-T1 |
| A-007 | Nome dell'app. | Provvisorio: `mtg-draft`. | M0 |
| A-008 | Primo draft vero con gli amici. | Dopo la milestone M6. | Piano |
| A-009 | Limiti della configurazione. | `players` 2–8, `packs_per_player` 1–5, `pack_size` 5–20, `picks_per_pass` 1–3, `pack_size` multiplo esatto di `picks_per_pass` (D-023). | M3-T2 |
| A-010 | Come si apre la lobby. | `PATCH /api/drafts/:id` con `status: "lobby"`. È un dettaglio che il design non specifica. | M3-T2 |
| A-011 | Con pick 2, la barra conta le carte o le scelte? | **Deciso da Alex il 7/11/2026:** le scelte. Con D-023 ogni scelta prende esattamente n carte: 14 carte e pick 2 danno «pick 3 di 7». | M1-T6, M4-T3 |
| A-012 | Tempo d'attesa sulle sedie: sempre visibile o solo toccando? | **Deciso da Alex il 7/11/2026:** sempre visibile sotto ogni sedia accesa, per esempio «da 3 h». Toccando la sedia si vede il dettaglio. | M4-T3 |
| A-013 | Import del cubo: valori della carta o modifiche del proprietario del cubo? | **Deciso da Alex il 7/11/2026:** le modifiche del proprietario si ignorano. Si usano i dati di Scryfall (D-024). | M3-T1 |
| A-014 | Approvi le assunzioni di prodotto A-011…A-013 prese in M0? Le scelte tecniche D-013…D-022 e DEV-001…DEV-003 sono approvate per delega. | Sì. | M0 review |
| A-015 | Le prove manuali M0-T6-AC2 e AC3. | AC3 fatta da Claude il 7/11/2026 sul cubo di Alex, reso pubblico (D-026). AC2 (webhook Discord) resta ad Alex, con un suo server di prova, prima di M2-T4. | M2-T4 |
| A-016 | Ordine dopo M0. | M1 da sola, poi M2 e M3-T1 in parallelo. | Piano |

## Deviazioni dal design

Ogni deviazione si scrive qui prima di implementarla. Alex la approva alla review della milestone.

| Id | Data | Task | Cosa cambia | Perché | Approvata |
| --- | --- | --- | --- | --- | --- |
| DEV-001 | 2026-11-07 | M0-T3, M5-T4 | Nuovo campo `groups.webhook_status`: `ok` o `invalid`. | Il design chiede di segnare il gruppo quando il webhook risponde 404, ma il modello dati non ha un campo. | Approvata per delega (scelta tecnica) alla review di M0. |
| DEV-002 | 2026-11-07 | M0-T3, M2-T3 | Nuovo campo `group_invites.revoked_at` e endpoint `DELETE /api/groups/:id/invites/:token`. | Il design dice che un invito si può revocare, ma non ha né campo né endpoint. | Approvata per delega (scelta tecnica) alla review di M0. |
| DEV-003 | 2026-11-07 | M2-T4 | Endpoint `PUT /api/groups/:id/webhook` (piano B, URL incollato) aggiunto alla tabella delle API. | Il piano lo usa in M2-T4-AC4, il design lo cita solo nel testo. | Approvata per delega (scelta tecnica) alla review di M0. |
| DEV-004 | 2026-11-07 | M2-T1 | Nuovo endpoint `GET /api/me` (utente della sessione: id, username, nome, avatar, fuso). | Serve per verificare il logout (M2-T1-AC7) e alla web app per sapere chi è entrato. | Approvata per delega (scelta tecnica). |
