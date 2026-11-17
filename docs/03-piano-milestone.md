# Piano a milestone – v1

Questo piano divide la v1 in task piccoli e testabili. Ogni task cita le sezioni del design che deve rispettare e ha criteri di accettazione (AC) con un id univoco.

## Regole del piano

- Un task è piccolo: in genere meno di 300 righe di codice cambiate, test e fixture esclusi.
- Ogni AC ha un id, per esempio `M1-T3-AC2`. Il nome del test che lo verifica contiene l'id: `it('M1-T3-AC3: n = 2 e 14 carte danno 7 gruppi da 2', …)`.
- Un AC marcato `(manuale)` non ha un test automatico. Alex lo verifica a mano.
- «Design» indica le sezioni di `02-design-tecnico-v1.md` (o di `01-requisiti-v1.md`) da rispettare.
- «Parallelo con» indica i task che possono girare insieme, in worktree separati.
- Tutto in locale. Nessun deploy. Nessuna chiamata a servizi esterni reali nei test: si usano i fake e le fixture.
- Domande aperte: implementare l'assunzione di default scritta in `decisions.md` e tenerla facile da cambiare.
- Una deviazione dal design si scrive in `decisions.md` prima di implementarla, e va segnalata ad Alex.

## Struttura del repository

```
apps/worker        API (Hono), cron, migrazioni D1
apps/web           React + Vite, mobile first
packages/engine    motore del draft, TypeScript puro
packages/shared    tipi, schemi di validazione, parser cubeJSON
fakes/             fake Discord, fixture CubeCobra e Scryfall
scripts/           ac-coverage e utilità
docs/              requisiti, design, piano, decisioni, avanzamento
```

## Comandi (definiti in M0)

| Comando | Cosa fa |
| --- | --- |
| `npm run dev` | Avvia Worker e web in locale, con i fake |
| `npm run check` | Typecheck, lint, test unit e di integrazione, copertura degli AC |
| `npm run test:unit` | Test unit (Vitest, Node) |
| `npm run test:int` | Test di integrazione nel runtime dei Worker, con D1 locale |
| `npm run test:e2e` | Test end-to-end con Playwright, viewport telefono 390×844 |
| `npm run db:reset` | Ricrea il D1 locale e applica le migrazioni |
| `npm run ac:coverage` | Controlla che ogni AC dei task completati abbia un test |

## Dipendenze tra milestone

| Milestone | Dipende da | Può andare in parallelo con |
| --- | --- | --- |
| M0 Setup locale e harness | — | — |
| M1 Motore del draft | M0 | M2, M3-T1 |
| M2 Login e gruppi | M0 | M1, M3-T1 |
| M3 Import del cubo | M0, M2-T3 | M1 |
| M4 Draft giocabile | M1, M2, M3 | M5-T1, M7-T1 |
| M5 Notifiche | M1, M2-T4, M4-T2 | M6 |
| M6 Fine draft e mazzi | M4 | M5, M7 |
| M7 Partite e classifica | M4 | M5, M6 |
| M8 Statistiche e replay | M6, M7 | — |
| M9 Deploy | tutte | fuori ambito per ora |

---

## M0 — Setup locale e harness

### M0-T1 Scaffold del monorepo

Design: Hosting gratuito (stack). Dipende da: —. Test: unit.

- M0-T1-AC1: su un clone pulito, `npm install` e `npm run check` finiscono con codice 0. In questo task `check` esegue typecheck e lint. I task successivi aggiungono i loro passi (D-016).
- M0-T1-AC2: TypeScript è in modalità `strict` in tutti i pacchetti. Un errore di tipo fa fallire `npm run check`.
- M0-T1-AC3: ESLint e Prettier sono attivi. Un errore di lint fa fallire `npm run check`.
- M0-T1-AC4: le cartelle seguono la struttura sopra.

### M0-T2 Worker e web in locale

Design: Architettura; API dell'app. Dipende da: T1. Test: int, e2e.

- M0-T2-AC1: `GET /api/health` risponde 200 con `{"ok":true}`.
- M0-T2-AC2: `npm run dev` avvia Worker e web. La pagina web mostra lo stato di `/api/health`.
- M0-T2-AC3: il Worker serve anche la build statica del web, sulla stessa origine delle API.
- M0-T2-AC4: `test:int` (Vitest con `@cloudflare/vitest-plugin`) e `test:e2e` (Playwright, 390×844) esistono e verificano AC1–AC3. La configurazione completa resta in M0-T4 (D-016).

### M0-T3 Migrazioni D1

Design: Modello dati. Dipende da: T1. Parallelo con: T2. Test: int.

- M0-T3-AC1: la migrazione `0001` crea tutte le tabelle del design con i campi elencati.
- M0-T3-AC2: un secondo inserimento in `picks` con lo stesso `draft_id + seat_no + seat_pick_no + slot` fallisce. Lo stesso vale per `draft_id + card_idx`.
- M0-T3-AC3: gli indici del design esistono.
- M0-T3-AC4: `npm run db:reset` ricrea il D1 locale da zero.

### M0-T4 Harness di test

Design: —. Dipende da: T2, T3. Test: unit, int, e2e.

- M0-T4-AC1: `test:unit` esegue Vitest in Node per `packages/*`.
- M0-T4-AC2: `test:int` esegue Vitest nel runtime dei Worker (`@cloudflare/vitest-plugin`) con D1 locale isolato per file e migrazioni applicate. Un test d'esempio scrive e legge una riga.
- M0-T4-AC3: `test:e2e` esegue Playwright con viewport 390×844 contro `npm run dev`. Un test d'esempio apre la home.
- M0-T4-AC4: un test di integrazione fallisce se il codice chiama un host esterno reale. Le uscite di rete vanno solo ai fake.

### M0-T5 Fake dei servizi esterni

Design: Integrazione Discord; Import del cubo. Dipende da: T2. Parallelo con: T4. Test: int.

- M0-T5-AC1: con `EXTERNALS=fake`, il fake Discord risponde ad authorize, token, `/users/@me` ed Execute Webhook. Salva i messaggi ricevuti. Un endpoint locale li elenca.
- M0-T5-AC2: la fixture CubeCobra è un `cubeJSON` con almeno 540 carte nel mainboard, almeno 1 duplicato, 1 carta a due facce e 1 carta con `imgUrl`.
- M0-T5-AC3: la fixture Scryfall contiene le risposte di `/cards/collection` per tutte le carte della fixture CubeCobra, con 1 carta in `not_found`.
- M0-T5-AC4: `GET /auth/dev-login?user=<nome>` funziona solo con `ENV=local`. Con un altro valore risponde 404.
- M0-T5-AC5: il repository non contiene segreti reali. `.dev.vars.example` elenca le variabili necessarie.
- M0-T5-AC6: con `EXTERNALS=fake`, un fake Scryfall risponde a `POST /cards/collection` dalla fixture e un fake CubeCobra risponde a `GET /cube/api/cubeJSON/:id` dalla fixture (con un id che dà `404`). Il Worker e il web in `npm run dev` li usano al posto dei servizi reali (D-016).

### M0-T6 Prove tecniche

Design: Promemoria e fascia notturna; Collegare il canale del gruppo; CubeCobra. Dipende da: T4.

- M0-T6-AC1: nel runtime dei Worker, `Intl.DateTimeFormat` con `timeZone` dà l'ora locale giusta per `Europe/Rome`, `America/New_York` e `Asia/Tokyo` in date fisse, con e senza ora legale.
- M0-T6-AC2 (manuale): `docs/spikes.md` descrive come provare `webhook.incoming` con una app Discord reale e `redirect_uri` su localhost, e riporta l'esito: permessi richiesti e forma della risposta.
- M0-T6-AC3 (manuale): `docs/spikes.md` riporta la forma reale di `cubeJSON` per un cubo vero e conferma i campi usati dal design. Se la forma è diversa, aggiornare la fixture e il design.

### M0-T7 Copertura dei criteri di accettazione

Design: —. Dipende da: T4. Test: unit.

- M0-T7-AC1: `npm run ac:coverage` legge gli id degli AC da questo file e li cerca nei nomi dei test.
- M0-T7-AC2: per ogni task in stato `done` in `docs/progress.md`, un AC senza test fa fallire il comando, tranne gli AC `(manuale)`.
- M0-T7-AC3: `npm run check` esegue anche `ac:coverage`.

---

## M1 — Motore del draft

Tutto in `packages/engine`, TypeScript puro, solo test unit. Nessun accesso a D1 o alla rete.

### M1-T1 Generatore pseudo-casuale e mescolamento

Design: Motore del draft > Avvio. Dipende da: M0.

- M1-T1-AC1: con lo stesso seed, `shuffle` dà sempre la stessa permutazione.
- M1-T1-AC2: su 100 seed diversi e 540 elementi, nessuna coppia di permutazioni è uguale.
- M1-T1-AC3: `shuffle` restituisce gli stessi elementi, senza perdite né duplicati.
- M1-T1-AC4: il motore non usa `Math.random`.

### M1-T2 Pacchetti e sedie

Design: Motore del draft > Avvio. Dipende da: T1.

- M1-T2-AC1: `buildPacks(config, cardIdxs, seed)` (indici delle carte trovate, D-029) crea `players × packs_per_player` pacchetti di `pack_size` carte, tutte distinte.
- M1-T2-AC2: se il cubo non basta, restituisce un errore con il numero di carte mancanti.
- M1-T2-AC3: `assignSeats(userIds, seed)` dà a ogni giocatore un `seat_no` unico da 0 a `players − 1`, sempre uguale con lo stesso seed.
- M1-T2-AC4: con lo stesso seed, il pacchetto del round r della sedia s è sempre lo stesso.

### M1-T3 Passi di un pacchetto

Design: Motore del draft > Passi di un pacchetto. Dipende da: M0. Parallelo con: T1, T2.

- M1-T3-AC1: n = 1 e 15 carte danno 15 gruppi da 1.
- M1-T3-AC2: n = 2 e 15 carte danno l'errore `PACK_SIZE_NOT_MULTIPLE`: le carte per pacchetto devono essere un multiplo esatto di n (D-023).
- M1-T3-AC3: n = 2 e 14 carte danno 7 gruppi da 2.
- M1-T3-AC4: n = 3 e 15 carte danno 5 gruppi da 3.

### M1-T4 Replay: code, direzione e barriera

Design: Motore del draft > Round e barriera. Dipende da: T2, T3.

- M1-T4-AC1: all'inizio, ogni sedia ha in coda solo il proprio pacchetto del round 1.
- M1-T4-AC2: nei round dispari un pacchetto passa a `seat_no + 1`, nei round pari a `seat_no − 1`, modulo `players`.
- M1-T4-AC3: i pacchetti in coda escono in ordine di arrivo.
- M1-T4-AC4: una sedia che ha finito il round r non riceve pacchetti del round r + 1 finché tutti i pacchetti del round r non sono vuoti.
- M1-T4-AC5: dopo l'ultimo pick dell'ultimo round lo stato è `done`.
- M1-T4-AC6: lo stesso ingresso (configurazione, seed, pick) dà sempre lo stesso stato.

### M1-T5 Validazione del pick

Design: Motore del draft > Pick: procedura del server. Dipende da: T4.

- M1-T5-AC1: un pick valido dà il nuovo stato e le righe da scrivere, con `seat_pick_no`, `slot`, `round`, `pack_origin_seat`, `pick_no` e `card_idx`.
- M1-T5-AC2: una sedia senza pacchetto in testa dà l'errore `NO_PACK`.
- M1-T5-AC3: una carta che non è nel pacchetto in testa dà l'errore `CARD_NOT_IN_PACK`.
- M1-T5-AC4: un numero di carte diverso da `picks_per_pass` dà l'errore `WRONG_PICK_COUNT` (D-023).
- M1-T5-AC5: un `seat_pick_no` diverso da quello atteso dà l'errore `STALE_PICK`.
- M1-T5-AC6: un pick su un draft in `done` dà l'errore `DRAFT_DONE`.

### M1-T6 Viste derivate

Design: Requisiti > Interfaccia; Motore del draft > Tempi d'attesa. Dipende da: T4.

- M1-T6-AC1: `tableView` dà per ogni sedia i pacchetti in coda, le carte prese, lo stato acceso o spento e l'arrivo del pacchetto in testa.
- M1-T6-AC2: `infoBar(seat)` dà round corrente e totale, pick corrente e totale (contati in scelte, A-011), direzione, carte prese, carte rimaste nel pacchetto in mano e pacchetti in coda.
- M1-T6-AC3: l'arrivo di un pacchetto è il `created_at` del pick che lo passa. All'inizio di un round è il `created_at` dell'ultimo pick del round precedente, o `started_at` per il round 1.
- M1-T6-AC4: `tableView` non contiene nomi o indici di carte.
- M1-T6-AC5: `pool(seat)` dà le carte della sedia in ordine di pick.

### M1-T7 Eventi da notificare

Design: Integrazione Discord > Messaggi nel canale; Motore del draft > Pick. Dipende da: T6.

- ~~M1-T7-AC1: dopo un pick, `notifications(prev, next)` contiene `YOUR_TURN` per la sedia vicina solo se la sua coda passa da vuota a non vuota.~~ Superato da D-051, vedi M10-T4.
- M1-T7-AC2: il motore segnala `ROUND_STARTED` del round r+1 per la decisione che chiude il round r, e per nessun'altra (D-051).
- M1-T7-AC3: il motore segnala `DRAFT_DONE` per l'ultima decisione del draft, e per nessun'altra (D-051).
- ~~M1-T7-AC4: non contiene `YOUR_TURN` se la coda della vicina era già non vuota.~~ Superato da D-051, vedi M10-T4.

### M1-T8 Test di proprietà

Design: Motore del draft > Test del motore. Dipende da: T5, T7.

- M1-T8-AC1: 500 draft casuali (2–8 giocatori, 1–4 pacchetti, pick da 1 a 3, 5–15 carte multiple esatte del pick) giocati fino alla fine con pick validi casuali: ogni carta dei pacchetti è presa una sola volta.
- M1-T8-AC2: alla fine, ogni giocatore ha `packs_per_player × pack_size` carte.
- M1-T8-AC3: rigiocare i pick salvati dà uno stato finale identico.

---

## M2 — Login e gruppi

Tutto con il fake Discord.

### M2-T1 Sessioni e login con Discord

Design: Integrazione Discord > Login con OAuth2; Permessi e sicurezza > Regole. Dipende da: M0.

- M2-T1-AC1: `/auth/discord/login` reindirizza ad authorize con `response_type=code`, `scope=identify` e `state`, e imposta il cookie dello `state`.
- M2-T1-AC2: un callback con `state` diverso dal cookie risponde 400 e non crea la sessione.
- M2-T1-AC3: un callback con `iss` diverso da `https://discord.com` risponde 400.
- M2-T1-AC4: un callback valido crea o aggiorna l'utente e imposta il cookie di sessione `HttpOnly`, `Secure`, `SameSite=Lax`, con scadenza.
- M2-T1-AC5: lo scambio del code usa `application/x-www-form-urlencoded`.
- M2-T1-AC6: il token di Discord non è salvato in D1.
- M2-T1-AC7: `POST /auth/logout` chiude la sessione in D1 e cancella il cookie. Dopo, le API rispondono 401 (D-016).

### M2-T2 Profilo e fuso orario

Design: Modello dati (`users.timezone`). Dipende da: T1. Parallelo con: T3.

- M2-T2-AC1: `PUT /api/me` con un fuso IANA valido lo salva.
- M2-T2-AC2: un fuso non valido risponde 400.
- M2-T2-AC3: un utente nuovo ha `Europe/Rome`.
- M2-T2-AC4: senza sessione risponde 401.

### M2-T3 Gruppi, membri e inviti

Design: Requisiti > Gruppi e ruoli; API dell'app. Dipende da: T1. Parallelo con: T2.

- M2-T3-AC1: `POST /api/groups` crea il gruppo. Chi lo crea è proprietario e membro.
- M2-T3-AC2: `POST /api/groups/:id/invites` crea un token lungo con scadenza. `POST /api/invites/:token/join` aggiunge l'utente al gruppo.
- M2-T3-AC3: un token scaduto o sconosciuto risponde 404.
- M2-T3-AC4: un non membro che chiama `GET /api/groups/:id` riceve 404.
- M2-T3-AC5: entrare due volte nello stesso gruppo non crea duplicati.
- M2-T3-AC6: `DELETE /api/groups/:id/invites/:token` revoca l'invito. Dopo, il join risponde 404 (DEV-002).

### M2-T4 Collegamento del canale

Design: Integrazione Discord > Collegare il canale del gruppo, con il WARNING sul token. Dipende da: T3.

