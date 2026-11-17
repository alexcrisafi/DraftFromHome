# App Draft MTG asincrono – Design tecnico v1

Documento online: https://claude.ai/artifact/GVEhy8byJSJUuR65mWzNzE
Copia del 7 novembre 2026. In caso di differenze, vale il documento online.

La v1 gira gratis su Cloudflare Workers con il database D1. Usa Discord per il login e per le notifiche nel canale del gruppo. Questo documento completa i requisiti v1 (`01-requisiti-v1.md`).

## Architettura

![Architettura v1: un Worker, un database, tre servizi esterni (Discord, CubeCobra, Scryfall)](architettura.png)

Il browser legge il cubo da CubeCobra e carica le immagini da Scryfall. Il Worker parla con Discord e con l'API di Scryfall. Discord avvisa i giocatori nel canale, e i giocatori aprono l'app dal link nel messaggio.

## Hosting gratuito

Scelta: Cloudflare Workers con D1 e Cron Triggers. Il piano è gratuito, non va in pausa e permette un promemoria ogni ora.

| Opzione | Cosa dà gratis | Limite che conta per noi | Esito |
| --- | --- | --- | --- |
| Cloudflare Workers + D1 | 100.000 richieste al giorno. D1: 500 MB per database, 5 GB in totale, 5 milioni di righe lette e 100.000 scritte al giorno. 5 Cron Triggers. File statici gratis e senza limite. | 10 ms di CPU per richiesta. L'attesa di rete e del database non conta come CPU. | Scelta per la v1 |
| Vercel Hobby + Neon Free | Vercel: 1.000.000 di invocazioni e 4 ore di CPU attiva al mese. Neon: 1 GB per progetto e 100 CU-ore al mese. | Il cron gira solo una volta al giorno, con ±59 minuti di precisione. Solo uso personale e non commerciale. Neon sospende il database dopo 5 minuti senza attività. | Alternativa |
| Render Free | 750 ore di istanza al mese. | Il servizio si spegne dopo 15 minuti senza traffico. Il riavvio richiede circa un minuto. Il Postgres gratuito scade dopo 30 giorni. | Scartato |
| Supabase Free | Postgres gestito. | Il progetto va in pausa se ha poca attività in una settimana. | Scartato |
| Fly.io, Railway | Niente di stabile. | Fly.io non ha un piano gratuito per i nuovi utenti. Railway dà credito solo nel primo mese, poi costa 1 $ al mese. | Scartato |

Perché Cloudflare:

- Il carico è minimo: un gruppo di amici fa poche centinaia di richieste al giorno.
- Il cron orario manda i promemoria; un secondo cron ogni 5 minuti fa l'autopick (DEV-015). Su Vercel Hobby il cron gira solo una volta al giorno.
- Il database non va in pausa e non scade.
- Lo stesso Worker serve l'app web come file statici e le API.

Vincolo da rispettare: ogni richiesta deve usare meno di 10 ms di CPU. L'import del cubo è il punto critico. Dividere l'import in lotti piccoli (sezione Import del cubo).

Stack: TypeScript, Hono per le API, D1 con Drizzle ORM, frontend statico in React (deciso).

## Modello dati

Il database è D1 (SQLite). La tabella `picks` è il registro delle decisioni: lo stato del draft si calcola sempre da `picks`, dal `seed` e dalla configurazione (sezione Motore del draft). Il server non salva code, pacchetti o contatori.

| Tabella | Campi principali | Note |
| --- | --- | --- |
| `users` | `id`, `discord_id`, `username`, `display_name`, `avatar`, `timezone` | Il server crea la riga al primo login. `timezone` è un fuso IANA, letto dal browser a ogni login. Valore iniziale: `Europe/Rome`. |
| `sessions` | `id`, `user_id`, `expires_at` | Sessione dell'app dopo il login. |
| `groups` | `id`, `name`, `owner_user_id`, `discord_guild_id`, `discord_channel_id`, `webhook_id`, `webhook_token`, `webhook_status`, `created_at` | Un canale per gruppo. Il server cifra `webhook_token`. `webhook_status`: `ok` o `invalid` (DEV-001). |
| `group_members` | `group_id`, `user_id`, `joined_at` | Chiave primaria: `group_id` + `user_id`. |
| `group_invites` | `token`, `group_id`, `created_by`, `expires_at`, `revoked_at`, `draft_id` | Link d'invito al gruppo. `revoked_at` è vuoto finché l'invito è valido (DEV-002). `draft_id` porta, dopo l'ingresso, alla lobby di quel draft (D-095, DEV-023). |
| `drafts` | `id`, `group_id`, `name`, `admin_user_id`, `admin_plays`, `status`, `cubecobra_id`, `cube_name`, `cube_synced_at`, `players`, `packs_per_player`, `pack_size`, `picks_per_pass`, `seed`, `created_at`, `started_at`, `finished_at` | `status`: `setup`, `lobby`, `running`, `done`. In setup l'admin importa il cubo e configura il draft. In lobby i membri si iscrivono. Il `seed` è casuale e fissato all'avvio. `players` si scrive all'avvio con il numero di iscritti (D-050); prima vale un segnaposto che non si legge (DEV-013). `name` è il nome del draft scelto dall'admin, `NULL` se non c'è (D-064, DEV-016). |
| `draft_players` | `draft_id`, `user_id`, `seat_no`, `joined_at`, `last_reminder_at` | `seat_no` è vuoto fino all'avvio, poi è casuale. |
| `cube_cards` | `draft_id`, `card_idx`, `scryfall_id`, `oracle_id`, `name`, `mana_cost`, `type_line`, `cmc`, `colors`, `image_url`, `back_image_url` | Copia del cubo. Ogni sincronizzazione la sostituisce. Dopo l'avvio è bloccata. |
| `picks` | `id`, `draft_id`, `seat_no`, `seat_pick_no`, `slot`, `round`, `pack_origin_seat`, `pick_no`, `card_idx`, `created_at` | Una riga per carta presa. Unicità: `draft_id` + `seat_no` + `seat_pick_no` + `slot`, e `draft_id` + `card_idx`. `slot` va da 0 a `picks_per_pass − 1`. L'ordine di `id` è l'ordine dei pick. |
| `deck_cards` | `draft_id`, `user_id`, `card_idx`, `zone` | `zone`: `main` o `side`. |
| `decks` | `draft_id`, `user_id`, `basics`, `updated_at` | `basics`: terre base per colore, in JSON. |
| `matches` | `id`, `draft_id`, `home_user_id`, `away_user_id`, `status`, `games_home`, `games_away`, `games_draw`, `reported_by`, `reported_at`, `edited_by_admin_at` | `status`: `pending`, `reported`, `not_played`. Il giocatore di casa è il primo dell'abbinamento. |

La classifica e le statistiche sono query su `picks`, `deck_cards` e `matches`. Non hanno tabelle proprie.

Indici principali: `picks (draft_id, id)`, `matches (draft_id)`, `deck_cards (card_idx)`, `cube_cards (oracle_id)`. Per le statistiche tra draft diversi la chiave della carta è `oracle_id`, che resta uguale tra stampe diverse.

Perché `picks` basta per la concorrenza: la coda di una sedia cambia in testa solo per i pick di quella sedia. Le altre sedie aggiungono pacchetti solo in fondo. Quindi due pick di sedie diverse non sono mai in conflitto. Due pick della stessa sedia (doppio tocco) hanno lo stesso `seat_pick_no`: il vincolo di unicità rifiuta il secondo.

## Motore del draft

Il motore è un modulo TypeScript puro, senza accesso al database. Lo usano il Worker e il browser. Con gli stessi dati d'ingresso dà sempre lo stesso stato: `stato = replay(config, seed, cube_cards, picks)`.

### Idee prese da CubeCobra

Il motore di CubeCobra (`packages/utils/src/drafting/draftEngine.ts`) usa lo stesso schema: una coda di pacchetti per sedia. Prendiamo due idee:

- Passi nel pacchetto. Ogni pacchetto ha una lista di passi, `pick` e `pass`. Chi ha il pacchetto esegue il passo successivo. CubeCobra ha anche `trash`, `pickrandom` e `trashrandom`, che nella v1 non servono.
- Motore deterministico. Il database salva solo le decisioni. Lo stato si ricostruisce rigiocandole. Così il replay pick per pick è gratuito.

La parte asincrona tra persone è nostra: in CubeCobra il draft gira nel browser contro i bot.

### Avvio

1. Contare gli iscritti N: devono essere da 2 a 8 (D-050). Controllare che `N × packs_per_player × pack_size` sia minore o uguale al numero di carte del cubo. Se il controllo fallisce, bloccare l'avvio e mostrare quante carte mancano. `players` = N.
2. Creare `seed` con `crypto.getRandomValues` e salvarlo in `drafts`.
3. Assegnare i `seat_no` in ordine casuale, con un generatore pseudo-casuale inizializzato da `seed`.
4. Mettere `status = running` e `started_at`.
5. Mandare nel canale il messaggio di inizio, con la menzione di tutti i giocatori.

Il server non salva i pacchetti. Il motore li ricalcola: mescola gli indici di `cube_cards` con il generatore inizializzato da `seed` e li divide in pacchetti da `pack_size`. Il pacchetto del round r della sedia s è sempre lo stesso.

### Passi di un pacchetto

Con `picks_per_pass = n`, i passi sono n volte `pick` e poi `pass`, ripetuti finché il pacchetto è vuoto. `pack_size` è sempre un multiplo esatto di n, quindi ogni pick prende esattamente n carte. Esempio: n = 2 e 14 carte danno 7 gruppi da 2 (D-023).

### Round e barriera