Chi collega: solo il proprietario del gruppo (D-055, M10-T5).

- M2-T4-AC1: il flusso `webhook.incoming` (fake) salva `webhook_id`, `discord_guild_id`, `discord_channel_id` e il token cifrato con AES-GCM. La chiave viene dai secret.
- M2-T4-AC2: il token in chiaro non compare in D1, nelle risposte delle API né nei log catturati dal test.
- M2-T4-AC3: dopo il collegamento, il canale riceve un messaggio di prova (visibile nel fake).
- M2-T4-AC4: piano B: `PUT /api/groups/:id/webhook` con un URL di webhook Discord valido dà lo stesso risultato. Un URL non Discord risponde 400.
- M2-T4-AC5: un nuovo collegamento sostituisce il webhook precedente.

### M2-T5 Schermate di login e gruppo

Design: Requisiti > Accesso. Dipende da: T1–T4. Test: e2e.

- M2-T5-AC1: su telefono, un utente entra (dev-login), crea un playgroup (pagina «Nuovo playgroup», D-065) e copia il link d'invito. Con D-091 (M10-T33) si arriva a «Nuovo playgroup» da «+ Crea playgroup» in home.
- M2-T5-AC2: un secondo utente apre il link, entra e si unisce al gruppo.
- M2-T5-AC3: dopo il login il browser manda il fuso orario a `PUT /api/me`.
- M2-T5-AC4: la pagina del gruppo mostra i membri e lo stato del canale: collegato o da collegare.

---

## M3 — Import del cubo

### M3-T1 Parser di cubeJSON

Design: Import del cubo > CubeCobra. Dipende da: M0. Parallelo con: M1, M2. Test: unit, in `packages/shared`.

- M3-T1-AC1: estrae l'id dai link `https://cubecobra.com/cube/list/<id>` e `https://cubecobra.com/cube/overview/<id>`, con short id o UUID.
- M3-T1-AC2: dalla fixture legge solo `cards.mainboard`, con `scryfall_id`, nome, tipo, cmc, colori, `parsed_cost` e layout.
- M3-T1-AC3: `imgUrl`, `imgBackUrl` e `details.image_normal` non sono mai usati. Le immagini vengono solo da Scryfall (D-024).
- M3-T1-AC4: un duplicato produce due righe.
- M3-T1-AC5: un JSON con forma inattesa dà un errore leggibile, senza crash.

### M3-T2 Creazione e configurazione del draft

Design: Requisiti > Configurazione del draft; API dell'app. Dipende da: M2-T3. Parallelo con: T1.

- M3-T2-AC1: `POST /api/groups/:id/drafts` crea un draft in `setup`. Chi lo crea è l'admin.
- M3-T2-AC2: `PATCH /api/drafts/:id` accetta i valori nei limiti di `decisions.md` (A-009), con `pack_size` multiplo esatto di `picks_per_pass` (D-023). Altri valori rispondono 400.
- M3-T2-AC3: la risposta dice se il cubo basta per gli iscritti (almeno 2, D-050) e, se non basta, quante carte mancano.
- M3-T2-AC4: un `PATCH` dopo l'avvio risponde 409.
- M3-T2-AC5: l'admin apre la lobby (`setup` → `lobby`) solo con il cubo importato, la configurazione valida e il cubo sufficiente per 2 giocatori (D-050).

### M3-T3 Import nel Worker

Design: Import del cubo; Modello dati. Dipende da: T1, T2.

- M3-T3-AC1: la prima chiamata con la lista compatta crea le righe in `cube_cards` senza immagini e risponde con il numero di lotti mancanti.
- M3-T3-AC2: ogni chiamata successiva completa al massimo 75 carte con Scryfall (fake), con gli header `User-Agent` e `Accept`.
- M3-T3-AC3: le carte in `not_found` sono riportate all'admin e non entrano nel draft. Il controllo «carte sufficienti» conta solo le carte trovate (D-024).
- M3-T3-AC4: una nuova sincronizzazione sostituisce la copia precedente.
- M3-T3-AC5: con il draft in `running` o `done`, l'import risponde 409.
- M3-T3-AC6: solo l'admin del draft può importare. Un altro membro riceve 403, un non membro 404.
- M3-T3-AC7: la funzione pura che trasforma un lotto da 75 carte gira in media in meno di 5 ms su 50 esecuzioni in Node. È un indicatore del limite di 10 ms di CPU (D-016).
- M3-T3-AC8: l'import usa i dati delle carte solo attraverso l'interfaccia `CardCatalog`. Scryfall è un'implementazione; un test sostituisce il catalogo con uno finto e l'import funziona uguale (D-025).

### M3-T4 Schermata di setup

Design: Import del cubo; Requisiti > Configurazione del draft. Dipende da: T1–T3. Test: e2e, con le chiamate a CubeCobra intercettate e servite dalla fixture.

- M3-T4-AC1: l'admin incolla il link e vede il progresso dell'import e il numero di carte.
- M3-T4-AC2: un cubo privato (`404` dalla fixture) mostra come renderlo «non in elenco».
- M3-T4-AC3: le carte non trovate sono elencate.
- M3-T4-AC4: il pulsante «Sincronizza» ripete l'import. Dopo l'avvio non c'è più.
- M3-T4-AC5: l'errore «carte insufficienti» mostra quante carte mancano.
- M3-T4-AC6: la configurazione si sceglie in quest'ordine: formato (pick 1 o 2, D-047), carte per pacchetto. Il numero di giocatori non si sceglie: sono gli iscritti (D-050). Per le carte per pacchetto si possono scegliere solo multipli esatti del formato (D-023) con 42–50 carte a testa in al massimo 4 pacchetti (D-048). I pacchetti per giocatore non si scelgono: si mostrano come testo («3 pacchetti · 45 carte a testa»). Cambiando formato si passa al suo default (Pick 1: 15×3, Pick 2: 14×3). Un draft nuovo parte con Pick 1, 15×3.

---

## M4 — Draft giocabile

### M4-T1 Lobby e avvio

Design: Motore del draft > Avvio; API dell'app. Dipende da: M1, M3.

- M4-T1-AC1: un membro si iscrive e si ritira prima dell'avvio. Un non membro riceve 404.
- ~~M4-T1-AC2: un avvio con iscritti diversi da `players` risponde 409 con un messaggio chiaro (assunzione A-005).~~ Superato da D-050, vedi M10-T6.
- M4-T1-AC3: un avvio valido salva il seed, assegna i `seat_no` con il motore, mette `status = running` e `started_at`.
- M4-T1-AC4: dopo l'avvio, l'import risponde 409.
- M4-T1-AC5: il messaggio «draft iniziato» arriva al webhook del gruppo (fake) con le menzioni di tutti i giocatori.

### M4-T2 API del draft

Design: Motore del draft > Pick: procedura del server; API dell'app; Permessi e sicurezza. Dipende da: T1.

- M4-T2-AC1: `GET /api/drafts/:id/pack` dà il pacchetto in testa e il `seat_pick_no` atteso. Senza pacchetto dà `{"pack":null}`.
- M4-T2-AC2: un `POST /api/drafts/:id/picks` valido scrive le righe in un solo batch e risponde con il nuovo stato della sedia.
- M4-T2-AC3: due `POST` con lo stesso `seat_pick_no` in parallelo: uno risponde 200, l'altro 409. In D1 c'è un solo pick.
- M4-T2-AC4: gli errori del motore rispondono 400 con il codice (`CARD_NOT_IN_PACK`, `WRONG_PICK_COUNT`). `STALE_PICK` risponde 409.
- M4-T2-AC5: la risposta di `GET /api/drafts/:id/table` non contiene nomi o indici di carte.
- M4-T2-AC6: nessuna API permette a un giocatore di leggere il pacchetto di un altro.
- M4-T2-AC7: un test unico chiama ogni endpoint `/api/drafts/:id/*` esistente con un utente che non è membro del gruppo e riceve sempre 404 (D-016).

### M4-T3 Tavolo ovale e barra informazioni

Design: Requisiti > Vista del tavolo; Barra informazioni. Dipende da: T2. Parallelo con: T4. Test: e2e e revisione UI.

- M4-T3-AC1: il tavolo è ovale, con una sedia per giocatore e il nome sotto ogni sedia. Con D-089 (M10-T31) il nome non c'è più sotto la sedia: si vede nel fumetto al tocco.
- M4-T3-AC2: la sedia è accesa se il giocatore ha pacchetti in coda, spenta altrimenti.
- ~~M4-T3-AC3: sotto ogni sedia accesa si vede sempre da quanto tempo il giocatore deve scegliere, per esempio «3 h» (A-012, formato di D-060: M10-T10-AC1).~~ Superato da D-080, vedi M10-T23.
- ~~M4-T3-AC4: la barra mostra pacchetto e pick in corso, direzione, carte prese, carte rimaste e pacchetti in coda.~~ Superato da D-063, vedi M10-T13.
- M4-T3-AC5: la pagina si aggiorna ogni 30 secondi e quando torna in primo piano.
- M4-T3-AC6: a 390×844 la pagina non ha scroll orizzontale.
- M4-T3-AC7: durante il draft un giocatore vede sul tavolo «Le mie carte (N)», con N = «carte prese», anche mentre aspetta un pacchetto; apre la stessa vista. Chi non gioca non lo vede. A draft finito resta «Le tue carte». A draft finito (M10-T25-AC4) non c'è la riga «Pick X di Y» e il centro dice «Il draft è finito!».
- M4-T3-AC8: il tavolo ovale ha lo sfondo del tema (D-097: legno in «Chiaro», feltro verde in «Scuro»; prima grigio antracite, D-054) con il simbolo planeswalker arancione al centro. Le scritte sul tavolo restano leggibili: contrasto almeno 4,5:1 con ogni colore dello sfondo.

### M4-T4 Schermata del pick

Design: Requisiti > Schermata del pick; Import del cubo > Immagini. Dipende da: T2. Parallelo con: T3. Test: e2e e revisione UI.

- M4-T4-AC1: toccando una carta già selezionata della vista d'insieme la si vede da sola, a tutto schermo (D-061). Da lì le carte si scorrono una alla volta, con swipe e con frecce.
- M4-T4-AC2: nella vista a carta singola la X «Chiudi la carta» (D-073, M10-T15-AC16) riporta alla griglia senza cambiare la selezione.
- M4-T4-AC3: con pick 2 si selezionano esattamente 2 carte prima di confermare, con un tocco nella griglia o con «Seleziona»; una terza prende il posto della prima (A-053). Il pulsante di conferma è disattivato con un numero sbagliato.
- M4-T4-AC4: dopo la conferma, la schermata mostra il pacchetto successivo, nella vista d'insieme e senza selezione, o lo stato «in attesa». Con M10-T9 (D-059) il pacchetto successivo si apre con «Apri il prossimo pacchetto» (M10-T9-AC25). Con D-082 (M10-T25), senza pacchetti in coda l'app va al tavolo, o alla lista se il draft è finito.
- M4-T4-AC5: una risposta 409 ricarica il pacchetto senza mostrare errori all'utente. Con D-076, se nella coda c'è un pacchetto non ancora aperto, la pagina mostra «Apri il prossimo pacchetto» (M10-T9-AC30).
- M4-T4-AC6: le immagini vengono solo da `cards.scryfall.io`, senza tagli né sovrapposizioni (D-024).
- M4-T4-AC7: nella schermata del pick un pulsante «Le mie carte (N)» mostra quante carte sono state scelte finora e le apre, ordinate per colore e costo come il pool (A-023, D-049).
- M4-T4-AC8: le carte scelte si vedono in griglia di immagini, con le stesse regole di M4-T4-AC6 (carta di testo se manca l'immagine); un interruttore passa a una lista compatta con nome e costo (con i simboli di mana, D-071, M10-T17-AC3) e ritorno. A 390×844 nessuno scroll orizzontale.
- M4-T4-AC9: chiudendo le carte scelte (la X «Chiudi le mie carte» o Esc, D-073) si torna alla stessa vista (d'insieme o carta singola), con la stessa carta e la stessa selezione. Nessun pick inviato.
- M4-T4-AC10: la schermata del pick si apre sempre sulla vista d'insieme: tutte le carte del pacchetto in griglia, nessuna selezione. Vale anche per il pacchetto successivo e dopo una risposta 409 (D-053). Con D-076 il pacchetto successivo si mostra dopo il tocco su «Apri il prossimo pacchetto» (M10-T9-AC30).
- M4-T4-AC11: dopo «Seleziona» si torna subito alla vista d'insieme; lo stesso dopo «Deseleziona», che toglie la selezione (D-053, D-061).
- M4-T4-AC12: nella vista d'insieme la carta selezionata ha un contorno dello stesso viola di oggi (`--color-primary`), con qualche pixel di spazio bianco tra carta e contorno. Le carte non selezionate non hanno contorno. Con pick 2 i contorni di due carte vicine non si toccano (D-053).
- M4-T4-AC13: «Conferma» resta visibile in basso in entrambe le viste. A 390×844, con un pacchetto da 16 carte, è nello schermo e non coperto in cima alla griglia, in fondo alla griglia e nella vista a carta singola. Nella vista a carta singola anche «Seleziona» e la X «Chiudi la carta» non sono coperti. Nessuno scroll orizzontale (D-053).

### M4-T5 Draft completo end-to-end

Design: tutto il flusso del draft. Dipende da: T3, T4. Test: e2e.

- M4-T5-AC1: 3 utenti (dev-login) completano un draft con pick 1 e 2 pacchetti da 5 carte.
- M4-T5-AC2: 3 utenti completano un draft con pick 2 e 2 pacchetti da 6 carte. Ogni pick è da 2 carte.
- M4-T5-AC3: alla fine lo stato è `done` e ogni giocatore ha `packs_per_player × pack_size` carte (10 con pick 1, 12 con pick 2).

### M4-T6 Schermata della lobby

Design: Motore del draft > Avvio; API dell'app. Dipende da: M4-T1, M3-T4. Test: e2e e revisione UI. Aggiunto il 8/11/2026 (D-039).

- M4-T6-AC1: un membro vede chi si è iscritto e si iscrive e si ritira con un pulsante.
- ~~M4-T6-AC2: l'admin avvia quando gli iscritti sono `players`. Con iscritti diversi vede un messaggio chiaro (A-005).~~ Superato da D-050, vedi M10-T6.
- M4-T6-AC3: dopo l'avvio la pagina mostra il draft iniziato, senza configurazione né «Sincronizza».

---

## M5 — Notifiche

### M5-T1 Costruzione dei messaggi

Design: Integrazione Discord > Messaggi nel canale; Promemoria e fascia notturna. Dipende da: M1-T7. Parallelo con: M4. Test: unit.

- M5-T1-AC1: ogni tipo di messaggio (inizio, pick completato, promemoria, nuovo round, fine; D-051) ha `content` di massimo 2000 caratteri, il link al draft e `allowed_mentions.users` con solo gli utenti menzionati.
- M5-T1-AC2: un nome di draft che contiene `@everyone` o `<@123>` non produce menzioni in più.
- ~~M5-T1-AC3: se il giocatore menzionato è tra le 00:00 e le 07:59 nel suo fuso, il messaggio «tocca a te» ha `flags = 4096` (assunzione A-001).~~ Superato da D-051, vedi M10-T4.

### M5-T2 Notifiche sugli eventi del draft

Design: Motore del draft > Pick: procedura del server, passi 6 e 7. Dipende da: T1, M4-T2.

- ~~M5-T2-AC1: un pick che riempie una coda vuota manda «tocca a te» alla sedia vicina (fake).~~ Superato da D-051, vedi M10-T4.
- ~~M5-T2-AC2: un pick verso una coda già piena non manda messaggi.~~ Superato da D-051, vedi M10-T4.
- M5-T2-AC3: la fine di un round manda «nuovo round». La fine del draft manda «draft finito».
- M5-T2-AC4: un errore del webhook non annulla il pick. Il pick resta salvato e l'errore è registrato.

### M5-T3 Promemoria con il cron

Design: Integrazione Discord > Promemoria e fascia notturna. Dipende da: T1. Test: int, con orologio iniettato.

- M5-T3-AC1: una sedia in attesa da 3 h 59 min non riceve promemoria. Da 4 h lo riceve.
- M5-T3-AC2: dopo un promemoria, il successivo arriva solo dopo altre 4 ore.
- M5-T3-AC3: un giocatore a Roma con scadenza alle 02:00 locali non riceve promemoria fino al cron delle 08:00 locali.
- M5-T3-AC4: in un draft con giocatori in fusi diversi, ognuno segue il proprio fuso.
- M5-T3-AC5: il cron manda un solo messaggio per draft, con tutte le menzioni dovute.
- M5-T3-AC6: un draft che non è in `running` non riceve promemoria.
- M5-T3-AC7: le 4 ore contano anche dall'ultima scelta della sedia (A-027): chi ha appena scelto non riceve promemoria per le 4 ore successive, anche se il pacchetto successivo era in coda da prima.

### M5-T4 Errori del webhook

Design: Integrazione Discord > Rate limit. Dipende da: T1.

- M5-T4-AC1: una risposta 429 fa ripetere la chiamata dopo `retry_after`, al massimo 3 volte.
- M5-T4-AC2: una risposta 404 segna il canale del gruppo come non valido. Dopo, nessuna chiamata parte verso quel webhook.
- M5-T4-AC3 (e2e): la pagina del gruppo mostra «canale da ricollegare».

---

## M6 — Fine draft e mazzi

### M6-T1 Pool ed export

Design: API dell'app (`/pool`); Requisiti > Fine del draft. Dipende da: M4.

- M6-T1-AC1: `GET /api/drafts/:id/pool` dà le carte del giocatore. `pool.txt` dà una riga per carta nel formato `1 Nome carta` (assunzione A-006).
- M6-T1-AC2: durante il draft dà il pool parziale.
- M6-T1-AC3: durante il draft `/pool` restituisce solo le carte della sedia di chi chiama, anche per un admin che gioca; mai una carta scelta da un'altra sedia (Permessi, D-049).

### M6-T2 Liste per l'admin

Design: Permessi e sicurezza > Chi vede cosa. Dipende da: T1.

- M6-T2-AC1: admin che gioca, draft in `running`: `/pools` risponde 403.
- M6-T2-AC2: admin che gioca, draft in `done`: `/pools` risponde 200 con le liste di tutti.
- M6-T2-AC3: admin che non gioca: `/pools` risponde 200 anche durante il draft.
- M6-T2-AC4: un giocatore che non è admin riceve 403.

### M6-T3 Mazzi

Design: Mazzi, partite e classifica > Mazzi. Dipende da: T1.

- M6-T3-AC1: `PUT /api/drafts/:id/deck` salva main, side e terre base. Una carta fuori dal proprio pool risponde 400.
- M6-T3-AC2: un secondo `PUT` sostituisce il mazzo.
- M6-T3-AC3: il mazzo si salva solo con il draft in `done`.

### M6-T4 Schermate di fine draft

Design: Requisiti > Fine del draft. Dipende da: T1–T3. Test: e2e.

- M6-T4-AC1: il giocatore vede il pool ordinato per colore e costo e lo copia in testo.
- M6-T4-AC2: il giocatore costruisce il mazzo (main, side, terre base) dal telefono.
- M6-T4-AC3: l'admin scarica le liste di tutti in un file di testo.

---

## M7 — Partite e classifica

### M7-T1 Abbinamenti tutti contro tutti

Design: Mazzi, partite e classifica > Partite. Dipende da: M0. Parallelo con: M4, M5, M6. Test: unit.

- M7-T1-AC1: con n pari ci sono n × (n − 1) / 2 partite e ogni coppia gioca una sola volta.
- M7-T1-AC2: con n dispari vale lo stesso, con un riposo per turno.
- M7-T1-AC3: in ogni coppia il primo giocatore è `home`.
- M7-T1-AC4 (int): alla fine del draft il server crea le partite una sola volta, anche se l'evento arriva due volte.

### M7-T2 Risultati

Design: Mazzi, partite e classifica > Risultati. Dipende da: T1, M4.

- M7-T2-AC1: un giocatore della partita inserisce il risultato e la partita passa a `reported`.
- M7-T2-AC2: un secondo inserimento risponde 409 con il risultato salvato (assunzione A-002).
- M7-T2-AC3: un giocatore che non è nella partita riceve 403.
- M7-T2-AC4: l'admin cambia un risultato. Il server salva il nuovo risultato e `edited_by_admin_at`.
- M7-T2-AC5: «non giocato» mette `not_played`. La partita non conta in classifica.
- M7-T2-AC6: un risultato non valido risponde 400 (per esempio game negative, o più di 3 game in una partita al meglio di 3, assunzione A-003).

### M7-T3 Classifica

Design: Mazzi, partite e classifica > Classifica del draft. Dipende da: T2. Test: unit e int.

- M7-T3-AC1: vittoria 3 punti, pareggio 1, sconfitta 0.
- M7-T3-AC2: a parità di punti, l'ordine segue la percentuale di game vinte (vinte ÷ giocate, patte incluse).
- M7-T3-AC3: le partite `pending` e `not_played` non contano.
- M7-T3-AC4: a parità di punti e % game vinte tra esattamente due giocatori vale lo scontro diretto, se la loro partita ha un vincitore; altrimenti il rank resta condiviso (A-025).

### M7-T4 Schermate di partite e classifica

Design: Requisiti > Partite e risultati; Classifica. Dipende da: T2, T3. Test: e2e.

- M7-T4-AC1: ogni giocatore vede le sue partite e inserisce un risultato dal telefono.
- M7-T4-AC2: la classifica si aggiorna dopo un risultato.
- M7-T4-AC3: l'admin modifica un risultato.

---

## M8 — Statistiche e replay

### M8-T1 Query delle statistiche

Design: Statistiche. Dipende da: M6, M7. Test: int, su un dataset fisso di 2 draft di prova.

- M8-T1-AC1: posizione media di pick per `oracle_id`, uguale al valore atteso del dataset.
- M8-T1-AC2: carte prese più spesso come primo pick.
- M8-T1-AC3: colori dei mazzi di ogni giocatore.
- M8-T1-AC4: record e percentuale di game vinte di ogni giocatore.
- M8-T1-AC5: percentuale di vittorie per coppia di colori.
- M8-T1-AC6: percentuale di vittorie delle carte giocate nel main.
- M8-T1-AC7: le partite `not_played` e i draft non in `done` sono esclusi.

### M8-T2 Replay

Design: Statistiche (replay); Permessi. Dipende da: M1, M4.

- M8-T2-AC1: `/replay` risponde solo con il draft in `done`. Altrimenti risponde 409. Con D-086 (M10-T29) il replay di tutte le sedie arriva a torneo finito; prima il giocatore riceve solo i propri pick.
- M8-T2-AC2: il replay ricostruisce ogni pick in ordine e coincide con lo stato finale.

### M8-T3 Schermate di statistiche e replay

Test: e2e. Dipende da: T1, T2.

- M8-T3-AC1: la pagina delle statistiche del gruppo si legge bene a 390×844.
- M8-T3-AC2: il replay va avanti e indietro pick per pick.

---

## M9 — Deploy (fuori ambito per ora)

Solo quando Alex lo chiede: account Cloudflare, `wrangler deploy`, app Discord reale, secret di produzione, dominio `*.workers.dev`, prova reale di `webhook.incoming`.

## M10 — Rifiniture dopo il primo uso

Decisioni di Alex dell'8 novembre 2026, dopo la prova con Discord vero e il primo deploy.

### M10-T1 Home con i draft in corso

Design: D-052, API dell'app (DEV-011), Permessi. Dipende da: M2-T5, M4-T2, M6-T3. Parallelo con: D-053. Test: unit, int, e2e.

- M10-T1-AC1: `GET /api/me/drafts` elenca solo i draft del chiamante: `running` con la sua sedia, `lobby` dove è iscritto, `done` senza mazzo finiti da meno di 14 giorni (A-038). Senza sessione 401.
- M10-T1-AC2: per un draft `running`, `packs` è uguale a `packsInQueue` della sedia del chiamante in `GET /table`.
- M10-T1-AC3: con la coda vuota, `from` è chi ha il pacchetto più vicino che arriverà al chiamante; `null` se nessun pacchetto del round può arrivare (A-039).
- M10-T1-AC4: la risposta non contiene carte, indici di carte né dati di altre sedie, tranne il nome di chi ha il pacchetto.
- M10-T1-AC5: le righe lette restano limitate: nessuna scansione di `picks`, `cube_cards` o `draft_players` (DEV-010).
- M10-T1-AC6: `seatProgress` del motore dà gli stessi risultati di replay più vista del tavolo su draft casuali.
- M10-T1-AC7: la home mostra i draft dell'utente sopra i gruppi, con lo stato: «Tocca a te: N pacchetti» con «Scegli» verso il pick, «In attesa di …» verso il tavolo, «Costruisci il mazzo» verso il mazzo. A 390×844 nessuno scroll orizzontale.
- M10-T1-AC8: la home si aggiorna quando torna in primo piano.

### M10-T2 Menu

Design: D-052. Dipende da: M10-T1. Test: e2e.

- ~~M10-T2-AC1: in ogni pagina il pulsante ☰ «Menu» apre un menu a destra accessibile (dialog: Esc, la X «Chiudi il menu» e un tocco sullo sfondo lo chiudono, il focus torna su ☰). Il contenuto è in M10-T15-AC1 (D-066). Ogni elemento toccabile è alto almeno 44 px.~~ Superato da D-091, vedi M10-T33.
- ~~M10-T2-AC2: il menu mostra il fuso salvato e «Usa il fuso di questo telefono» lo aggiorna (A-040).~~ Superato da D-066: il fuso è nella pagina «Impostazioni», vedi M10-T15-AC8.
- ~~M10-T2-AC3: «Esci» nel menu chiude la sessione.~~ Superato da D-091, vedi M10-T33.

### M10-T3 Menu con draft in corso e azioni dei gruppi

Design: D-056. Dipende da: M10-T1, M10-T2. Test: e2e.

- ~~M10-T3-AC1: il menu mostra in alto «Draft in corso» con i draft di `GET /api/me/drafts`, ognuno con nome e stato come in home. Un tocco porta al pick se tocca all'utente, altrimenti al tavolo (lobby e in attesa) o al mazzo (finito). Senza draft la sezione non c'è.~~ Superato da D-091, vedi M10-T33.
- ~~M10-T3-AC2: per ogni gruppo il menu ha il nome (verso la pagina del gruppo), «Nuovo draft», «Invita amici» e «Statistiche».~~ Superato da D-066/D-065, vedi M10-T15.
- ~~M10-T3-AC3: «Nuovo draft» nel menu crea un draft nel gruppo e apre la sua pagina, con il menu chiuso.~~ Superato da D-066/D-065, vedi M10-T15.
- ~~M10-T3-AC4: «Invita amici» nel menu crea un link d'invito del gruppo e lo passa alla condivisione del telefono (`navigator.share`). Dove la condivisione non c'è, copia il link e lo dice («Link copiato»). Un errore resta visibile nel menu.~~ Superato da D-066/D-065, vedi M10-T15.
- ~~M10-T3-AC5: «Crea gruppo» nel menu apre, dentro il menu, il modulo «Nome del gruppo» (D-062, dettagli in M10-T12).~~ Superato da D-066/D-065, vedi M10-T15.
- ~~M10-T3-AC6: a 390×844 nessuno scroll orizzontale nel menu; ogni elemento toccabile è alto almeno 44 px; il menu si chiude con Esc e «Chiudi» come prima (M10-T2-AC1).~~ Superato da D-066/D-065, vedi M10-T15.

### M10-T4 Notifiche a giri

Design: D-051 (sostituisce D-034), Messaggi nel canale, Promemoria e fascia notturna, Pick: procedura del server (passi 6 e 7); A-001, A-027, A-036, A-042, A-043, A-044, D-044. Dipende da: M1-T7, M4-T1, M5-T1, M5-T2, M5-T3, M5-T4. Test: unit, int.

D = carte per pacchetto / formato: le decisioni di una sedia in un round. Il pick k del round r di una sedia è la sua decisione numero (r−1)·D + k.

- M10-T4-AC1: l'avvio manda un solo messaggio «draft iniziato». Menziona tutti i giocatori seduti e nessun altro.
- M10-T4-AC2: il motore segnala che tutte le sedie hanno fatto il pick k del round r quando ogni sedia ha almeno (r−1)·D + k decisioni. Con Pick 2, k conta le decisioni, non le carte. Il risultato coincide con il replay su draft casuali.
- M10-T4-AC3: la decisione che completa il pick k del round, con k < D, manda un solo messaggio «Tutti hanno scelto il pick k! Via al pick k+1», con il round (A-043). Il messaggio menziona tutti i giocatori. Le altre decisioni non mandano niente.
- M10-T4-AC4: la decisione che chiude un round manda solo il messaggio del nuovo round (A-044), con tutte le menzioni. Nessun messaggio del pick.
- M10-T4-AC5: l'ultima decisione del draft manda solo «draft finito», senza menzioni (A-036). Nessun messaggio del pick né del round.
- M10-T4-AC6: non c'è più il «tocca a te» del singolo giocatore. Un pick che riempie la coda vuota della vicina, senza completare il pick del round, non manda niente.
- M10-T4-AC7: un messaggio del draft (inizio, pick, round, fine) parte silenzioso (`flags = 4096`) se per almeno un giocatore del draft sono le 00:00–07:59 locali (A-001, A-042). Se è giorno per tutti, il messaggio non è silenzioso.
- M10-T4-AC8: ogni messaggio ha `allowed_mentions` esplicito: `parse: []` e `users` con esattamente gli utenti menzionati. Un nome di draft con `@everyone` o `<@123>` non aggiunge menzioni. Con 8 giocatori e un nome di 300 caratteri, `content` resta entro 2000 caratteri.
- M10-T4-AC9: ogni messaggio del pick o del round parte una volta sola. Con due pick paralleli che completano lo stesso pick parte un solo messaggio. Un doppio tocco (409) non ne manda altri. In un draft intero ci sono esattamente `pacchetti × (D−1)` messaggi del pick, `pacchetti − 1` del round e un «draft finito».
- M10-T4-AC10: i promemoria menzionano solo i ritardatari: le sedie con un pacchetto in mano che aspettano da almeno 4 ore (A-027). Mai chi aspetta il vicino, mai di notte.
- M10-T4-AC11: dopo un pick, le notifiche leggono da D1 solo il canale del gruppo; se il canale funziona, anche `seat_no` e `seat_pick_no` dei pick; i giocatori solo se parte un messaggio. Mai `cube_cards`.

### M10-T5 Solo il proprietario collega il canale

Design: D-055; Integrazione Discord > Collegare il canale del gruppo, con il WARNING sul token; API dell'app; Permessi e sicurezza; D-035, D-044, DEV-012. Dipende da: M2-T4 (codice, df6331d), M2-T5. Test: int, e2e.

- M10-T5-AC1: `GET /auth/discord/webhook?group=:id` chiamato da un membro che non è il proprietario risponde 403 `forbidden`. Non reindirizza a Discord e non imposta il cookie del collegamento. Un non membro riceve ancora 404, senza sessione 401.
- M10-T5-AC2: il proprietario avvia il flusso `webhook.incoming` e un membro lo completa con la propria sessione: la callback risponde 403 `forbidden`. Il code non viene scambiato e il gruppo non cambia.
- M10-T5-AC3: il flusso è legato all'utente che l'ha avviato (DEV-012). Se lo completa un altro utente, anche se nel frattempo è diventato proprietario, la risposta è 400 `invalid_state`. Nessuno scambio del code e nessuna scrittura.
- M10-T5-AC4: piano B. `PUT /api/groups/:id/webhook` chiamato da un membro non proprietario risponde 403 `forbidden`, anche con un URL valido. Nessuna chiamata a Discord e il gruppo non cambia. Un non membro riceve 404. Il proprietario ottiene lo stesso risultato di prima.
- M10-T5-AC5: `GET /api/groups/:id` dà a ogni membro `channel` con `linked`, `status`, `guildId` e `channelId`. I due id sono `null` se il canale non è collegato o se Discord non li ha dati. Né la risposta né altre API contengono l'id o il token del webhook.
- M10-T5-AC6: il proprietario vede il pannello «Canale Discord» come oggi: «Collega canale» o «Cambia canale», la nota sul permesso e il piano B.
- M10-T5-AC7: con il canale collegato e gli id noti, ogni membro, proprietario compreso, vede il link «Apri il canale su Discord» verso `https://discord.com/channels/<guild_id>/<channel_id>`. Un membro non proprietario vede anche lo stato e la nota «Solo il proprietario del playgroup può cambiare il canale.», e non vede «Collega canale», «Cambia canale», il piano B né la nota sul permesso «Gestisci webhook». (testo con «playgroup» da D-069)
- M10-T5-AC8: se `guildId` o `channelId` mancano o non sono numerici, il link non c'è e resta lo stato.
- M10-T5-AC9: senza canale, il membro non proprietario vede «Da collegare» e «Nessun canale collegato: chiedi al proprietario del playgroup di collegarlo.» Con il canale non valido vede «Da ricollegare» e un avviso che finisce con «Chiedi al proprietario di ricollegarlo.» (testo con «playgroup» da D-069)
- M10-T5-AC10: a 390×844 nessuno scroll orizzontale. Il link è alto almeno 44 px. La pagina del membro non contiene `/api/webhooks/` né il token.

### M10-T6 Giocatori = iscritti

Design: D-050; Requisiti > Configurazione del draft; Motore del draft > Avvio; API dell'app; A-005, A-009, A-019, A-020, A-046, A-047, D-023, D-039, D-048, DEV-013. Dipende da: M3-T2, M3-T4, M4-T1, M4-T6. Test: unit, int, e2e.

- M10-T6-AC1: la configurazione non ha più «Giocatori». Restano, in quest'ordine, «Formato» e «Carte per pacchetto», poi il testo «3 pacchetti · 45 carte a testa». Le scelte seguono D-023 e D-048 come prima.
- M10-T6-AC2: un `PATCH /api/drafts/:id` con `players` risponde 400 `invalid_request` e non cambia niente, anche con altri campi validi. Gli altri campi funzionano come prima (A-009).
- M10-T6-AC3: un draft nuovo parte con Pick 1, 15×3 e l'admin che gioca (A-019). Fino all'avvio la risposta ha `config.players = null`.
- M10-T6-AC4: all'avvio `drafts.players` diventa il numero di iscritti. Ogni iscritto ha una sedia da 0 a N−1. L'admin ha una sedia solo se si è iscritto, e `admin_plays` dice lo stesso (A-020).
- M10-T6-AC5: un avvio con meno di 2 iscritti risponde 409 `wrong_player_count` con `joined`, `min: 2` e `max: 8`. Il draft resta in lobby, senza seed né sedie. Vale lo stesso con più di 8 righe in `draft_players`, seminate in D1.
- M10-T6-AC6: l'iscrizione del nono giocatore risponde 409 `draft_full` e non scrive niente (A-046). Chi è già iscritto può ripetere l'iscrizione (200). Con due iscrizioni in parallelo per l'ottavo posto, ne passa una sola.
- M10-T6-AC7: l'avvio ricontrolla il cubo con il numero vero di iscritti: servono N × pacchetti × carte per pacchetto carte trovate. Se non bastano: 409 `cube_too_small` con `players`, `required`, `available` e `missing`, e niente cambia. Ordine dei controlli: cubo importato, numero di iscritti, carte sufficienti (DEV-013).
- M10-T6-AC8: «Apri iscrizioni» (`setup` → `lobby`) richiede il cubo importato e sufficiente per 2 giocatori (A-047). Altrimenti 409 `cube_too_small` con `players: 2`.
- M10-T6-AC9: `GET /api/drafts/:id` dà `cubeCheck`, calcolato prima dell'avvio sul numero di iscritti con un minimo di 2 e dopo l'avvio su `drafts.players`, e `maxPlayers`: per quanti giocatori basta il cubo, da 0 a 8.
- M10-T6-AC10: la schermata di configurazione dice se il cubo basta per gli iscritti di ora (in setup: per 2) e, se non basta, quante carte mancano. Se il cubo non basta per 8, avvisa: «Il cubo basta fino a K giocatori: con 8 mancano M carte.»
- M10-T6-AC11: la lobby mostra «N iscritti (min 2, max 8)». «Avvia draft» è attivo solo con 2–8 iscritti e il cubo sufficiente per loro; altrimenti è disattivato e dice perché: «Servono almeno 2 iscritti.» oppure «Con N iscritti mancano M carte nel cubo.» Con 8 iscritti, chi non è iscritto vede «Partecipa» disattivato e «Il draft è al completo.»
- M10-T6-AC12: le carte a testa (D-048) non dipendono dagli iscritti. Con 2 e con 8 iscritti, formato, carte per pacchetto e «3 pacchetti · 45 carte a testa» sono gli stessi. Un iscritto in più cambia solo il controllo del cubo.
- M10-T6-AC13: un draft già in `setup` o `lobby` con `players` salvato, per esempio 6, segue le regole nuove: accetta fino a 8 iscritti e parte con 3; dopo l'avvio `drafts.players` vale 3. I draft `running` e `done` non cambiano. Nessuna migrazione.
- M10-T6-AC14: un draft con 2 iscritti parte e si gioca fino alla fine via API. Il tavolo ha 2 sedie e ogni giocatore finisce con pacchetti × carte per pacchetto carte.
- M10-T6-AC15: a 390×844 nessuno scroll orizzontale in configurazione e lobby.

### M10-T7 I miei cubi

Design: D-057, A-048, A-052; Import del cubo (CubeCobra, Scryfall); Modello dati; API dell'app; Permessi e sicurezza; Motore del draft > Avvio; D-024, D-025, D-036, D-037, D-039, D-050, DEV-014. Dipende da: M3-T3, M3-T4, M4-T1, M4-T6, M10-T3, M10-T6. Test: unit, int, e2e. Si fa in tre parti: M10-T7a (API della libreria, AC1–AC8), M10-T7b (pagina e menu, AC9–AC15), M10-T7c (scelta del cubo nel draft, AC16–AC26). Gli AC restano `M10-T7-ACn`; il task è `done` dopo la parte c.

Parte a: API della libreria

- M10-T7-AC1: `POST /api/cubes` con `{cubecobraId, cubeName, cards}` (al massimo 1000 carte) crea un cubo dell'utente senza dati del catalogo. Risponde 201 con `cube` e `{status: "pending", batchesLeft, foundCards: 0, notFound: []}`. Nessun gruppo e nessun draft cambia.
- M10-T7-AC2: `POST /api/cubes/:id/import` con `{}` completa al massimo 75 carte con una sola richiesta al catalogo (fake), con `User-Agent` e `Accept`. Le carte non trovate, o senza immagine `normal` su `cards.scryfall.io`, si cancellano e sono nella risposta di quella chiamata. All'ultima chiamata il cubo salva `synced_at` e il numero di carte trovate. Se il catalogo fallisce: 502 `catalog_unavailable` e niente cambia. Su un cubo già completo `{}` risponde `done` senza chiamare il catalogo.
- M10-T7-AC3: «Aggiorna»: un nuovo `POST /api/cubes` dello stesso utente con lo stesso `cubecobraId` sostituisce le carte dello stesso cubo (stesso id, nessun cubo nuovo), aggiorna il nome e azzera `synced_at` fino alla fine dell'import. Lo stesso `cubecobraId` di un altro utente crea un cubo separato.
- M10-T7-AC4: `GET /api/cubes` dà solo i cubi del chiamante: `id`, `name`, `cubecobraId`, `cardCount` (carte trovate), `syncedAt` (`null` se l'import non è finito), dal più recente. Non legge le carte: con 2 cubi da 540 carte, `rows_read` resta sotto 20.
- M10-T7-AC5: `DELETE /api/cubes/:id` cancella il cubo e le sue carte in un solo batch e risponde 204. I draft che lo hanno copiato non cambiano, in nessuno stato: stesse righe in `drafts` e `cube_cards` (A-048).
- M10-T7-AC6: con il cubo di un altro utente, o inesistente, `POST /api/cubes/:id/import`, `DELETE /api/cubes/:id` e `PUT /api/drafts/:id/cube` rispondono 404 `not_found` e niente cambia. Senza sessione: 401. Nessuna risposta contiene cubi o carte di altri utenti.
- M10-T7-AC7: un corpo non valido risponde 400 `invalid_request` (più di 1000 carte, id non valido, chiavi in più). Il cubo nuovo oltre il 50° dell'utente risponde 409 `cube_limit`; l'aggiornamento di un cubo già salvato passa sempre.
- M10-T7-AC8: l'import della libreria legge i dati delle carte solo attraverso `CardCatalog` (D-025). Il controllo statico copre anche i moduli nuovi. Con un catalogo finto l'import funziona uguale.

Parte b: pagina e menu

- M10-T7-AC9: il menu ☰ ha «I miei cubi» verso `/cubi`, dopo «Crea playgroup» e prima di «Impostazioni», come riga uguale alle altre (M10-T15-AC3). Sulla pagina ha `aria-current="page"`. È alto almeno 44 px.
- M10-T7-AC10: «I miei cubi» elenca i cubi dell'utente: nome, «N carte» e «Aggiornato il …». Senza cubi mostra «Nessun cubo salvato» e il modulo d'import già aperto. Un cubo con l'import non finito mostra «Import non finito» e «Aggiorna».
- M10-T7-AC11: l'utente incolla il link CubeCobra e tocca «Importa». Vede `<progress aria-label="Import del cubo">` e «Lotto x di y», poi il cubo in lista con 539 carte. Tra due chiamate passano almeno 100 ms. Il browser chiama cubeJSON (fake) una sola volta.
- M10-T7-AC12: un cubo privato (404) mostra come renderlo «non in elenco». Le carte non trovate sono elencate e restano dopo un ricaricamento (`localStorage` per cubo).
- M10-T7-AC13: «Aggiorna» riscarica il cubo da CubeCobra e ripete l'import sullo stesso cubo, con il progresso. Alla fine la data cambia.
- M10-T7-AC14: «Rimuovi» chiede conferma nella riga: «Rimuovere <nome>? I draft che lo usano non cambiano.», con «Rimuovi» e «Annulla». «Annulla» non chiama l'API. Dopo la conferma il cubo sparisce dalla lista.
- M10-T7-AC15: un altro utente non vede nella sua pagina i cubi del primo.

Parte c: scelta del cubo nel draft

- M10-T7-AC16: `PUT /api/drafts/:id/cube` con `{cubeId}`, chiamato dall'admin in setup o lobby, copia le carte del cubo salvato in `cube_cards` con un solo batch: `UPDATE drafts` (`cubecobra_id`, `cube_name`, `cube_synced_at`), `DELETE` della copia vecchia, `INSERT … SELECT` dalla libreria, con gli stessi `card_idx` e gli stessi dati. Risponde 200 con la vista del draft; `cube.cardCount` vale le carte del cubo.
- M10-T7-AC17: la scelta non chiama CubeCobra né il catalogo: zero chiamate esterne e zero lookup.
- M10-T7-AC18: ordine dei controlli: membro (404), admin (403), avviato (409 `draft_started`), corpo (400), cubo del chiamante (404 `not_found`), cubo con import finito (409 `cube_not_ready`). In ogni caso di errore niente cambia. L'admin non può usare il cubo di un altro membro, anche dello stesso gruppo.
- M10-T7-AC19: dopo ogni copia `cube_synced_at` vale l'ora della copia ed è sempre maggiore del valore di prima, anche con due copie nello stesso millisecondo. Se una copia arriva tra la lettura dell'avvio e il suo batch, l'avvio risponde 409 `draft_changed` e il draft resta in lobby con le carte nuove. Se l'avvio è già fatto, la copia risponde 409 `draft_started` e `cube_cards` non cambia.
- M10-T7-AC20: aggiornare o rimuovere un cubo salvato non cambia i draft che lo hanno copiato (A-048). In setup e lobby, scegliere di nuovo lo stesso cubo copia le carte aggiornate. Con il draft `running` o `done` la scelta risponde 409 e niente cambia.
- M10-T7-AC21: copiare N carte sopra una copia vecchia di M carte è un batch di 3 istruzioni, con `rows_read` ≤ N + 10 e `rows_written` ≤ 4 × (N + M) + 10. Il piano delle query non fa `SCAN` di `cube_cards` né di `cube_library_cards`. La pagina del draft non rilegge `/api/cubes` a ogni aggiornamento automatico.
- M10-T7-AC22: in setup e lobby la sezione «Cubo» dell'admin elenca i suoi cubi pronti (nome, carte, «Aggiornato il …»), ognuno con «Usa questo cubo». Dopo la scelta il draft mostra nome, carte e «Copiato il …», e il cubo in uso ha l'etichetta «In uso». Nessuna chiamata a CubeCobra né a `/import`.
- M10-T7-AC23: dalla stessa sezione, «Importa un cubo nuovo» apre il modulo del link con il progresso, come in AC11. Quando l'import finisce, il cubo entra in «I miei cubi» e diventa il cubo del draft. Con la lista vuota il modulo è già aperto.
- M10-T7-AC24: se il cubo salvato è stato aggiornato dopo la copia, l'admin vede «Il cubo è stato aggiornato dopo la copia» e «Usa le carte aggiornate». Se il cubo è stato rimosso dalla lista, il draft mostra ancora nome e «Copiato il …» e resta giocabile.
- M10-T7-AC25: i draft importati direttamente (M3-T3) si vedono e partono come prima. In setup e lobby l'admin vede il cubo attuale come «Importato direttamente» e può sceglierne uno dei suoi, anche se l'import diretto non è finito. Dopo l'avvio non c'è nessuna scelta del cubo. Chi non è admin non vede la scelta.
- M10-T7-AC26: a 390×844 non c'è scroll orizzontale in «I miei cubi», nella sezione «Cubo» del draft e nel menu. Ogni elemento toccabile è alto almeno 44 px. I nomi lunghi vanno a capo.


### M10-T8 Messaggio «iscrizioni aperte»

Design: D-058; Integrazione Discord > Messaggi nel canale, Promemoria e fascia notturna (Notte), Rate limit; A-001, A-042, A-049, A-050, A-051, D-044, M5-T4. Dipende da: M2-T4, M5-T4, M10-T4, M10-T6. Test: unit, int.

- M10-T8-AC1: quando l'admin apre le iscrizioni (`PATCH /api/drafts/:id` con `status: "lobby"` su un draft in `setup`), il canale del gruppo riceve un solo messaggio: «Iscrizioni aperte per il draft **X**: partecipa!», con il nome del cubo reso innocuo e il link `<APP_BASE_URL>/d/<id>`.
- M10-T8-AC2: il messaggio menziona tutti i membri del gruppo tranne l'admin, e nessun altro (A-049). `allowed_mentions` è esplicito: `parse: []` e `users` uguale agli utenti menzionati. In un gruppo con il solo admin il messaggio parte senza menzioni, con `users: []` (A-051).
- M10-T8-AC3: un nome di cubo con `@everyone`, `<@123>` o `[x](https://…)` non aggiunge menzioni né link. Con un nome di 300 caratteri e 50 menzioni da 20 cifre, `content` resta entro 2000 caratteri. Con più di 50 membri il messaggio menziona solo i primi 50 per data d'ingresso nel gruppo (A-050).
- M10-T8-AC4: il messaggio parte silenzioso (`flags = 4096`) se per almeno un membro menzionato sono le 00:00–07:59 locali (A-049, A-042). Se è giorno per tutti i menzionati non è silenzioso. Il fuso dell'admin non conta.
- M10-T8-AC5: il messaggio parte una volta sola per draft. Con due `PATCH` `status: "lobby"` in parallelo da `setup` parte un solo messaggio. Un nuovo `PATCH` `status: "lobby"` su un draft già in lobby risponde 200 e non manda niente. Un `PATCH` che cambia solo la configurazione in lobby non manda niente. Un'apertura rifiutata (403, 409 `cube_not_imported`, `cube_too_small`, `draft_started`) non manda niente.
- M10-T8-AC6: l'invio gira in background e non cambia la risposta (come M5-T2-AC4). Con il webhook che risponde 500, o con un errore di rete, il `PATCH` risponde 200 con lo stesso corpo e il draft è in lobby. L'errore finisce nei log, senza token. Con un 404 il canale diventa `invalid` (M5-T4) e non partono altre chiamate.
- M10-T8-AC7: senza canale collegato, o con il canale `invalid`, l'apertura risponde 200 come prima. Nessuna richiesta a Discord e nessun errore nei log.
- M10-T8-AC8: il messaggio legge da D1 prima solo il canale del gruppo (`groups`, una riga). Se il canale funziona, legge i membri del gruppo (`group_members` con `users`) con `LIMIT 50`. Senza canale funzionante legge solo `groups`. Mai `draft_players`, `picks` o `cube_cards`, e nessuna scrittura tranne il 404 di M5-T4.

### M10-T9 Timer di 15 minuti e autopick

Design: D-059 (cambia D-011 e i requisiti «Nessun timer sulla scelta»); Motore del draft > Pick: procedura del server; Modello dati; API dell'app; Permessi e sicurezza; Integrazione Discord > Messaggi nel canale, Promemoria e fascia notturna; Import del cubo > CubeCobra. A-001, A-027, A-042, A-057…A-062, D-024, D-025, D-027, D-032, D-033, D-037, D-040, D-043, D-044, D-051, D-060, DEV-015. Dipende da: M3-T1, M3-T3, M4-T2, M4-T4, M5-T3, M5-T4, M10-T4, M10-T8. Test: unit, int, e2e.

Si fa in quattro parti: M10-T9a (motore ed elo, AC1–AC8), M10-T9b1 (apertura del pacchetto e forma delle risposte, AC9–AC11), M10-T9b2 (endpoint, autopick e messaggio, AC12–AC17), M10-T9c (cron e promemoria, AC18–AC21), M10-T9d (barra e pagina del pick, AC22–AC28). Gli AC restano `M10-T9-ACn`; il task è `done` dopo la parte d.

«Aprire il pacchetto» vuol dire che il server manda alla sedia le carte del pacchetto in testa con `GET /pack`. Il pacchetto si identifica con `seatPickNo` (decisioni della sedia + 1).

Parte a: motore ed elo

- M10-T9-AC1: `parseCubeJson` legge anche `details.elo`: un numero finito tra 0 e 10000, che diventa `elo` nella carta compatta. Se manca o non è valido, `elo` vale `null` e il cubo non fallisce. Le altre regole di M3-T1 restano (D-032). `compactCardSchema` accetta carte con e senza `elo`.
- M10-T9-AC2: la migrazione 0006 aggiunge `cube_cards.elo` (`REAL`, `NULL` ammesso) senza toccare i dati. L'import salva `elo` dalla prima chiamata e le chiamate successive non lo cambiano. Le carte importate prima hanno `elo` `NULL`.
- M10-T9-AC3: `autopickChoice(state, seatNo, cards, seed)` è pura. Dà sempre esattamente `picks_per_pass` carte diverse, tutte del pacchetto in testa della sedia. Lo stesso ingresso dà la stessa scelta, anche con le carte in un altro ordine. Con quella scelta `applyPick` riesce sempre. Test di proprietà su draft casuali.
- M10-T9-AC4: senza carte già prese, sceglie le carte con l'elo più alto.
- M10-T9-AC5: bonus colori (A-057). I colori principali sono i 2 colori più presenti tra le carte già prese; a parità vale l'ordine W, U, B, R, G. Una carta con colori, tutti tra i principali, vale `elo + AUTOPICK_COLOR_BONUS`. Le carte incolori e quelle fuori colore non hanno bonus. Una carta in colore con elo e batte una fuori colore con e + bonus − 1 e perde con e + bonus + 1.
- M10-T9-AC6: una carta senza elo vale `AUTOPICK_DEFAULT_ELO` (1200). A parità di punteggio vengono prima le creature (tipo della faccia anteriore), poi le altre magie, poi le terre, poi un ordine fisso dal seed del draft con un flusso nuovo `autopick:<sedia>:<seatPickNo>` (D-027).
- M10-T9-AC7: gli errori sono valori (D-028): `INVALID_INPUT` (sedia non valida o dati mancanti di una carta del pacchetto), `DRAFT_DONE`, `NO_PACK`. Le carte prese senza dati non contano per i colori. I test con valori fissi di M1-T1 e M1-T2 restano verdi.
- M10-T9-AC8: un draft casuale giocato solo con `autopickChoice` finisce `done`, e ogni sedia ha `packs_per_player × pack_size` carte.

Parte b: timer e autopick nel server

- M10-T9-AC9: `GET /pack` registra l'apertura del pacchetto in testa: `draft_players.open_pick_no` = `seatPickNo`, `opened_at` = ora del server. Conta solo la prima apertura: una seconda lettura, anche da un altro dispositivo o in parallelo, non sposta `opened_at`. Senza pacchetto in mano non si apre niente. Un pacchetto già scelto non si riapre mai, neanche con una lettura arrivata in ritardo.
- M10-T9-AC10: con il pacchetto, `GET /pack` dà anche `openedAt`, `deadline` = `openedAt + PICK_TIMER_MS` (15 minuti) e `now`, l'ora del server. `{pack: null}` resta com'è.
- M10-T9-AC11: `POST /picks` e `POST /autopick` non aprono il pacchetto successivo: la risposta non contiene le sue carte e dice quanti pacchetti aspettano nella coda della sedia. Ogni pacchetto ha i suoi 15 minuti, che partono solo con `GET /pack`. Un pick prima della scadenza funziona come oggi (M4-T2). Il timer non si ferma di notte.
- M10-T9-AC12: `POST /api/drafts/:id/autopick` con `{seatPickNo}`, schema stretto, solo per il giocatore. Il server controlla la scadenza con il suo orologio. Prima della scadenza: 409 `timer_not_expired` con `deadline` e `now`; pacchetto mai aperto: 409 `pack_not_opened`; `seatPickNo` vecchio: 409 `stale_pick`; in questi casi non si scrive niente. Dopo la scadenza: fa l'autopick e risponde 200 come `POST /picks`. Gli altri controlli e codici sono quelli di M4-T2.
- M10-T9-AC13: `GET /pack` con il pacchetto aperto e scaduto fa l'autopick prima di rispondere, poi risponde come dopo un pick. Le carte di un pacchetto scaduto non tornano mai al client.
- M10-T9-AC14: l'autopick usa lo stesso commit dei pick: righe in `picks` uguali a quelle di un pick manuale, nello stesso batch; `done` con il conteggio in SQL e partite all'ultima decisione (D-040, D-043); `created_at` è l'ora dell'autopick. Le carte sono quelle di `autopickChoice`. Lo stesso batch rimette `opened_at` a `NULL`; lo fa anche il pick manuale.
- M10-T9-AC15: l'autopick avviene esattamente una volta. Autopick e pick manuale in ritardo sulla stessa decisione, in parallelo: vince uno, l'altro riceve 409 `stale_pick`. Due autopick in parallelo (due dispositivi, oppure cron ed endpoint): una sola decisione e un solo messaggio. Un pick manuale dopo lo zero ma prima dell'autopick è accettato (A-058).
- M10-T9-AC16: l'autopick manda nel canale «Tempo scaduto per **Marco** nel draft **X**: l'app ha scelto al suo posto.» con il link (A-059): nome reso innocuo, `allowed_mentions` `{parse: [], users: []}`, nessun nome di carta. Seguono le notifiche a giri di M10-T4 come per un pick manuale. Di notte è silenzioso come gli altri (A-042). Un errore del webhook non annulla l'autopick.
- M10-T9-AC17: nessuna informazione sulle carte esce: nessuna risposta per gli altri giocatori, nessun messaggio e nessuna riga di log contengono nomi o indici delle carte dell'autopick.

Parte c: cron e promemoria

- M10-T9-AC18: `wrangler.jsonc` ha due cron: `0 * * * *` e `*/5 * * * *`. Il gestore `scheduled` sceglie il lavoro da `controller.cron`: con `0 * * * *` solo i promemoria, come oggi; con `*/5 * * * *` solo gli autopick. Gli AC di M5-T3 restano verdi.
- M10-T9-AC19: il cron degli autopick fa l'autopick di ogni pacchetto aperto e scaduto, per ogni draft `running`, anche senza canale Discord. Al massimo `MAX_AUTOPICKS_PER_RUN` (4) per giro, i più vecchi prima; gli altri al giro dopo. Un errore su un draft non ferma gli altri. Un timer rimasto di un pacchetto già scelto si cancella senza pick.
- M10-T9-AC20: senza timer scaduti il cron legge solo l'indice parziale dei timer aperti: nessun `SCAN` di `draft_players`, `picks` né `cube_cards`, e `rows_read` ≤ 10. Un autopick legge solo il draft, i suoi giocatori, gli indici del cubo, il registro dei pick e i dati delle carte del pacchetto e del pool.
- M10-T9-AC21: il testo del promemoria è «Hey <@id>, devi aprire il pacchetto nel draft **X**!» con il link; con più ritardatari «Hey <@a> <@b>, dovete aprire il pacchetto nel draft **X**!», un solo messaggio per draft (A-060). I tempi non cambiano (A-027, A-001). Una sedia con il pacchetto aperto e il timer in corso non riceve promemoria.

Parte d: barra e pagina del pick

- M10-T9-AC22: in alto nella pagina del pick c'è una barra arancio ambra, piena all'apertura e vuota alla scadenza, che si accorcia da destra verso sinistra, con il testo «Hai ancora X minuti» (X arrotondato per eccesso; «Hai ancora 1 minuto», A-062). `role="progressbar"`, `aria-label="Tempo per scegliere"`, `aria-valuemin="0"`, `aria-valuemax="15"`, `aria-valuenow` = minuti rimasti, `aria-valuetext` uguale al testo.
- M10-T9-AC23: il tempo viene da `deadline` e `now` del server, non dall'orologio del telefono. Con il telefono avanti o indietro di un'ora, barra e numero non cambiano.
- M10-T9-AC24: a zero la pagina mostra «Tempo scaduto: l'app sceglie per te…». Con una selezione completa non confermata manda quella con `POST /picks` (A-061); altrimenti chiama `POST /autopick` una volta sola. Con 200 mostra «L'app ha scelto per te.» o il pick confermato; con 409 `timer_not_expired` si riallinea con `deadline` e `now` e riprova al nuovo zero; con 409 `stale_pick` ricarica senza errori (M4-T4-AC5). Con D-082 (M10-T25) «L'app ha scelto per te.» si vede solo con pacchetti in coda; senza, l'app va al tavolo.
- M10-T9-AC25: dopo «Conferma» (o dopo un autopick), se nella coda c'è un altro pacchetto, la pagina dice «Hai un altro pacchetto (N in coda).» con il pulsante «Apri il prossimo pacchetto» e non mostra le carte; il timer parte al tocco (D-059). Entrare nella pagina del pick dal tavolo o dalla home apre il pacchetto in testa. Cambia M4-T4-AC4. Con D-082 (M10-T25), con 0 pacchetti in coda l'app va al tavolo.
- M10-T9-AC26: con `prefers-reduced-motion: reduce` la barra non ha animazioni né transizioni. Il riempimento ambra ha contrasto almeno 3:1 con il fondo della barra; il testo almeno 4,5:1 con il suo sfondo.
- M10-T9-AC27: a 390×844 non c'è scroll orizzontale. «Conferma» resta visibile e scoperto in tutte e due le viste (M4-T4-AC13), anche con la barra. Lo stato «in attesa» non ha la barra. Con D-082 (M10-T25) la schermata «in attesa» si vede solo entrando direttamente nella pagina del pick.
- M10-T9-AC28: `GET /table` dà, per ogni sedia con il pacchetto aperto, la scadenza (mai le carte). ~~Il dettaglio della sedia aggiunge «X min rimasti per scegliere» (D-060).~~ Con D-080 il tempo si vede solo con l'anello (M10-T23).
- M10-T9-AC29 (manuale): sul suo telefono Alex controlla che la barra «bruci» in modo visibile e che il colore ambra vada bene.
- M10-T9-AC30 (D-076): nessun pacchetto si apre senza un tocco. Dopo un 409 `stale_pick` e sulla schermata «in attesa», quando nella coda c'è un pacchetto la pagina mostra «Hai un altro pacchetto (N in coda).» con «Apri il prossimo pacchetto», senza carte e senza barra; il server non registra l'apertura (`open_pick_no` resta vuoto) finché non c'è il tocco. Il controllo ogni 30 s non apre pacchetti. Entrare con un link apre il pacchetto in testa (AC25). Cambia AC24 per `stale_pick`. Con D-082 (M10-T25) la schermata «in attesa» si vede solo entrando direttamente.
- M10-T9-AC31 (A-061, D-076): se un controllo (`?peek=1`) risponde `{pack: null}` mentre sullo schermo c'è un pacchetto con il timer allo zero o quasi, la pagina non perde la selezione: con una selezione completa la manda con `POST /picks`, altrimenti fa come allo zero (AC24). Mai due chiamate per lo stesso pick.


### M10-T10 Testo dell'attesa sulle sedie

Design: D-060 (cambia A-012), A-055; Requisiti > Vista del tavolo; tempi d'attesa (D-041). Dipende da: M4-T3, D-053. Test: e2e.

- ~~M10-T10-AC1: sotto ogni sedia accesa si vede sempre solo il tempo d'attesa, senza «da»: «ora» sotto il minuto, poi «N min», «N h», «N g», arrotondati per difetto (59 s → «ora», 60 s → «1 min», 60 min → «1 h», 24 h → «1 g»). Si calcola con l'ora del server. Una sedia spenta non mostra il tempo.~~ Superato da D-080, vedi M10-T23.
- ~~M10-T10-AC2: toccando una sedia accesa, il dettaglio dice «Tocca a Marco da 3 h (pacchetto arrivato alle 14:32).». L'ora è nel fuso dell'utente. Se il pacchetto è arrivato in un altro giorno: «… (pacchetto arrivato il 7 nov alle 14:32).» (A-055).~~ Superato da D-089, vedi M10-T31.
- ~~M10-T10-AC3: sotto il minuto il dettaglio dice «Tocca a Marco: pacchetto appena arrivato.».~~ Superato da D-089, vedi M10-T31.
- ~~M10-T10-AC4: su una sedia spenta resta «Nessun pacchetto da scegliere.». (La propria sedia non ha più dettaglio: D-063, M10-T13-AC7.)~~ Superato da D-089, vedi M10-T31.
- M10-T10-AC5: il nome accessibile della sedia è «Marco, di turno da 3 h», «Marco, di turno: pacchetto appena arrivato» oppure «Marco, ha scelto»; sulla propria sedia c'è anche «(tu)». Nella pagina non compaiono più «Deve scegliere», «deve scegliere» né «da poco».

### M10-T11 Tocco veloce nella griglia del pick

Design: D-061, A-053, A-056 (cambia D-053); Requisiti > Schermata del pick. Dipende da: M4-T4, D-053. Test: e2e.

- M10-T11-AC1: nella vista d'insieme, un tocco su una carta non selezionata la seleziona e la vista d'insieme resta. Compare il contorno viola di M4-T4-AC12 e «Selezionate k di n» si aggiorna. Nessuna richiesta al server. Un doppio tocco veloce non ingrandisce la pagina (`touch-action: manipulation`).
- M10-T11-AC2: un tocco su una carta già selezionata la apre a schermo intero, con il contatore «i / N». La selezione non cambia.
- M10-T11-AC3: con Pick 1, toccando un'altra carta la selezione si sposta: resta selezionata una sola carta.
- M10-T11-AC4: con Pick 2, toccando una carta non selezionata la si aggiunge se le selezionate sono meno di 2. Se sono già 2, la nuova prende il posto della prima scelta. Mai più di 2.
- M10-T11-AC5: a schermo intero, su una carta selezionata, «Deseleziona» toglie la selezione e torna alla vista d'insieme. Su una carta non selezionata, «Seleziona» segue le regole di AC3 e AC4 (A-056) e torna alla vista d'insieme. «Selezionata» non c'è più.
- M10-T11-AC6: con Pick 1 un pick si fa con due tocchi, una carta e poi «Conferma», che invia `POST /picks` con quella carta. «Conferma» resta come in M4-T4-AC13.
- M10-T11-AC7: da tastiera ogni carta della griglia si raggiunge con Tab, e Invio o Spazio fanno lo stesso del tocco. Il nome accessibile resta «Nome» o «Nome, selezionata». Una carta selezionata ha la descrizione accessibile «Tocca di nuovo per vederla a schermo intero». Dopo «Seleziona», «Deseleziona» o la X «Chiudi la carta» (D-073), il focus torna sulla carta nella griglia.

### M10-T12 Crea gruppo solo dal menu

Design: D-062, A-054 (cambia M10-T3-AC5 e la creazione del gruppo in home di M2-T5), D-035. Dipende da: M10-T3, M2-T5. Test: e2e.

- M10-T12-AC1: nella home (`main`) non ci sono il titolo «Nuovo gruppo», il campo «Nome del gruppo» né il pulsante «Crea gruppo».
- ~~M10-T12-AC2: senza playgroup, la home dice «Non sei ancora in un playgroup: crealo dal menu ☰ o apri un link d'invito.». (testo con «playgroup» da D-069)~~ Superato da D-091, vedi M10-T33.
- ~~M10-T12-AC3: nel menu, «Crea gruppo» è un pulsante con `aria-expanded`. Un tocco apre, dentro il menu, il campo «Nome del gruppo» già a fuoco e il pulsante «Crea»; il menu resta aperto. Un altro tocco chiude il modulo. Ogni volta che il menu si apre, il modulo è chiuso.~~ Superato da D-065, vedi M10-T15-AC5, AC6, AC11.
- ~~M10-T12-AC4: «Crea», o Invio nel campo, crea il gruppo con il nome senza spazi ai bordi e apre `/g/<id>` con il menu chiuso. La pagina mostra il nome del gruppo e il focus torna su ☰.~~ Superato da D-065, vedi M10-T15-AC5, AC6, AC11.
- ~~M10-T12-AC5: con il nome vuoto o di soli spazi non parte nessuna richiesta e nel menu compare «Scrivi un nome per il gruppo.». Il campo accetta al massimo 60 caratteri. Con un errore del server o di rete il menu resta aperto, il nome resta e compare «Non è stato possibile creare il gruppo. Riprova.». Durante l'invio «Crea» è disattivato: due tocchi fanno un solo `POST`.~~ Superato da D-065, vedi M10-T15-AC5, AC6, AC11.
- ~~M10-T12-AC6: a 390×844, con il modulo aperto e molti gruppi, nel menu non c'è scroll orizzontale; campo e «Crea» sono alti almeno 44 px e si vedono sullo schermo. Esc e «Chiudi» chiudono il menu come prima.~~ Superato da D-065, vedi M10-T15-AC5, AC6, AC11.

### M10-T13 Tavolo più essenziale

Design: D-063, A-063 (cambiano M4-T3-AC4, A-011, A-017, M10-T10-AC4, AC5); Requisiti > Vista del tavolo, Barra informazioni; D-054. Dipende da: M4-T3, M10-T10, D-053. Test: e2e.

- M10-T13-AC1 (la riga cambia con D-075, vedi M10-T19-AC1): sotto il tavolo, per chi gioca, c'è una sola riga sempre visibile: «Pacchetto 2 di 3 · Pick 5 di 15», con i valori di `GET /table`. Con pick 2 conta le scelte (A-011). Alla barriera e a draft finito vale «Pick M di M» (A-017). La riga si aggiorna con il tavolo. Chi non gioca non ha la riga. A draft finito il centro dice «Il draft è finito!» (M10-T25-AC4).
- M10-T13-AC2: la pagina non mostra più «Carte in mano», «Direzione», «verso <nome>» né «Carte prese». «Pacchetti in coda» compare solo nel dettaglio di un'altra sedia. Senza pacchetti da scegliere non ci sono «In attesa di un pacchetto» né «Scegli le carte», e la propria sedia è spenta. «Le mie carte (N)» resta (M4-T3-AC7). Con D-089 (M10-T31) il dettaglio non c'è più: «Pacchetti in coda» non compare.
- M10-T13-AC3: accanto a ogni sedia con pacchetti in coda, verso il centro, c'è una pila con un dorso per pacchetto, al massimo 3 dorsi sovrapposti; oltre i 3 compare «+N», con N = pacchetti − 3 (1 → 1 dorso; 3 → 3 dorsi; 5 → 3 dorsi e «+2»). Con la coda vuota non si disegna niente. Il pacchetto in mano conta.
- M10-T13-AC4: la pila è più vicina al centro del tavolo della sua sedia, e la sedia più vicina alla pila è la sua. A 390×844, con 8 giocatori, le pile non si sovrappongono tra loro, alle sedie né alle scritte al centro. Nessuno scroll orizzontale. «+N» ha contrasto almeno 4,5:1 con lo sfondo (D-054).
- M10-T13-AC5: il nome accessibile della sedia dice anche i pacchetti: «Marco, di turno da 3 h, 2 pacchetti in coda» oppure «Marco, di turno: pacchetto appena arrivato, 1 pacchetto in coda». Con la coda vuota resta «Marco, ha scelto». La pila è nascosta agli screen reader. Il dettaglio di una sedia dice ancora «Pacchetti in coda: N». Con D-089 (M10-T31) l'ultima frase sul dettaglio non vale più.
- ~~M10-T13-AC6: sopra l'avatar della propria sedia non c'è più l'etichetta «tu». Sotto, il nome dice «Crispy (tu)», e «(tu)» resta visibile anche quando un nome lungo è tagliato con i puntini. Il nome accessibile comincia con «Crispy (tu), …». Chi non gioca non vede «(tu)».~~ Superato da D-089, vedi M10-T31.
- ~~M10-T13-AC7: la propria sedia non si tocca: non è un pulsante, Tab non la raggiunge, non ha `aria-expanded` e un tocco non apre nessun dettaglio. Le altre sedie aprono e chiudono il dettaglio come prima. Chi non gioca può toccare tutte le sedie.~~ Superato da D-089, vedi M10-T31.
- ~~M10-T13-AC8: il riquadro chiaro del nome è largo quanto il testo più il margine interno, mai più largo della sedia. Con un nome corto non resta un pezzo di riquadro vuoto sul tavolo.~~ Superato da D-089, vedi M10-T31.
- ~~M10-T13-AC9: nel dettaglio di una sedia «alle 14:32» non va mai a capo tra «alle» e l'ora (spazio non separabile).~~ Superato da D-089, vedi M10-T31.

### M10-T19 Pacchetto solo al centro del tavolo

Design: D-075 (cambia M10-T13-AC1). Dipende da: M10-T13. Test: e2e.

- M10-T19-AC1: sotto il tavolo, per chi gioca, la riga dice solo «Pick k di M», con i valori di `GET /table` come in M10-T13-AC1 (pick 2, barriera, fine draft). Non c'è più «Pacchetto r di N» nella riga; al centro del tavolo resta «Pacchetto r di N» (o «Draft finito»). Chi non gioca non ha la riga. A draft finito la riga non c'è (M10-T25-AC4).

### M10-T20 Elimina draft

D-077. Dipende da M10-T9 (timer e autopick: un draft eliminato non deve più ricevere autopick né promemoria).

- M10-T20-AC1: nella pagina del draft l'admin vede «Elimina draft», in ogni stato. Gli altri membri e i giocatori non lo vedono, e il server risponde 403 a chi non è admin.
- M10-T20-AC2: il tocco apre una finestra modale con il titolo «Eliminare il draft X?», la frase «Spariscono per tutti i pick e le carte prese. Non si può annullare.», un campo «Scrivi delete per confermare», «Annulla» ed «Elimina». «Elimina» è disattivato finché il campo non contiene esattamente `delete`. Esc e «Annulla» chiudono senza eliminare.
- M10-T20-AC3: con la conferma il server cancella il draft e tutti i suoi dati (giocatori, pacchetti, pick, timer, copia del cubo) in un solo `batch`. Dopo, ogni API del draft risponde 404, e il draft non compare più nella home, nel menu, nel gruppo e nelle statistiche.
- M10-T20-AC4: il canale del gruppo riceve «Il draft **X** è stato eliminato.», con `allowed_mentions` esplicito e senza menzioni. Se il webhook non funziona, l'eliminazione resta valida.
- M10-T20-AC5: il cron non fa autopick né promemoria su un draft eliminato. Una richiesta in volo su un draft appena eliminato (pick, autopick) risponde 404 senza errori nel server.
- M10-T20-AC6: dopo l'eliminazione l'app torna alla pagina del gruppo. A 390×844 la finestra non ha scroll orizzontale, i pulsanti sono almeno 44 px e «Elimina» ha il colore di un'azione distruttiva.

### M10-T21 Avatar Discord

D-078.

- M10-T21-AC1: sulle sedie del tavolo, nella lista dei giocatori del draft e nei membri del playgroup, chi ha un avatar Discord lo vede al posto dell'iniziale, nello stesso cerchio e con la stessa misura. L'URL è quello della CDN di Discord per `discord_id` e `avatar`, in formato piccolo (al massimo 128 px).
- M10-T21-AC2: senza avatar (`avatar` nullo), o se l'immagine non si carica, si vede l'iniziale come oggi. Nessuna icona di immagine rotta.
- M10-T21-AC3: l'immagine è decorativa (`alt=""`): il nome accessibile della sedia non cambia (M10-T10-AC5, M10-T13-AC5).
- M10-T21-AC4: nei test nessuna richiesta alla CDN vera: le immagini passano dal fake. A 390×844 nessuno spostamento del layout tra iniziale e immagine.

### M10-T22 Tendina «Raggruppa» in «Le mie carte»

D-079. Il resto di M10-T18 resta com'è.

- M10-T22-AC1: in «Le mie carte» c'è una tendina nativa (`<select>`) con l'etichetta «Raggruppa» e due scelte, «Colore» e «Tipo»; all'apertura è scelto «Colore». Vista Immagini / Lista, filtro «Tipo» e «Ordina» (A–Z / Costo) non cambiano.
- M10-T22-AC2: con «Colore» le sezioni sono quelle di oggi (A-023).
- M10-T22-AC3: con «Tipo» le carte stanno in sezioni, in quest'ordine e solo se non vuote: Creature, Planeswalker, Istantanei, Stregonerie, Artefatti, Incantesimi, Battaglie, Terre; senza tipi riconosciuti, «Altro» in fondo. Una carta con più tipi compare una volta sola, nella prima sezione dell'elenco che la riguarda («Artifact Creature» in Creature). Dentro la sezione l'ordine è quello di oggi senza «Ordina» (A-023), oppure A–Z o Costo se scelti.
- M10-T22-AC4: raggruppa, filtro e ordina si combinano (il filtro esce con D-081, M10-T24); la scelta vale nelle due viste e resta cambiando vista. Chiudere la finestra torna a «Colore» (A-068).
- M10-T22-AC5: a 390×844 nessuno scroll orizzontale, la tendina è alta almeno 44 px, titoli delle sezioni con contrasto almeno 4,5:1.

### M10-T23 Anello del timer al tavolo

D-080. Dipende da M10-T9. Test: unit, e2e.

- M10-T23-AC1: al tavolo, una sedia con un pacchetto aperto e il timer in corso (`deadline` di `/table`) ha attorno al cerchio un anello color ambra, lo stesso colore della barra del pick (`#c2610a`). La parte piena è il tempo che resta sui 15 minuti; si svuota con il tempo e a zero l'anello sparisce. Mentre l'anello ambra c'è, prende il posto dell'anello blu della sedia accesa (A-073).
- M10-T23-AC2: le sedie senza pacchetto aperto non hanno anello. Il centro del draft finito dice «Il draft è finito!» (M10-T25-AC4).
- M10-T23-AC3: sotto la sedia non c'è più il tempo d'attesa («ora», «3 h», «12 min»). Nel dettaglio della sedia non c'è più «X min rimasti per scegliere»; resta la riga del turno di M10-T10-AC2 («Tocca a Marco da 3 h (pacchetto arrivato …)»). Il nome accessibile della sedia non cambia (M10-T13-AC5). Con D-089 (M10-T31) il dettaglio non c'è più.
- M10-T23-AC4: l'anello è decorativo (`aria-hidden`). A 390×844 nessuno scroll orizzontale e nessuno spostamento delle sedie con o senza anello; l'anello segue l'ora del server (D-041) e si aggiorna senza richieste in più.

### M10-T24 Via il filtro «Tipo» da «Le mie carte»

D-081. Superano M10-T18-AC2 e M10-T18-AC3. Test: e2e.

- M10-T24-AC1: in «Le mie carte» non c'è più la riga dei pulsanti «Tutte», «Creature», …. Le righe dei controlli sono, in quest'ordine: «Raggruppa» (Colore / Tipo) e «Ordina» (A–Z / Costo); in alto restano titolo, X e «Vista».
- M10-T24-AC2: si vedono sempre tutte le carte prese; «Raggruppa» e «Ordina» funzionano come in M10-T22 e M10-T18-AC4, nelle due viste.
- M10-T24-AC3: a 390×844 nessuno scroll orizzontale; le carte partono più in alto di prima di una riga (almeno 44 px).

### M10-T25 Dopo il pick, al tavolo o alla lista

D-082. Dipende da M10-T9. Test: e2e.

- M10-T25-AC1: dopo «Conferma» o un autopick, con 0 pacchetti in coda e il draft non finito, l'app va da sola alla pagina del draft (`/d/:id`, il tavolo), senza passare da «In attesa del prossimo pacchetto». Il tasto indietro del browser non riporta alla schermata vuota.
- M10-T25-AC2: se con quel pick il draft finisce, l'app va da sola alla lista delle proprie carte (`/d/:id/pool`).
- M10-T25-AC3: con pacchetti in coda resta «Apri il prossimo pacchetto» (D-076, M10-T9-AC30).
- M10-T25-AC4: a draft finito (Alex, 10/11, «less is more»): il centro del tavolo dice «Il draft è finito!» (al posto di «Draft finito»), e la frase non compare in nessun altro punto: via «Il draft è finito.» sotto il tavolo, e la pagina del pick di un draft finito porta da sola al tavolo. Sotto il tavolo non c'è più la riga «Pick X di Y».

### M10-T31 Tavolo: solo avatar, fumetto al tocco, via lo stato

D-089 (supera D-063 sulla propria sedia, M10-T10-AC2–AC4, M10-T13-AC6–AC9; annota M4-T3-AC1, M10-T13-AC2, AC5, M10-T23-AC3). Dipende da: M10-T13, M10-T21, M10-T23, M10-T25. Test: unit, e2e e revisione UI. Il test-author aggiorna i test degli AC superati nello stesso task.

- M10-T31-AC1: al tavolo sotto le sedie non c'è più il nome, né «(tu)». Ogni sedia è solo l'avatar, con l'anello blu o ambra (M10-T23) e la pila dei pacchetti (M10-T13-AC3, AC4), che restano come oggi.
- M10-T31-AC2: un tocco su un avatar apre accanto un piccolo fumetto scuro, senza sfondo dietro e senza cambiare l'aspetto della sedia. La prima riga è il nome. Se la sedia è di turno, la seconda riga è «di turno da 3 h · 2 in coda», oppure, sotto il minuto, «pacchetto appena arrivato · 1 in coda» (A-075). Il tempo si calcola con l'ora del server (D-041, D-060). Una sedia spenta mostra solo il nome.
- M10-T31-AC3: anche la propria sedia si tocca: è un pulsante, Tab la raggiunge, e il fumetto dice «Tu» al posto del nome, con la stessa seconda riga. Chi non gioca tocca tutte le sedie.
- M10-T31-AC4: il fumetto si chiude con un tocco fuori, con un altro tocco sullo stesso avatar e con Esc (A-076). Un tocco su un altro avatar chiude quello aperto e apre il nuovo. Dopo 4 secondi si chiude da solo; ogni apertura fa ripartire i 4 secondi. Il polling non lo chiude.
- M10-T31-AC5: non c'è più il riquadro del dettaglio sotto il tavolo: niente «Tocca a …», «Nessun pacchetto da scegliere.» né «Pacchetti in coda: N».
- M10-T31-AC6: a 390×844, con 8 giocatori e nomi di 32 caratteri, il fumetto di ogni sedia sta tutto dentro lo schermo: sulle sedie di destra si apre a sinistra, su quelle di sinistra a destra, quelle al centro verso il centro del tavolo. Un nome lungo va a capo. Nessuno scroll orizzontale, contrasto del testo almeno 4,5:1.
- M10-T31-AC7: le sedie tengono il nome accessibile di M10-T10-AC5 e M10-T13-AC5. Il fumetto è nascosto agli screen reader (`aria-hidden`); le sedie non hanno `aria-expanded` né `aria-controls`.
- M10-T31-AC8: con il tavolo (draft in corso e finito) sotto il titolo non c'è più il chip dello stato («In corso», «Finito»). In preparazione e in lobby il chip resta. La pagina del gruppo non cambia.

### M10-T26 Timer proporzionale alle carte rimaste

D-083 (cambia i 15 minuti fissi di D-059, M10-T9), A-078. Dipende da: M10-T9, M10-T23. Test: unit, int, e2e.

- M10-T26-AC1: quando il giocatore apre un pacchetto, la scadenza è `openedAt + min(15, carte nel pacchetto) × 1 minuto`: 15 carte → 15 min, 5 → 5 min, 2 → 2 min. Con pick 2 contano le carte, non i pick. La regola è una funzione pura nel motore o in shared.
- M10-T26-AC2: una scelta obbligata (nel pacchetto in testa alla coda restano tante carte quante se ne prendono, `≤ picks_per_pass`) la fa il server da solo, appena il pacchetto diventa il primo della coda, senza aspettare che il giocatore lo apra (A-078). Vale anche a catena: alla fine di un round tutte le ultime carte vanno a posto da sole. Nessun messaggio «l'app ha scelto per te» per una scelta obbligata; i messaggi del draft (pick completato da tutti, nuovo round, fine) restano.
- M10-T26-AC3: la barra del pick e l'anello al tavolo partono pieni e si svuotano sul tempo di quel pacchetto: `GET /pack` e `GET /table` danno anche la durata totale del timer, e il riempimento è il tempo rimasto diviso la durata.
- M10-T26-AC4: autopick a zero, scadenza «morbida» (A-058), promemoria e cron restano come in M10-T9, con la nuova durata. Un draft creato prima resta valido.

### M10-T27 Controlli di «Le mie carte» nella lista a draft finito

D-084 (cambia la schermata di M6-T4 T4a). Dipende da: M10-T22, M10-T24. Test: e2e.

- M10-T27-AC1: la lista delle proprie carte a draft finito (`/d/:id/pool`, «Le tue carte») ha gli stessi controlli di «Le mie carte» durante il draft, nello stesso ordine e con lo stesso aspetto: vista Immagini / Lista, «Raggruppa» (Colore / Tipo) e «Ordina» (A–Z / Costo). All'apertura: Lista, Colore, nessun ordinamento (le sezioni di A-023).
- M10-T27-AC2: raggruppa e ordina funzionano come in M10-T22 e M10-T18-AC4, nelle due viste.
- M10-T27-AC3: «Copia lista» resta e copia tutte le carte nell'ordine dello schermo, una per riga «1 Nome» come oggi.
- M10-T27-AC4: a 390×844 nessuno scroll orizzontale; pulsanti e tendina alti almeno 44 px.

### M10-T29 Replay: il proprio subito, quello di tutti a torneo finito

D-086 (cambia M8-T2-AC1 e la riga «Replay» di «Chi vede cosa»). Dipende da: M8-T3, M7-T1. Test: int, e2e.

- M10-T29-AC1: «torneo finito» vuol dire draft in `done` e tutte le partite con un risultato. Prima che il draft finisca, `/replay` risponde 409 come oggi.
- M10-T29-AC2: a draft finito e torneo non finito, un giocatore riceve da `/replay` solo i propri pick (la propria sedia), in ordine; chi non gioca (membro o admin senza sedia) riceve 409 `tournament_not_done`.
- M10-T29-AC3: a torneo finito tutti i membri ricevono il replay di tutte le sedie, come oggi.
- M10-T29-AC4: la pagina del replay mostra solo ciò che `/replay` dà: prima del torneo finito il giocatore scorre i propri pick, con una riga «I pick degli altri si vedono a torneo finito.»; chi non gioca vede «Il replay arriva a torneo finito.». Dopo, tutto come oggi. Nessun dato degli altri arriva al browser prima del tempo.

### M10-T28 Mazzo con schede Main / Side e quantità

D-085, D-088 (vista Carte rimandata alla v2). Dipende da: M6-T4. Test: unit, e2e.

- M10-T28-AC1: la pagina del mazzo ha due schede, «Main (N)» e «Side (N)», con il numero di carte; una sola è aperta. All'apertura è aperta «Main» se il mazzo salvato ha carte nel main, altrimenti «Side» (senza mazzo salvato tutte le carte stanno nel side, A-004).
- M10-T28-AC2: un tocco su una carta della scheda aperta la sposta nell'altra scheda (una copia alla volta), in tutte e due le direzioni. Il numero delle schede si aggiorna subito.
- M10-T28-AC3: le carte con lo stesso nome stanno su una riga sola con la quantità davanti, per esempio «2x Forest»; vale per tutte le carte, non solo per le terre. Le righe seguono l'ordine di A-023 (colore, poi costo).
- M10-T28-AC4: le terre base (W, U, B, R, G) si aggiungono al main con «+» e «−», come oggi (massimo per colore invariato); nel main compaiono come riga «8x Forest».
- M10-T28-AC5: «Salva mazzo» manda `{main, basics}` come oggi; il side è il resto del pool. Ricaricando la pagina si ritrovano le stesse schede e quantità.
- M10-T28-AC6: a 390×844 nessuno scroll orizzontale; schede, righe e pulsanti alti almeno 44 px.

### M10-T34 «Partite»: una lista sola

D-092 (cambia la pagina di M7-T4). Dipende da: M7-T4. Test: e2e.

- M10-T34-AC1: la pagina «Partite» ha una sola lista, «Partite», divisa per turno («Turno 1», «Turno 2», …); non ci sono più «Le tue partite» e «Tutte le partite». Ogni partita compare una volta.
- M10-T34-AC2: nelle proprie partite il proprio nome è «Tu» in grassetto; «Inserisci risultato» e «Modifica» compaiono solo dove sono permessi oggi (M7-T4), quindi per un giocatore solo nelle proprie partite e per l'admin in tutte.
- M10-T34-AC3: «Classifica» viene dopo la lista delle partite. Non c'è la frase sul punteggio.
- M10-T34-AC4: a 390×844 nessuno scroll orizzontale; pulsanti alti almeno 44 px.

### M10-T32 Partite da giocare in home

D-090. Dipende da: M10-T1, M7-T1. Test: int, e2e.

- M10-T32-AC1: `GET /api/me/drafts` dà, per un draft finito in cui l'utente ha partite senza risultato, il nuovo stato `{kind: "matches", pending: N, opponent}`: `opponent` è il nome dell'avversario se N è 1, altrimenti `null`. Senza partite da giocare lo stato resta `deck`.
- M10-T32-AC2: in home quel draft dice «Partita da giocare contro Marco» (N = 1) oppure «Partite da giocare: 2», e porta a «Partite» (`/d/:id/matches`).
- M10-T32-AC3: una partita con risultato (anche «non giocata») non conta. Quando l'ultima partita dell'utente ha un risultato, la home torna a «Draft finito» verso il mazzo.
- M10-T32-AC4: il nome dell'avversario passa da `displayName` come gli altri nomi; nessun dato di altri draft o gruppi.

### M10-T35 Risultati e classifica su Discord

D-093. Dipende da: M7-T2, M7-T3, M5-T2. Test: unit, int.

- M10-T35-AC1: quando un giocatore inserisce un risultato, il canale del gruppo riceve «Risultato: **Marco** 2–1 **Luca** (Turno 1)»; «non giocata» dà «Partita non giocata: **Marco** – **Luca** (Turno 1)». Quando l'admin lo cambia: «Risultato corretto: …» con lo stesso formato.
- M10-T35-AC2: sotto, la classifica parziale in un blocco di codice, una riga per giocatore nell'ordine della classifica: posizione, nome (allineato), punti, vittorie-sconfitte-pareggi (per esempio `1. Marco   3 pt  1-0-0`).
- M10-T35-AC3: con l'ultimo risultato del torneo il messaggio è invece «Torneo finito! Vince **Marco**. Il replay è aperto.», con la classifica finale e il link a «Partite».
- M10-T35-AC4: nessuna menzione (`allowed_mentions` vuoto); i nomi passano da `safeName`; il token del webhook non va mai nei log né nelle risposte. Notte silenziosa come gli altri messaggi del draft (A-042). Un errore del webhook o un canale non collegato non annullano il risultato. Il messaggio parte in background e una sola volta per ogni salvataggio.

### M10-T36 Promemoria delle partite il martedì e il sabato

D-094, A-077. Dipende da: M7-T1, M5-T3 (cron e promemoria). Test: unit, int.

- M10-T36-AC1: il cron orario, quando in Europe/Rome è martedì o sabato e l'ora è 18 (18:00–18:59), manda per ogni draft finito con partite senza risultato un messaggio nel canale del gruppo; in qualsiasi altro giorno o ora non manda nulla. Con il cambio dell'ora legale vale l'ora locale di Roma.
- M10-T36-AC2: il testo è «Partite da giocare nel draft **X**:» (nome del draft, o del cubo, come M10-T14-AC6), poi una riga per partita senza risultato «<@id1> contro <@id2> (Turno N)», in ordine di turno, poi «Inserite il risultato nell'app.» con il link a «Partite» (`/d/:id/matches`).
- M10-T36-AC3: `allowed_mentions` elenca esattamente gli utenti di quelle partite (niente `parse`), al massimo 50 (A-050); nessun altro viene menzionato. Il token del webhook non va mai nei log.
- M10-T36-AC4: un solo messaggio per draft per giorno di promemoria, anche se il cron gira più volte nella stessa ora; un draft con torneo finito, senza partite o di un gruppo senza canale non riceve nulla. Un errore del webhook non blocca gli altri draft.

### M10-T33 Via il menu ☰

D-091 (supera D-056, D-066 e i task del menu M10-T3, M10-T15 per le parti sul menu). Dipende da: M10-T15, M10-T32. Test: e2e. Il test-author toglie o aggiorna i test degli AC del menu nello stesso task.

- M10-T33-AC1: in nessuna pagina c'è più il pulsante ☰ né il pannello del menu.
- M10-T33-AC2: in alto il logo «DraftFromHome» è un link alla home; l'avatar (con il nome, come oggi) è un link a «Impostazioni» (`/impostazioni`). Tutti e due alti almeno 44 px.
- M10-T33-AC3: «Impostazioni» ha in fondo «Esci», che fa il logout come faceva il menu.
- M10-T33-AC4: in home, «I tuoi playgroup» finisce con «+ Crea playgroup» verso `/gruppi/nuovo`; sparisce il testo «crealo dal menu». Senza playgroup resta «+ Crea playgroup».
- M10-T33-AC5: le pagine tengono i loro link indietro (tavolo, playgroup); a 390×844 l'intestazione non ha scroll orizzontale anche con un nome lungo.

### M10-T37 «Invita al draft»

D-095. Dipende da: M2-T3 (inviti), M4-T6 (lobby). Test: int, e2e.

- M10-T37-AC1: nella lobby del draft (stato `lobby`) ogni membro vede «Invita al draft». Il tocco crea un invito al playgroup legato al draft (`group_invites.draft_id`, stessa scadenza e revoca degli altri inviti) e apre la condivisione del telefono o copia il link, come «Invita amici».
- M10-T37-AC2: chi apre il link e non è membro entra nel playgroup con «Unisciti al playgroup» come oggi, poi l'app va dritta alla lobby del draft (`/d/:id`), dove vede «Partecipa». Chi è già membro va subito al draft.
- M10-T37-AC3: se il draft non esiste più o non è più in lobby, l'invito porta comunque nel playgroup e poi alla pagina del draft o del playgroup, senza errori. Un invito scaduto o revocato si comporta come oggi.
- M10-T37-AC4: `/d/:id` resta privato: chi non è membro riceve ancora 404. Un invito legato a un draft non dà accesso a draft di altri gruppi.

### M10-T38 L'admin aggiunge e toglie i giocatori

D-096, A-081, A-082. Dipende da: M4-T6 (lobby), M5 (messaggi nel canale). Test: unit, int, e2e.

- M10-T38-AC1: `POST /api/drafts/:id/players` con `{ userId }`: solo l'admin (un membro riceve 403, un non membro 404), solo in lobby (dopo l'avvio 409 `draft_started`, in setup 409 `draft_not_open`). `userId` deve essere un membro del playgroup del draft, altrimenti 400 `invalid_request`. Con `PLAYER_LIMITS.max` già iscritti la risposta è 409 `draft_full`. Aggiungere chi è già iscritto risponde 200 e non cambia niente. La risposta è `{ players }` come `POST /join`. Lo schema è stretto.
- M10-T38-AC2: `DELETE /api/drafts/:id/players/:userId`: solo l'admin (403 / 404 come sopra), in setup e in lobby (dopo l'avvio 409 `draft_started`). Togliere chi non è iscritto risponde 200. La risposta è `{ players }`.
- M10-T38-AC3: nel canale del gruppo, ogni nuova iscrizione manda un messaggio. Iscrizione da solo (`POST /join`): «<@discordId> si è unito al draft "Nome"». Aggiunta dell'admin: «<@discordId> è stato aggiunto al draft "Nome"». Il nome è quello di M10-T14-AC6 (`safeName`); senza nome, «si è unito al draft» / «è stato aggiunto al draft» senza virgolette. `allowed_mentions` è `{ parse: [], users: [discordId] }`. Un'iscrizione ripetuta, un'uscita o una rimozione non mandano niente (A-081). Notte silenziosa come gli altri messaggi (A-082). Senza canale collegato niente messaggio; un errore del webhook non annulla l'iscrizione.
- M10-T38-AC4: nella lobby l'admin vede, sotto i giocatori iscritti, gli altri membri del playgroup non iscritti, ognuno con un pulsante «+» (nome accessibile «Aggiungi <nome>»). Un tocco lo iscrive e la riga passa tra i giocatori. Ogni giocatore iscritto, tranne l'admin, ha «×» (nome accessibile «Togli <nome>»): un tocco lo toglie e la riga torna tra i non iscritti. I pulsanti sono almeno 44×44 px. Un errore mostra «Non è stato possibile aggiornare i giocatori. Riprova.» (`role="alert"`). Durante l'invio il pulsante toccato è disattivato.
- M10-T38-AC5: chi non è admin non vede né «+» né «×» né la lista dei non iscritti; vede la lobby come oggi. A draft avviato nessuno li vede. A 390×844 nessuno scroll orizzontale.

### M10-T39 Temi «Chiaro» e «Scuro»

D-097, A-083 (cambia i colori di D-038). Prototipo: `docs/prototipi-tema.html`. Dipende da: M10-T33 (Impostazioni). Test: unit, e2e.

- M10-T39-AC1: tutti i colori dell'interfaccia vengono dai token di `styles.css`, con due insiemi: `html[data-theme="light"]` (pergamena: sfondo `#f3ead8`, riquadri `#fbf6ec`, testo `#2b2118`, accento `#8b2d2d`, titoli in Georgia, tavolo in legno) e `html[data-theme="dark"]` (sfondo `#121417`, riquadri `#1c1f24`, testo `#eceae4`, accento `#d4a64a` con testo scuro, tavolo verde feltro). Fuori dai token non restano colori fissi dell'interfaccia (le immagini e i simboli di mana delle carte restano come sono). Nel logo, «From» ha il colore di accento.
- M10-T39-AC2: in «Impostazioni» c'è la sezione «Tema» con due scelte, «Chiaro» e «Scuro» (gruppo di radio o pulsanti con `aria-pressed`, alti almeno 44 px). Un tocco cambia subito il tema, senza ricaricare e senza richieste al server. La scelta resta dopo un ricaricamento e vale su tutte le pagine.
- M10-T39-AC3: senza una scelta salvata il tema segue il telefono (`prefers-color-scheme: dark` → «Scuro», altrimenti «Chiaro») e in «Impostazioni» è selezionato quello in uso. Il tema è applicato prima del primo disegno della pagina (script in `index.html`), quindi non si vede un lampo dell'altro tema. Anche `<meta name="theme-color">` segue il tema.
- M10-T39-AC4: in tutti e due i temi il contrasto rispetta WCAG AA: almeno 4.5:1 per testo e testo secondario sul loro sfondo (sfondo e riquadri), per il testo dei pulsanti principali sul colore di accento e per i messaggi di errore; almeno 3:1 per bordi dei campi e anelli del tavolo.
- M10-T39-AC5: a 390×844, in tutti e due i temi, le pagine principali (home, playgroup, lobby, tavolo, pick, «Le tue carte», mazzo, partite, impostazioni) non hanno scroll orizzontale, e i test esistenti passano senza cambiare i loro testi.

### M10-T14 Nome del draft

Design: D-064, A-064; Modello dati; API dell'app; Integrazione Discord > Messaggi nel canale; DEV-016. Dipende da: M3-T2, M10-T1, M10-T3, M10-T8. Test: unit, int, e2e.

- M10-T14-AC1: la migrazione 0005 aggiunge `drafts.name` (`TEXT`, `NULL` ammesso). I draft esistenti hanno `name` `NULL` e si vedono come prima, con il nome del cubo.
- M10-T14-AC2: `POST /api/groups/:id/drafts` crea il draft con `name: null`, senza corpo, come oggi. `GET` e `PATCH /api/drafts/:id` danno `name`.
- M10-T14-AC3: `PATCH /api/drafts/:id` accetta `name`: toglie gli spazi ai bordi e riduce gli spazi interni a uno; massimo 60 caratteri. `""`, soli spazi o `null` tolgono il nome. Più di 60 caratteri o un tipo sbagliato danno 400 `invalid_request` e niente cambia. Lo schema resta stretto.
- M10-T14-AC4: solo l'admin cambia il nome, in setup e in lobby, anche durante l'import. Un membro riceve 403, un non membro 404. Dopo l'avvio la risposta è 409 `draft_started`. In ogni caso di errore niente cambia. Un `PATCH` con il solo nome in lobby non manda messaggi.
- M10-T14-AC5: `GET /api/me/drafts` e i `drafts` di `GET /api/groups/:id` danno anche `name`. Le righe lette non cambiano (M10-T1-AC5).
- M10-T14-AC6: i messaggi nel canale usano il nome del draft: iscrizioni aperte, inizio, pick, round, fine, promemoria. Senza nome usano il nome del cubo; senza tutti e due, nessun nome. `@everyone`, `<@123>` e `[x](https://…)` nel nome non aggiungono menzioni né link. Un `PATCH` con `name` e `status: "lobby"` insieme manda il messaggio con il nome nuovo.
- M10-T14-AC7: `draftTitle(name, cubeName)` (shared, pura) dà il nome, se non è vuoto dopo il trim, altrimenti il nome del cubo, altrimenti `null`.
- M10-T14-AC8: in setup e in lobby l'admin vede in cima, sopra «Cubo», il campo «Nome del draft»: facoltativo, `maxlength=60`, il nome del cubo come suggerimento e il pulsante «Salva». «Salva», o Invio nel campo, manda un `PATCH`. Il titolo cambia subito e resta dopo un ricaricamento. Con il campo vuoto il titolo torna al nome del cubo, o a «Nuovo draft». Un errore mostra «Nome non salvato. Riprova.» e il testo resta. Durante l'invio «Salva» è disattivato. L'aggiornamento ogni 30 s non cancella il testo che si sta scrivendo.
- M10-T14-AC9: chi non è admin non vede il campo, e dopo l'avvio non lo vede nessuno. Il titolo è il nome del draft per tutti i membri, anche sul tavolo e a draft finito.
- M10-T14-AC10: «Nuovo draft» (pagina del playgroup) crea il draft con un tocco, come oggi (M10-T15-AC9), e apre la pagina con il campo in cima.
- M10-T14-AC11: in home («I tuoi draft»), nel menu («Draft in corso») e nella lista della pagina del gruppo si vede il nome del draft; senza nome, il nome del cubo. I nomi lunghi vanno a capo. A 390×844 nessuno scroll orizzontale; campo e «Salva» sono alti almeno 44 px. Con D-091 (M10-T33) il menu non c'è più.

### M10-T15 Menu solo navigazione

Design: D-066, D-065, D-067, D-069, A-066 (cambiano D-056, A-054, M10-T2-AC1/AC2, M10-T3-AC2..AC6, M10-T12-AC1..AC6, M2-T5-AC1, M10-T5-AC7/AC9); A-040, A-041; D-035, D-038. Dipende da: M10-T3, M10-T12, M10-T13 (file condivisi). Test: unit, int, e2e.

Si fa in tre parti: M10-T15a (menu, pagine nuove, pagina del playgroup, AC1–AC11), M10-T15b («playgroup» in tutti i testi, AC12–AC13) e M10-T15c (← e X coerenti, cornice, AC14–AC17; D-073, D-074). Gli AC restano `M10-T15-ACn`; il task è `done` dopo la parte c.

Parte a: menu e pagine

- ~~M10-T15-AC1: il menu ha solo voci di navigazione, in quest'ordine: «Home»; «Draft in corso», se ci sono draft (come M10-T3-AC1); la sezione «Playgroup», con un link per playgroup (il nome, verso `/g/<id>`) e poi «Crea playgroup» verso `/gruppi/nuovo`; «Impostazioni» verso `/impostazioni`; in fondo il pulsante «Esci». Il titolo «Playgroup» c'è anche senza playgroup.~~ Superato da D-091, vedi M10-T33.
- ~~M10-T15-AC2: nel menu non ci sono più «Nuovo draft», «Invita amici», «Statistiche», campi di testo, «Crea» né il fuso orario. Nessun link a `/g/<id>/stats`. Aprire il menu e toccarne una voce non manda `POST` né `PUT`.~~ Superato da D-091, vedi M10-T33.
- ~~M10-T15-AC3: le voci sono tutte uguali: una riga larga quanto il menu, alta almeno 44 px, stesso colore e peso del testo, «›» a destra nascosto agli screen reader. «Crea playgroup» ha anche un «+» a sinistra, nascosto: il nome accessibile resta «Crea playgroup». La voce della pagina corrente ha `aria-current="page"`, anche per `/gruppi/nuovo` e `/impostazioni`. Un tocco apre la pagina e chiude il menu.~~ Superato da D-091, vedi M10-T33.
- ~~M10-T15-AC4: in alto a destra del menu, al posto di «Chiudi», c'è una X: nome accessibile «Chiudi il menu», almeno 44×44 px, a fuoco quando il menu si apre. La X, Esc e un tocco sullo sfondo chiudono il menu e il focus torna su ☰. Nel menu non c'è più un pulsante con il testo «Chiudi».~~ Superato da D-091, vedi M10-T33.
- M10-T15-AC5: `/gruppi/nuovo` ha il titolo «Nuovo playgroup», il campo «Nome del playgroup» (massimo 60 caratteri, già a fuoco) e il pulsante «Crea». «Crea», o Invio nel campo, crea il playgroup con il nome senza spazi ai bordi e apre `/g/<id>`, che mostra il nome. «Indietro» dalla pagina del playgroup non riapre il modulo.
- M10-T15-AC6: con il nome vuoto o di soli spazi non parte nessuna richiesta e compare «Scrivi un nome per il playgroup.». Con un errore del server o di rete si resta sulla pagina, il nome resta e compare «Non è stato possibile creare il playgroup. Riprova.». I messaggi sono `role="alert"`. Durante l'invio «Crea» è disattivato: due tocchi fanno un solo `POST`.
- M10-T15-AC7: senza sessione, `/gruppi/nuovo` e `/impostazioni` mostrano «Entra con Discord». Dopo l'accesso si torna alla stessa pagina (D-038).
- M10-T15-AC8: `/impostazioni` ha il titolo «Impostazioni» e la sezione «Fuso orario» (A-040): mostra «Fuso orario: <fuso salvato>»; solo se il telefono è in un altro fuso mostra «Usa il fuso di questo telefono (<fuso>)», che lo salva con `PUT /api/me`; dopo il salvataggio il pulsante sparisce; un errore mostra «Non è stato possibile salvare il fuso orario.»; ricaricando la pagina non parte nessun `PUT` automatico.
- M10-T15-AC9: la pagina del playgroup segue quest'ordine (D-067): il nome (h1); «Draft» con la lista e «Nuovo draft»; il link «Statistiche»; «Membri (N)»; «Invita amici»; «Canale Discord», per ultimo. «Nuovo draft» crea il draft e apre `/d/<id>`. «Statistiche» apre `/g/<id>/stats` ed è alto almeno 44 px.
- M10-T15-AC10: dopo «Crea link d'invito», dove c'è `navigator.share`, accanto a «Copia link» compare «Condividi» (A-041): passa alla condivisione del telefono `{title: "DraftFromHome", text: "Entra nel playgroup <nome>", url}`; se chi tocca chiude il foglio non compare niente; se la condivisione fallisce il link si copia («Link copiato»), oppure si mostra selezionato («Copia il link a mano: è già selezionato.»). Senza `navigator.share` non c'è «Condividi» e «Copia link» resta come in M2-T5-AC1.
- M10-T15-AC11: a 390×844 non c'è scroll orizzontale nel menu (con draft in corso e un playgroup con un nome di 60 caratteri senza spazi), in `/gruppi/nuovo` (anche con un errore) e in `/impostazioni`. Ogni link, pulsante e campo è alto almeno 44 px. I nomi lunghi vanno a capo. Con D-091 (M10-T33) il menu non c'è più: vale per le pagine.

Parte b: «playgroup» ovunque (D-069, A-066)

- M10-T15-AC12: nessun testo visibile dell'app, nessun nome accessibile e nessun messaggio Discord dice più «gruppo» o «gruppi»: dicono «playgroup», maschile e invariabile. I nomi scelti dagli utenti restano come sono. Codice, API, rotte e documenti tecnici restano con «group».
- M10-T15-AC13: i testi principali diventano «I tuoi playgroup»; «Non sei ancora in un playgroup: crealo dal menu ☰ o apri un link d'invito.»; «Unisciti al playgroup»; «Invito a un playgroup»; «Playgroup non trovato»; «Solo il proprietario del playgroup può cambiare il canale.»; «Nessun canale collegato: chiedi al proprietario del playgroup di collegarlo.»; il messaggio Discord «Canale collegato al playgroup **X**. Qui arriveranno le notifiche dei draft.». Con D-091 (M10-T33) la frase «crealo dal menu ☰» non c'è più: c'è «+ Crea playgroup» (M10-T33-AC4).

Parte c: indietro, chiudi e cornice (D-073, D-074)

- M10-T15-AC14: ogni pagina sotto un'altra ha in alto a sinistra, prima del titolo, un solo link «← <pagina di arrivo>», con la stessa classe e lo stesso aspetto ovunque, alto almeno 44 px: «← Home» da `/g/<id>`, `/gruppi/nuovo`, `/impostazioni` e dalle pagine di errore; «← <nome del playgroup>» da `/d/<id>` e `/g/<id>/stats`; «← Tavolo» da pick, pool, mazzo, liste, partite e replay. La freccia è nascosta agli screen reader; il nome accessibile è «Torna alla home», «Torna al playgroup <nome>» o «Torna al tavolo» (A-069). Le pagine di errore sotto il tavolo (pick, pool, mazzo, partite, replay) portano a «← Tavolo»; le altre a «← Home». La pagina d'invito con sessione ha «← Home»; senza sessione nessuna freccia. La home non ha la freccia. La pagina del pick di un draft finito ora porta al tavolo (M10-T25-AC4).
- M10-T15-AC15: spariscono i link per tornare indietro in fondo o in mezzo alla pagina «Torna al tavolo», «Torna ai tuoi gruppi», «Torna al gruppo», «Torna alla home», «Vai al tavolo»: resta solo la freccia di AC14. Nella schermata del pick la freccia «← Tavolo» sostituisce «Torna al tavolo» in alto. Le azioni in avanti, come «Vai al tavolo» nella home (M10-T1-AC7), restano. La pagina del pick di un draft finito ora porta al tavolo (M10-T25-AC4).
- M10-T15-AC16: i pannelli sopra la pagina (menu ☰, «Le mie carte», la carta a schermo intero del pick) si chiudono con la stessa X in alto a destra: stesso componente, almeno 44×44 px, nome accessibile «Chiudi …» («Chiudi il menu», «Chiudi le mie carte», «Chiudi la carta»). Esc chiude il pannello e il focus torna su chi l'ha aperto. Non c'è più un pulsante con il testo «Chiudi» né «Torna alla vista d'insieme». Con D-091 (M10-T33) il menu non c'è più.
- M10-T15-AC17: con il viewport più largo di 480 px il contenuto dell'app sta in una colonna centrata larga al massimo 480 px, con bordo di 1 px nel colore dei divisori, angoli di 16 px e un'ombra leggera, su uno sfondo più scuro di quello della colonna. A 390×844 la colonna non ha bordo, angoli né ombra e occupa tutta la larghezza, senza scroll orizzontale; il contrasto dei testi resta almeno 4,5:1.

### M10-T16 Matita per rinominare il playgroup

Design: D-068, A-065; D-035, D-055; API dell'app. Dipende da: M10-T15. Test: int, e2e.

- M10-T16-AC1: `PATCH /api/groups/:id` con `{name}` cambia il nome del playgroup: toglie gli spazi ai bordi, non vuoto, massimo 60 caratteri (D-035). Risponde 200 con il playgroup aggiornato. Schema stretto: campi in più, tipo sbagliato, nome vuoto o troppo lungo danno 400 `invalid_request` e niente cambia.
- M10-T16-AC2: solo il proprietario cambia il nome. Un membro riceve 403 `forbidden`, un non membro e un playgroup che non esiste 404 `not_found`; senza sessione 401. In ogni caso di errore niente cambia. Nessun messaggio Discord.
- M10-T16-AC3: nella pagina del playgroup il proprietario vede accanto al nome (h1) un pulsante matita, nome accessibile «Cambia il nome», almeno 44×44 px; la matita è nascosta agli screen reader. Gli altri membri non la vedono.
- M10-T16-AC4: un tocco sulla matita mostra al posto del titolo il campo «Nome del playgroup» con il nome attuale, già a fuoco, `maxlength=60`, e i pulsanti «Salva» e «Annulla». «Salva», o Invio, manda il `PATCH`; il titolo mostra subito il nome nuovo e il focus torna sulla matita. «Annulla», o Esc, torna al titolo senza richieste.
- M10-T16-AC5: con il nome vuoto o di soli spazi non parte nessuna richiesta e compare «Scrivi un nome per il playgroup.». Con un errore del server o di rete il campo resta con il testo e compare «Nome non salvato. Riprova.». I messaggi sono `role="alert"`. Durante l'invio «Salva» è disattivato: due tocchi fanno un solo `PATCH`.
- M10-T16-AC6: dopo il salvataggio il nome nuovo si vede nel menu (sezione «Playgroup»), in home («I tuoi playgroup») e nella freccia «← <nome>» delle pagine del draft e delle statistiche, dopo un ricaricamento. A 390×844 con un nome di 60 caratteri senza spazi nessuno scroll orizzontale. Con D-091 (M10-T33) il menu non c'è più.

### M10-T17 Simboli di mana

Design: D-071, A-067; D-054. Dipende da: M10-T15. Test: unit, e2e.

- M10-T17-AC1: `parseManaCost(cost)` (web, pura) divide un costo come `{2}{W}{U}` in simboli. Riconosce W, U, B, R, G, C, i numeri da 0 a 20, X, gli ibridi (`{W/U}`, `{2/W}`), i phyrexiani (`{W/P}`, `{W/U/P}`), la neve `{S}`. Un simbolo che non conosce resta un pezzo di testo con le graffe. Un costo vuoto dà una lista vuota. Le carte a due facce con « // » danno due costi separati; a schermo li separa «//», nella lettura «oppure».
- M10-T17-AC2: `manaCostLabel(cost)` dà la lettura per esteso in italiano, per esempio «2, bianco, blu»; ibridi «bianco o blu»; phyrexiani «bianco phyrexiano»; X «X»; neve «neve»; incolore «incolore».
- M10-T17-AC3: nella vista a lista di «Le mie carte» e ovunque l'app mostra un costo (pool, mazzo, la carta di testo quando manca l'immagine) il costo è una fila di simboli SVG dentro l'app, alti come il testo. Nessuna richiesta di rete per i simboli. Il testo `{W}` non si vede più, salvo per i simboli sconosciuti.
- M10-T17-AC4: per gli screen reader il costo ha il nome di `manaCostLabel` e i singoli simboli sono nascosti. I simboli colorati si distinguono sullo sfondo chiaro (contorno o cerchio come nelle carte). A 390×844 un costo lungo (`{X}{X}{W}{W}{U}{U}{B}{B}`) non crea scroll orizzontale.
- M10-T17-AC5: la provenienza dei glifi (font «Mana» di Andrew Gioia, SIL OFL 1.1; simboli © Wizards of the Coast) è scritta nel file dei simboli, come per D-054.