1. All'inizio del round r, ogni sedia riceve il proprio pacchetto del round r.
2. Dopo un gruppo di pick, il pacchetto va in fondo alla coda della sedia vicina. Nei round dispari la vicina è `seat_no + 1`, nei round pari `seat_no − 1`, modulo `players`.
3. Il round r + 1 inizia solo quando tutti i pacchetti del round r sono vuoti. Questa barriera viene dal replay: non è una scrittura separata.
4. Dopo l'ultimo round, il server mette `status = done` e `finished_at` e crea le partite.

Dentro un round non serve una barriera per ogni pick. Una sedia riceve un pacchetto solo quando la vicina lo passa, come nel draft dal vivo.

### Pick: procedura del server

1. Leggere `drafts`, gli indici di `cube_cards` e i `picks` del draft.
2. Calcolare lo stato con il motore.
3. Controllare che la sedia abbia un pacchetto in testa, che le carte siano nel pacchetto e che il numero di carte sia giusto.
4. Scrivere le righe in `picks` in un solo `batch`. `seat_pick_no` = decisioni già fatte dalla sedia + 1.
5. Se il vincolo di unicità rifiuta il `batch`, D1 annulla tutto e il server risponde `409`. Il client ricarica il pacchetto.
6. Dopo il commit, leggere dal log solo `seat_no` e `seat_pick_no` (D-051). Il «giro» G è il minimo, sulle sedie, delle decisioni fatte. Se la decisione fa salire G a w, con D = `pack_size / picks_per_pass`: se w è l'ultima decisione del draft, «draft finito»; se w è multiplo di D, messaggio del nuovo round; altrimenti «Tutti hanno scelto il pick k» con k = w − (round−1)·D. Nessun «tocca a te» per il singolo giocatore.
7. Se il draft è finito, aggiornare `drafts` e creare le partite.

Tempi d'attesa: un pacchetto arriva in una coda al `created_at` del pick che lo passa. All'inizio di un round, arriva al `created_at` dell'ultimo pick del round precedente. Il tempo d'attesa sulla sedia è `ora − arrivo` del pacchetto in testa.

Costo: un draft con 8 giocatori e 3 pacchetti da 15 carte ha 360 righe in `picks`. Il replay è un ciclo su 360 righe, molto sotto i 10 ms di CPU.

### Test del motore

Il motore è il cuore dell'app. Scriverlo con i test prima del resto. Casi minimi:

- pick 1 e pick 2, con pacchetti di carte pari e dispari;
- direzione che si inverte a ogni round;
- barriera: una sedia veloce non apre il round successivo;
- più pacchetti in coda, in ordine di arrivo;
- doppio tocco: il secondo pick è rifiutato;
- replay: lo stesso ingresso dà sempre lo stesso stato.

## Integrazione Discord

Discord serve a due cose: il login (OAuth2) e le notifiche nel canale del gruppo (webhook). L'app non usa un bot. Un webhook non richiede un bot e non richiede una connessione permanente.

### Login con OAuth2

1. L'utente tocca «Entra con Discord».
2. Il server crea uno `state` casuale e lo salva in un cookie.
3. Il server reindirizza a `https://discord.com/oauth2/authorize` con `response_type=code`, `scope=identify`, `state` e `redirect_uri`.
4. Discord rimanda a `redirect_uri` con `code`, `state` e `iss`.
5. Il server controlla che `state` sia uguale al cookie e che `iss` sia `https://discord.com`. Se un controllo fallisce, il server rifiuta il login.
6. Il server scambia `code` con una `POST` a `https://discord.com/api/oauth2/token`. Il corpo deve essere `application/x-www-form-urlencoded`. JSON non è accettato.
7. Il server chiama `GET /users/@me` con il token e legge `id`, `username`, `global_name` e `avatar`.
8. Il server crea o aggiorna la riga in `users` e apre la sessione dell'app.

Il server non salva il token di Discord. Lo usa solo per leggere l'identità al login.

### Collegare il canale del gruppo

Il proprietario del gruppo collega il canale una sola volta (D-055), con lo scope `webhook.incoming`:

1. Il server reindirizza il proprietario a Discord con `scope=webhook.incoming`.
2. Discord gli chiede di scegliere il server e il canale.
3. La risposta del token contiene `webhook.id`, `webhook.token` e `channel_id`.
4. Il server cifra `webhook.token` e salva i dati nel gruppo, insieme a `guild_id` e `channel_id`. Tutti i draft del gruppo usano questo webhook.

Alternativa più semplice: il proprietario del gruppo, con il permesso su Discord, crea il webhook nelle impostazioni del canale e incolla l'URL nell'app.

Permessi: l'endpoint Create Webhook di Discord richiede `MANAGE_WEBHOOKS` («Gestisci webhook»). La pagina OAuth2 non lo dice in modo esplicito per `webhook.incoming`: verificarlo nella milestone 0. Ogni autorizzazione crea un webhook nuovo.

> WARNING: Non scrivere `webhook_token` nei log e non mandarlo al client. Chi ha l'URL del webhook può scrivere nel canale del gruppo.

### Messaggi nel canale

Il server manda i messaggi con `POST /webhooks/{webhook.id}/{webhook.token}?wait=true`. Esempio di messaggio del pick (D-051):

```json
{
  "content": "Tutti hanno scelto il pick 3! Via al pick 4 (round 2 di 3) nel draft **Cubo di Alex**. <@123456789> <@987654321> [Apri il draft](https://example.workers.dev/d/abc)",
  "allowed_mentions": { "parse": [], "users": ["123456789", "987654321"] }
}
```

- `<@id>` è il formato della menzione. Il giocatore riceve la notifica di Discord.
- `allowed_mentions.users` limita le menzioni ai giocatori scelti. Così un nome di carta o di draft non può menzionare altre persone.
- `content` accetta al massimo 2000 caratteri.

Tipi di messaggio (D-051, D-058): iscrizioni aperte, draft iniziato, pick completato da tutti, promemoria, nuovo round, draft finito, draft eliminato (D-077, senza link e senza menzioni). «Iscrizioni aperte» menziona i membri del gruppo tranne l'admin (A-049, al massimo 50, A-050). Inizio, pick e round menzionano tutti i giocatori; la fine nessuno (A-036); i promemoria solo i ritardatari. Ogni nuova iscrizione manda «<@id> si è unito al draft "Nome"» (da solo) o «<@id> è stato aggiunto al draft "Nome"» (aggiunto dall'admin): senza link, menziona solo quella persona, notte silenziosa col suo fuso; ripetizioni, uscite e rimozioni non mandano niente (D-096, A-081, A-082).

### Promemoria e fascia notturna

Il Cron Trigger gira ogni ora, al minuto 0 (`0 * * * *`):