### M10-T18 Filtro e ordinamento in «Le mie carte»

Design: D-072, A-068; D-049, A-023. Dipende da: M10-T17. Test: unit, e2e.

- M10-T18-AC1: `cardTypes(typeLine)` (web, pura) dà i tipi della faccia anteriore tra Creatura, Istantaneo, Stregoneria, Artefatto, Incantesimo, Planeswalker, Terra, Battaglia, letti dalla riga del tipo in inglese di Scryfall (Creature, Instant, Sorcery, Artifact, Enchantment, Planeswalker, Land, Battle). «Artifact Creature — Golem» dà Artefatto e Creatura.
- ~~M10-T18-AC2: sopra la lista di «Le mie carte» una riga di bottoni (`aria-pressed`), uno solo attivo: «Tutte (N)», poi solo i tipi presenti nel pool con il loro numero, in quest'ordine: «Creature», «Istantanei», «Stregonerie», «Artefatti», «Incantesimi», «Planeswalker», «Terre», «Battaglie». Il default è «Tutte». Una carta con più tipi compare in ognuno.~~ Superato da D-081, vedi M10-T24.
- ~~M10-T18-AC3: il filtro vale nella vista a lista e in quella a immagini, e resta quando si cambia vista. Si azzera quando il dialog si chiude.~~ Superato da D-081, vedi M10-T24.
- M10-T18-AC4: due bottoni di ordinamento, «A–Z» e «Costo» (`aria-pressed`); un tocco su quello attivo torna all'ordine di oggi (A-023). «A–Z» ordina per nome (ordine italiano, senza distinguere maiuscole); «Costo» per valore di mana crescente, a parità per nome. Vale in tutte e due le viste.
- M10-T18-AC5: a 390×844 la riga di «Ordina» non crea scroll orizzontale della pagina (può andare a capo o scorrere da sola); ogni bottone è alto almeno 44 px. Nessuna richiesta al server per filtrare o ordinare.