1. Per ogni draft in `running`, calcolare lo stato con il motore.
2. Per ogni sedia con la coda non vuota, prendere il più recente tra l'arrivo del pacchetto in testa, `last_reminder_at` e l'ultima scelta della sedia (A-027, deciso da Alex l'8/11).
3. Se sono passate almeno 4 ore, calcolare l'ora locale del giocatore con `Intl.DateTimeFormat` e `users.timezone`.
4. Se l'ora locale è tra le 00:00 e le 07:59, saltare la sedia. Il cron delle 08:00 locali la prende.
5. Mandare un solo messaggio per draft, con le menzioni delle sedie scelte.

Una sedia con il pacchetto in testa già aperto non riceve promemoria (A-060). Il testo è «Hey @a, devi aprire il pacchetto nel draft X!», al plurale «dovete» con più ritardatari.

### Timer e autopick (D-059, DEV-015)

La prima `GET /pack` apre il pacchetto in testa (`draft_players.open_pick_no`, `opened_at`) e fa partire 15 minuti. Solo il link alla pagina del pick e il tocco su «Apri il prossimo pacchetto» aprono un pacchetto: il controllo ogni 30 s, il ritorno in primo piano e le ricariche dopo un 409 usano `GET /pack?peek=1`, che non scrive (D-076). Allo zero l'app sceglie al posto del giocatore con `autopickChoice` del motore (elo di CubeCobra, bonus colore, creature, poi magie, poi terre, poi il seed). L'autopick parte in tre modi: `POST /autopick` dalla pagina del pick, `GET /pack` con il timer scaduto, e un secondo Cron Trigger ogni 5 minuti (`*/5 * * * *`) per chi ha chiuso l'app. Il cron legge l'indice parziale sui timer aperti, fa al massimo `MAX_AUTOPICKS_PER_RUN` autopick per giro e un draft che dà errore non blocca gli altri. L'indice UNIQUE dei pick garantisce una sola scelta anche in gara. Il canale riceve «Tempo scaduto per X nel draft Y: l'app ha scelto al suo posto.».
6. Aggiornare `last_reminder_at` per quelle sedie.

Fuso orario: il browser legge `Intl.DateTimeFormat().resolvedOptions().timeZone` a ogni login e lo manda al server. Workers supporta l'API `Intl`. Un test nella milestone 0 conferma che i fusi IANA funzionano.

Notte (A-001, A-042): se almeno un giocatore del draft è nella fascia notturna, il server manda i messaggi del draft (inizio, pick, round, fine) con il flag `SUPPRESS_NOTIFICATIONS` (valore 4096). Per «iscrizioni aperte» contano i membri menzionati, non l'admin (A-049). Il messaggio resta nel canale, ma il telefono non suona. Execute Webhook accetta questo flag.

### Rate limit

Il volume è basso, ma il server deve rispettare i limiti:

1. Leggere gli header `X-RateLimit-*` di ogni risposta. In V1 non si leggono (DEV-009).
2. Se la risposta è `429`, aspettare `retry_after` secondi prima di riprovare. In V1: al massimo 10 s, al massimo 3 nuovi tentativi (DEV-009).
3. Se il webhook risponde `404`, non usarlo più. Segnare il gruppo e chiedere ai membri di collegare di nuovo il canale.

Discord blocca per un tempo l'IP che fa troppe richieste non valide (`401`, `403`, `429`). Il limite è 10.000 richieste ogni 10 minuti.

## Import del cubo

L'import copia il cubo nel draft in lotti piccoli. Ogni lotto resta sotto i 10 ms di CPU del piano gratuito.

### CubeCobra

CubeCobra ha un'API pubblica, gratuita e documentata per chi costruisce strumenti esterni ([API Docs](https://cubecobra.com/help/apidocs)). L'endpoint per noi è `GET /cube/api/cubeJSON/:id`. Verificato nel codice sorgente al commit del 2 novembre 2026.

| Proprietà | Valore |
| --- | --- |
| CORS | `Access-Control-Allow-Origin: *`. Il browser può chiamarlo direttamente. |
| Rate limit | 100 richieste al minuto per IP. Su `429`, aspettare e riprovare. |
| Autenticazione | Nessuna. Il cubo deve essere pubblico o non in elenco. Un cubo privato risponde `404`. |
| Id del cubo | UUID, short ID o slug personalizzato. |
| Buone pratiche | Mandare un User-Agent che identifica l'app. Tenere la risposta in cache. |

Campi da leggere per ogni carta di `cards.mainboard`:

- `details.scryfall_id`, `details.name`, `details.type`, `details.cmc`, `details.colors`, `details.parsed_cost`, `details.layout`.
- `imgUrl` e `imgBackUrl`: immagini personalizzate del proprietario del cubo. Nella v1 non si usano: le immagini vengono solo da Scryfall (D-024).
- Non usare `details.image_normal`. Può puntare al CDN di CubeCobra. Le immagini vengono da Scryfall.

Procedura:

1. Leggere l'id dal link dell'admin, per esempio `https://cubecobra.com/cube/list/<id>`.
2. Il browser dell'admin chiama `GET https://cubecobra.com/cube/api/cubeJSON/<id>`.
3. Il browser legge `cards.mainboard` e ignora gli altri board.
4. Il browser estrae solo i campi sopra e manda la lista compatta al Worker con `POST /api/drafts/:id/import`.
5. Il Worker salva una riga in `cube_cards` per ogni carta. Un duplicato è una riga ripetuta.

Perché il browser: il JSON contiene tutti i dettagli di ogni carta e un cubo grande pesa molto. Analizzarlo nel Worker può superare i 10 ms di CPU. Il browser non ha questo limite. Il rate limit si applica all'IP dell'admin, non al Worker.

Alternativa: `GET /cube/api/cubelist/:id` dà solo i nomi del mainboard, uno per riga.

### Scryfall

Scryfall è il fornitore dei dati e delle immagini delle carte nella v1. Il codice lo usa solo attraverso un'interfaccia (`CardCatalog`), così un giorno si può cambiare fornitore senza toccare import, motore e interfaccia (D-025).

1. Raggruppare le carte in lotti di massimo 75.
2. Per ogni lotto, chiamare `POST https://api.scryfall.com/cards/collection` con `identifiers`. Usare come identificativo lo `scryfall_id` che arriva da CubeCobra.
3. Mandare sempre gli header `User-Agent: MtgDraftApp/0.1` e `Accept: application/json`. Senza questi header, Scryfall può rifiutare la richiesta.
4. Aspettare 50–100 ms tra due richieste.
5. Leggere gli identificativi non trovati da `not_found`. Mostrarli all'admin prima dell'avvio. Nella v1 queste carte non entrano nel draft (D-024).
6. Salvare nome, costo, tipo, colori e URL delle immagini in `cube_cards`.

Il browser dell'admin guida anche questa fase. Chiama `POST /api/drafts/:id/import` finché il server risponde `done`. Ogni chiamata fa una sola richiesta a Scryfall e scrive al massimo 75 righe.

### Immagini

- Usare `image_uris.normal`. Per le carte a due facce, usare `card_faces[].image_uris`.
- Il browser carica le immagini direttamente da `cards.scryfall.io`. Questo dominio non ha rate limit.
- Non tagliare, coprire, deformare o filtrare le immagini. Non aggiungere loghi. Il nome dell'artista e il copyright devono restare visibili.
- Non mettere i dati di Scryfall dietro un pagamento. L'app è gratuita, quindi la regola è rispettata.
- Scryfall chiede di tenere i dati in cache per almeno 24 ore. La copia in `cube_cards` rispetta questa richiesta.

## Mazzi, partite e classifica

### Mazzi

Dopo il draft, ogni giocatore segna le carte del main e il numero di terre base per colore. Le altre carte sono side. Il server salva `deck_cards` e `decks`. Le statistiche sui mazzi usano solo i mazzi segnati.

### Partite

Alla fine del draft il server crea le partite, tutti contro tutti:

1. Ordinare i giocatori per `seat_no`.
2. Generare i turni con il metodo del cerchio. Con un numero dispari di giocatori, a ogni turno uno riposa.
3. In ogni coppia, il primo giocatore è `home_user_id`.

Con n giocatori ci sono n × (n − 1) / 2 partite. Esempio: 8 giocatori fanno 28 partite.

### Risultati

1. Un giocatore della partita manda le game vinte da ciascuno e le game patte.
2. Il server esegue `UPDATE matches SET … WHERE id = ? AND status = 'pending'`.
3. Se l'aggiornamento cambia 0 righe, il risultato c'è già: il server risponde `409` e mostra il risultato salvato.
4. L'admin del draft può cambiare un risultato in ogni momento. Il server salva `edited_by_admin_at`.
5. Il pulsante «non giocato» mette `status = not_played`. La partita non entra in classifica né nelle statistiche.

D1 esegue le scritture una alla volta. Due inserimenti non sono mai davvero simultanei: vince sempre il primo. La regola del giocatore di casa non serve, salvo decisione diversa (domande aperte).

### Classifica del draft

| Valore | Calcolo |
| --- | --- |
| Punti | 3 per vittoria, 1 per pareggio, 0 per sconfitta |
| Vittoria | più game vinte dell'avversario |
| Percentuale game vinte | game vinte ÷ game giocate, patte incluse |
| Ordine | punti, poi percentuale game vinte, poi scontro diretto se i pari sono esattamente due e la loro partita ha un vincitore (A-025, deciso da Alex l'8/11); altrimenti rank condiviso (1, 1, 3) |

La classifica è una query su `matches` con `status = 'reported'`.

## Statistiche

Le statistiche sono query sui draft in `done`. La chiave della carta è `oracle_id`. Proposta per la v1, da confermare:

| Statistica | Dati usati |
| --- | --- |
| Posizione media di pick di ogni carta | `picks`, `cube_cards` |
| Carte prese più spesso come primo pick | `picks` con `pick_no = 1` |
| Colori dei mazzi di ogni giocatore | `deck_cards`, `cube_cards.colors` |
| Record e percentuale game vinte di ogni giocatore nel tempo | `matches` |
| Percentuale di vittorie per coppia di colori | `deck_cards`, `matches` |
| Percentuale di vittorie delle carte giocate nel main | `deck_cards`, `matches` |

Il motore deterministico dà anche il replay di un draft concluso, pick per pick, senza dati in più.

## API dell'app

Le API sono REST e JSON, nello stesso Worker dell'app. Il draft è asincrono, quindi non servono WebSocket. Quando l'app è aperta, il client legge `/table` ogni 30 secondi e quando la pagina torna in primo piano.

| Metodo e percorso | Chi può chiamarlo | Cosa fa |
| --- | --- | --- |
| `GET /auth/discord/login` | Tutti | Avvia il login con Discord. |
| `GET /auth/discord/callback` | Tutti | Completa il login e crea la sessione. |
| `POST /auth/logout` | Utente | Chiude la sessione. |
| `PUT /api/me` | Utente | Salva il fuso orario che il browser manda dopo il login. |
| (tutte) | — | Gli utenti in `/api/me`, nei `members` del gruppo e nei `players` del draft hanno anche `avatarUrl` (CDN di Discord, 128 px, oppure `null`), costruito dal server (D-078, DEV-020). |
| `POST /api/groups` | Utente | Crea un gruppo. Chi lo crea è il proprietario e il primo membro. |
| `GET /api/groups/:id` | Membro | Membri, canale collegato (stato, id di server e canale, mai il webhook), draft in corso e conclusi. |
| `PATCH /api/groups/:id` | Proprietario del gruppo (D-068) | Cambia il nome del gruppo `{name}`: stesse regole della creazione (D-035). Nessun messaggio Discord (DEV-018). |
| `GET /auth/discord/webhook?group=:id` | Proprietario del gruppo (D-055) | Collega il canale del gruppo con `webhook.incoming`. |
| `PUT /api/groups/:id/webhook` | Proprietario del gruppo (D-055) | Piano B: salva l'URL di un webhook Discord incollato dal proprietario (DEV-003). |
| `POST /api/groups/:id/invites` | Membro | Crea un link d'invito al gruppo. |
| `DELETE /api/groups/:id/invites/:token` | Proprietario del gruppo, autore dell'invito | Revoca l'invito (DEV-002). |
| `POST /api/drafts/:id/invites` | Membro | Crea un invito al playgroup legato al draft in lobby (D-095). |
| `GET /api/invites/:token` | Utente | Dice playgroup, draft e se l'utente è già membro (DEV-023). |
| `POST /api/invites/:token/join` | Utente | Entra nel gruppo; risponde `{groupId, draftId}`. |
| `POST /api/groups/:id/drafts` | Membro | Crea un draft in `setup`. Chi lo crea è l'admin. |
| `POST /api/drafts/:id/import` | Admin | Riceve la lista del cubo dal browser, poi completa con Scryfall un lotto di 75 carte a ogni chiamata. Si può ripetere fino all'avvio. |
| `PATCH /api/drafts/:id` | Admin | Cambia la configurazione prima dell'avvio. |
| `DELETE /api/drafts/:id` | Admin | Elimina il draft in ogni stato, senza recupero (D-077, DEV-019). `204`; `403` a un membro non admin, `404` a chi non è membro o se il draft non c'è. |
| `POST /api/drafts/:id/join` | Membro | Si iscrive al draft. `DELETE` sullo stesso percorso ritira l'iscrizione prima dell'avvio. |
| `POST /api/drafts/:id/players` | Admin | Iscrive un membro del playgroup (`{ userId }`, schema stretto; altro utente: 400 `invalid_request`). Solo in lobby; come `POST /join` risponde `{ players }`, 409 `draft_full` se pieno, 200 se già iscritto (D-096). |
| `DELETE /api/drafts/:id/players/:userId` | Admin | Toglie un giocatore, in setup e in lobby; 409 `draft_started` dopo l'avvio; 200 se non iscritto. Risponde `{ players }`. |
| `POST /api/drafts/:id/start` | Admin | Controlla configurazione e iscritti, crea `seed` e sedie, avvia il draft. |
| `GET /api/drafts/:id/table` | Membro | Sedie, code, tempi d'attesa e barra informazioni. Per ogni sedia con un pacchetto aperto, la scadenza del timer (`deadline`, D-060, M10-T9-AC28). Solo numeri, nessun nome di carta. |
| `GET /api/drafts/:id/pack` | Giocatore | Il pacchetto in testa alla propria coda e il `seat_pick_no` atteso. La prima lettura apre il pacchetto e fa partire il timer di 15 minuti: `openedAt`, `deadline`, `now` (D-059, DEV-015). Con `?peek=1` non apre e non fa l'autopick: dà il pacchetto solo se è già aperto e nel tempo, altrimenti `{pack: null, queued}` (D-076). |
| `POST /api/drafts/:id/picks` | Giocatore | Registra il pick: `seat_pick_no` e `card_idx`. Risponde `{pack: null, picked, queued}`: il pacchetto successivo si apre solo con `GET /pack` (D-059). |
| `GET /api/drafts/:id/pool` | Giocatore | Le proprie carte. Con `.txt` dà la lista in testo, una carta per riga. |
| `PUT /api/drafts/:id/deck` | Giocatore | Salva main, side e terre base. |
| `GET /api/drafts/:id/pools` | Admin | Le liste di tutti i giocatori (sezione Permessi). |
| `GET /api/drafts/:id/matches` | Membro | Partite e risultati. |
| `POST /api/matches/:id/result` | Giocatore della partita, admin | Inserisce il risultato. L'admin può anche cambiarlo. |
| `POST /api/matches/:id/not-played` | Giocatore della partita, admin | Segna la partita come non giocata. |
| `GET /api/drafts/:id/standings` | Membro | Classifica del draft. |
| `GET /api/drafts/:id/replay` | Membro | Replay pick per pick, solo con il draft in `done`. A torneo non finito il giocatore riceve solo i propri pick (`scope: "mine"`) e chi non gioca `409 tournament_not_done`; a torneo finito tutte le sedie (`scope: "all"`, D-086). |
| `GET /api/groups/:id/stats` | Membro | Statistiche dei draft del gruppo. |

## Permessi e sicurezza

Il server controlla ogni permesso. Il client mostra solo i dati che il server manda.

### Chi vede cosa

| Azione o dato | Membro del gruppo | Giocatore del draft | Admin del draft |
| --- | --- | --- | --- |
| Stato del tavolo (`/table`) | Sì, solo numeri | Sì, solo numeri | Sì, solo numeri |
| Proprio pacchetto e proprio pool | — | Sì | Sì, se gioca |
| Pool degli altri (`/pools`) | No | No | Se gioca: solo con il draft in `done`. Se non gioca: sempre |
| Replay | A torneo finito (D-086) | I propri pick con il draft in `done`; tutti a torneo finito | Come giocatore se gioca; altrimenti a torneo finito |
| Configurare, sincronizzare il cubo, avviare | No | No | Sì, prima dell'avvio |
| Inserire un risultato | No | Solo nelle proprie partite, una volta | Sempre, anche per cambiarlo |
| Collegare il canale del gruppo | Solo il proprietario del gruppo, se Discord gli dà il permesso; gli altri vedono stato e link (D-055) | Come membro | Come membro |
| Cambiare il nome del gruppo | Solo il proprietario del gruppo (D-068) | Come membro | Come membro |
| Eliminare il draft (D-077) | No | No | Sì, in ogni stato |

Se l'admin gioca e il draft non è in `done`, `/pools` risponde `403`.

### Regole

- Sessione: cookie `HttpOnly`, `Secure`, `SameSite=Lax`, con scadenza.
- OAuth: controllare `state` contro il CSRF e controllare `iss`.
- Segreti: salvare il client secret di Discord e la chiave di cifratura nei secret del Worker, mai nel codice o nel repository.
- Link d'invito: token casuale lungo, con scadenza. Il proprietario del gruppo o chi ha creato l'invito può revocarlo (DEV-002).
- Input: validare ogni corpo di richiesta. Un pick con carte non presenti nel pacchetto riceve `400`.
- Testo nei messaggi Discord: usare sempre `allowed_mentions` con la lista esplicita degli utenti.

Ogni endpoint di un draft controlla prima che l'utente sia membro del gruppo del draft. Se non lo è, risponde `404`, per non rivelare che il draft esiste.

## Temi e colori (D-097, A-083)

Un solo foglio di stile con variabili CSS (D-038). Le variabili non di colore (spazi, raggi, font, `--touch-min`) stanno in `:root`. Tutti i colori sono variabili `--color-*` definite due volte: in `html[data-theme="light"]` («Chiaro», pergamena) e in `html[data-theme="dark"]` («Scuro»). Fuori da queste due regole nessun colore scritto a mano, né nel CSS né in TS/TSX (eccezione: i simboli di mana in `ManaCost.tsx` e `mana-glyphs.ts`).

- Scelta salvata solo sul telefono: `localStorage["dfh-theme"]` = `light` o `dark`. Un valore non valido si ignora. Senza scelta vale `prefers-color-scheme`.
- Uno script classico nell'`<head>` di `index.html` imposta `data-theme` e `<meta name="theme-color">` prima del primo disegno (nessun lampo). `src/theme.ts` cambia tema da «Impostazioni», senza richieste al server.
- Titoli con `--font-title` (Georgia in Chiaro, font di sistema in Scuro). Bordi di campi con `--color-field-border` (almeno 3:1). Tavolo con `--color-table` e `--color-table-edge` (legno o feltro).

## Piano di implementazione

Il piano dettagliato, con task e criteri di accettazione, è in `03-piano-milestone.md`. Per ora tutto gira in locale. Il deploy su `workers.dev` è una milestone successiva.

## Rischi e domande aperte

### Rischi

| Rischio | Effetto | Contromisura |
| --- | --- | --- |
| L'API di CubeCobra cambia formato. L'API è pubblica e documentata, ma il formato è già cambiato in passato. | L'import non funziona. | Parser in un modulo isolato, con test. Mandare un User-Agent riconoscibile. Facoltativo: avvisare i gestori sul loro Discord. |
| Una richiesta supera 10 ms di CPU su Cloudflare. | Cloudflare interrompe la richiesta. | Import a lotti da 75 carte. Se non basta, passare al piano a pagamento di Workers. |
| Qualcuno cancella il webhook dal canale. | Le notifiche non arrivano. | Al primo `404`, smettere di usare il webhook e avvisare i membri del gruppo nell'app. |
| Un giocatore non apre mai Discord. | Il draft si ferma. | Promemoria orari. Nessuna gestione degli abbandoni nella v1, come da requisiti. |

### Decisioni e domande aperte

Le decisioni prese e le domande aperte sono in `decisions.md`.

## Fonti

Pagine consultate il 7 novembre 2026.

- [Discord: OAuth2](https://docs.discord.com/developers/topics/oauth2)
- [Discord: Webhook Resource](https://docs.discord.com/developers/resources/webhook)
- [Discord: Message Resource, allowed mentions](https://docs.discord.com/developers/resources/message)
- [Discord: Rate Limits](https://docs.discord.com/developers/topics/rate-limits)
- [Scryfall: API Documentation](https://scryfall.com/docs/api)
- [Scryfall: POST /cards/collection](https://scryfall.com/docs/api/cards/collection)
- [CubeCobra: API Docs](https://cubecobra.com/help/apidocs)
- [CubeCobra: codice sorgente](https://github.com/dekkerglen/CubeCobra)
- [Cloudflare Workers: limiti](https://developers.cloudflare.com/workers/platform/limits)
- [Cloudflare D1: limiti](https://developers.cloudflare.com/d1/platform/limits/)
- [Cloudflare D1: Worker API e batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Cloudflare Workers: test con Vitest](https://developers.cloudflare.com/workers/testing/vitest-integration/)
- [Vercel: limiti dei cron](https://vercel.com/docs/cron-jobs/usage-and-pricing)
- [Neon: limiti del piano Free](https://neon.com/faqs/free-plan-limits-and-quotas)
- [Supabase: pausa dei progetti gratuiti](https://supabase.com/kb/faqs/platform/free-project-pausing)
- [Render: piattaforme con un vero piano gratuito nel 2026](https://render.com/articles/platforms-with-a-real-free-tier-for-developers-in-2026)
