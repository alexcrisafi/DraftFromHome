# Prove tecniche (M0-T6)

Tre prove per togliere i dubbi tecnici prima di M2 e M3. La prima è automatica. Le altre due sono manuali e le fa Alex.

## M0-T6-AC1 — Fusi orari nel runtime dei Worker

- Test automatico: `apps/worker/test/m0-t6-intl.test.ts`, eseguito in workerd con `@cloudflare/vitest-plugin`.
- Cosa prova: `Intl.DateTimeFormat` con `timeZone` dà l'ora locale giusta per `Europe/Rome`, `America/New_York` e `Asia/Tokyo`. Copre ora solare, ora legale, il cambio di giorno e i minuti attorno ai cambi dell'ora del 2026 (Europa 29 marzo e 25 ottobre, USA 8 marzo e 1 novembre). Tokyo non ha ora legale.
- Esito: **passa** (25 test, 7 novembre 2026). Il cron dei promemoria può usare `Intl` senza librerie.

## M0-T6-AC2 (manuale) — `webhook.incoming` con un'app Discord reale

**Esito: da fare (Alex).**

### Scopo

- Capire quale permesso serve per collegare un canale. Il design suppone `MANAGE_WEBHOOKS` («Gestisci webhook»), ma la pagina OAuth2 di Discord non lo dice.
- Vedere la forma reale della risposta del token. La documentazione attuale elenca: `token_type`, `access_token`, `scope`, `expires_in`, `refresh_token` e un oggetto `webhook` con `id`, `token`, `type`, `name`, `avatar`, `channel_id`, `guild_id`, `application_id`, `url`. Il fake (`fakes/src/discord.ts`) usa questa forma.

### Prerequisiti

- Il tuo account Discord.
- Un server Discord di prova dove sei amministratore. Consigliato: così non serve l'admin del server degli amici.
- Un secondo account Discord (o un amico) per la prova senza permesso.
- Segreti solo in `apps/worker/.dev.vars`, che git ignora. Mai nel repository, mai in chat.
- Non serve avviare l'app: la rotta di M2-T4 non esiste ancora. La procedura è a mano.

### Passi

1. Apri il [Developer Portal](https://discord.com/developers/applications) e crea una nuova applicazione, per esempio «MTG Draft (dev)».
2. In **OAuth2 > Redirects** aggiungi `http://localhost:5173/auth/discord/callback` e salva. È la callback del login (M2-T1); qui basta che sia registrata. Il valore deve coincidere carattere per carattere con quello dell'URL.
3. Nella stessa pagina copia **Client ID** e **Client Secret** (Reset Secret, se serve). Scrivili in `apps/worker/.dev.vars` come `DISCORD_CLIENT_ID` e `DISCORD_CLIENT_SECRET` (copia prima `.dev.vars.example`). Metti anche `EXTERNALS=fake`: la prova non usa l'app.
4. Apri nel browser questo URL, con il tuo Client ID:

   ```text
   https://discord.com/oauth2/authorize?response_type=code&client_id=<CLIENT_ID>&scope=webhook.incoming&redirect_uri=http%3A%2F%2Flocalhost%3A5173%2Fauth%2Fdiscord%2Fcallback&state=test
   ```

5. Scegli il server di prova e un canale. Annota cosa mostra Discord (permessi chiesti, canali in elenco). Autorizza.
6. Discord ti manda a `http://localhost:5173/auth/discord/callback?code=…&state=test&iss=…`. La pagina darà errore: va bene. Copia il valore di `code` dalla barra degli indirizzi. Il codice scade presto: fai subito il passo 7.
7. Scambia il codice. In un terminale, dalla cartella del progetto:

   ```sh
   set -a; . apps/worker/.dev.vars; set +a
   mkdir -p ~/discord-spike
   curl -sS -X POST https://discord.com/api/v10/oauth2/token \
     -u "$DISCORD_CLIENT_ID:$DISCORD_CLIENT_SECRET" \
     -H "Content-Type: application/x-www-form-urlencoded" \
     --data-urlencode "grant_type=authorization_code" \
     --data-urlencode "code=<CODE>" \
     --data-urlencode "redirect_uri=http://localhost:5173/auth/discord/callback" \
     > ~/discord-spike/token.json
   ```

   > WARNING: `token.json` contiene `webhook.token` e `access_token`. Sono segreti: chi ha l'URL del webhook scrive nel canale. Tienilo fuori dal repository, non incollarlo da nessuna parte, cancellalo a fine prova.

8. Leggi solo i nomi dei campi, senza i valori:

   ```sh
   node -e 'const t = require(process.argv[1]); console.log(Object.keys(t), Object.keys(t.webhook ?? {}), typeof t.webhook?.id)' ~/discord-spike/token.json
   ```

9. Manda un messaggio di prova al webhook:

   ```sh
   WEBHOOK_URL=$(node -e 'console.log(require(process.argv[1]).webhook.url)' ~/discord-spike/token.json)
   curl -sS -X POST "$WEBHOOK_URL?wait=true" \
     -H "Content-Type: application/json" \
     -d '{"content":"Prova M0-T6","allowed_mentions":{"parse":[]}}' \
     -o /dev/null -w "%{http_code}\n"
   ```

   Atteso: `200` e il messaggio nel canale.

10. Prova senza permesso. Nel server di prova crea un ruolo senza «Gestisci webhook» e dallo al secondo account (che non deve essere proprietario né amministratore). Da una finestra privata, entra con il secondo account e apri l'URL del passo 4. Annota: quali server e canali compaiono, se Discord mostra un errore, e cosa arriva su `localhost` (`code` oppure `error=…`).
11. Facoltativo: dai «Gestisci webhook» al ruolo solo su un canale (override del canale) e ripeti. Annota se compare solo quel canale.
12. Pulizia: cancella i webhook di prova in **Impostazioni canale > Integrazioni > Webhook** e cancella `~/discord-spike`. Poi revoca l'app in **Impostazioni utente > App autorizzate**: l'`access_token` resta valido anche dopo aver cancellato il file.

### Cosa annotare

Solo nomi di campi e comportamenti, mai valori.

| Voce | Esito |
| --- | --- |
| Data della prova | |
| `redirect_uri` su `http://localhost` accettato? | |
| Permesso richiesto per collegare un canale | |
| Campi principali della risposta del token | |
| Campi di `webhook` | |
| Tipo di `webhook.id` (stringa?) | |
| `iss` presente nella callback? | |
| Messaggio con `?wait=true`: codice HTTP | |
| Senza «Gestisci webhook»: cosa mostra Discord | |
| Senza «Gestisci webhook»: cosa arriva alla callback | |
| Permesso solo su un canale (facoltativo) | |
| Note | |

### Cosa aggiornare dopo

- Callback del collegamento del canale: il design non dice dove torna `GET /auth/discord/webhook`. Proposta per M2-T4: riusare `/auth/discord/callback` e distinguere i due flussi con `state`. Con un percorso diverso, va registrato anche nel Developer Portal.
- Design, «Collegare il canale del gruppo»: sostituire la frase «verificarlo nella milestone 0» con il permesso reale. Se serve, dire nell'interfaccia di M2-T4 chi può collegare il canale.
- Se la forma della risposta è diversa: l'oggetto `webhook` del fake in `fakes/src/discord.ts`, con una riga in `docs/decisions.md`.
- Se Discord rimanda con `error=…` senza permesso: aggiungere quel caso al fake e a M2-T4.

## M0-T6-AC3 (manuale) — Forma reale di `cubeJSON`

**Esito: fatto il 7 novembre 2026** sul cubo di Alex (`9727f654-…`, 362 carte nel mainboard), dopo averlo reso pubblico. Una sola lettura, file salvato fuori dal repository. La forma conferma il design. Le differenze con la fixture sono nella tabella; vanno portate nella fixture prima di M3-T1 (D-026).

La pagina [API Docs](https://cubecobra.com/help/apidocs) non si apre con un client automatico (403). Il design si basa sul codice sorgente di CubeCobra (2 novembre 2026). Questa prova conferma la risposta vera.

### Passi

1. Scegli un cubo pubblico o non in elenco, per esempio il tuo. Prendi l'id dal link `https://cubecobra.com/cube/list/<id>`.
2. Apri `https://cubecobra.com/cube/api/cubeJSON/<id>` nel browser. Nei devtools (scheda Rete) controlla l'header `access-control-allow-origin` della risposta.
3. Salva il JSON fuori dal repository, per esempio con curl:

   ```sh
   mkdir -p ~/cube-spike
   curl -sS -A "MtgDraftApp/0.1 (spike M0-T6)" \
     "https://cubecobra.com/cube/api/cubeJSON/<id>" > ~/cube-spike/cube.json
   ```

4. Riassunto automatico (solo in locale):

   ```sh
   node -e '
   const cube = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
   const main = cube.cards.mainboard;
   const count = (f) => main.reduce((m, c) => ((m[f(c)] = (m[f(c)] ?? 0) + 1), m), {});
   const OVERRIDES = ["colors", "cmc", "type_line", "rarity", "custom_name", "imgUrl", "imgBackUrl"];
   console.log("chiavi:", Object.keys(cube), "board:", Object.keys(cube.cards), "mainboard:", main.length);
   console.log("senza details:", main.filter((c) => c.details == null).length);
   console.log("layout:", count((c) => c.details?.layout));
   console.log("costo vuoto:", count((c) => { const p = c.details?.parsed_cost; return p && p.join("") === "" ? JSON.stringify(p) : "con costo"; }));
   console.log("simboli:", [...new Set(main.flatMap((c) => c.details?.parsed_cost ?? []))].sort().join(" "));
   console.log("override:", count((c) => OVERRIDES.filter((k) => c[k] != null).join(",") || "nessuno"));
   console.log("tipi:", count((c) => `cmc=${typeof c.cmc} details.cmc=${typeof c.details?.cmc} addedTmsp=${typeof c.addedTmsp}`));
   ' ~/cube-spike/cube.json
   ```

5. Prova un cubo privato (o un id inventato): annota codice HTTP e corpo della risposta.

### Cosa annotare

| Campo | Atteso (design, D-021, fixture) | Reale | Azione |
| --- | --- | --- | --- |
| `cards.mainboard` | Esiste, array di carte | Sì, 362 carte, tutte con `details`. | Nessuna. |
| Altre chiavi in `cards` | `maybeboard`, ignorata | `id` (stringa), `mainboard`, `maybeboard` (137), `basics` (6). | Fixture: aggiungere `id` e `basics`. Il parser legge solo `mainboard`. |
| `details` | Sempre presente? | Sì, su tutte le 362 carte. Molti campi in più (prezzi, elo, legalità…). `details.mana_cost` non c'è. | Il costo testuale viene dal catalogo (Scryfall), non da CubeCobra. |
| `details.scryfall_id`, `name`, `type`, `layout` | Stringhe | Stringhe. `cardID` = `details.scryfall_id` su tutte. | Nessuna. |
| `details.cmc` | Numero | Numero. Le carte split sommano le due metà (Commit // Memory = 10). | Nessuna. |
| `details.colors` | Array di `W U B R G` | Sì. | Nessuna. |
| `details.parsed_cost` senza costo (terre) | `[]` o `[""]`? | `[]`. | Nessuna: la fixture fa già così. |
| `parsed_cost` ibrido, X, phyrexiano | Formato dei simboli? | Ibrido `r-w`, phyrexiano `b-p`, `x`, e il separatore `split` tra le due metà di split e adventure. | Fixture: aggiungere questi simboli. Il parser non deve interpretarli. |
| `layout` `modal_dfc`, `split`, `adventure`, `transform` | Presenti, nome e tipo della faccia davanti | `normal` 347, `transform` 8, `adventure` 3, `split` 2, `leveler` 1, `saga` 1. Transform e adventure: nome e tipo della faccia davanti. Split: nome «A // B». | Fixture: aggiungere `split` e `adventure`. |
| `imgUrl` / `imgBackUrl` | Solo con immagini personalizzate | Nessuna in questo cubo. | Nessuna: comunque non si usano (D-024). |
| `details.image_normal` | Presente, non usato | Presente, sempre su `assets.cubecobra.com`. | Nessuna: non si usa. |
| Override: `colors`, `cmc` (stringa o numero), `type_line`, `rarity`, `custom_name` | Sulla carta, fuori da `details` | Solo `colors` (17 carte, 11 diverse da `details`). Altri campi sulla carta: `index`, `board`, `status`, `tags`, `notes`, `finish`, `colorCategory`, `markedForDelete`. | Si ignorano (D-024). |
| `addedTmsp` | Numero o stringa? | Stringa (millisecondi). | Fixture: usare una stringa. Il parser non lo legge. |
| Cubo privato | `404` | `404`, corpo `Cube not found.`, `content-type: text/html` (7/11/2026, cubo di Alex) | Nessuna: il fake risponde uguale. |
| CORS | `access-control-allow-origin: *` | `*`, anche sulla risposta 404 | Nessuna. |

### Cosa aggiornare dopo

- Se la forma è diversa: il generatore delle fixture in `fakes/src/fixtures/` (`cards.ts`, `cubecobra.ts`).
- Design, «Import del cubo > CubeCobra»: prima una riga in `docs/decisions.md`, poi il design.
- Override del proprietario: decidere se l'import li usa al posto di `details` (da aggiungere alle assunzioni in `docs/decisions.md`).
- Pulizia: cancella `~/cube-spike`.

## Da riverificare con Discord vero (dopo M2-T4 e M5, implementati con il fake)

1. La callback di `webhook.incoming` contiene `iss`? Il codice lo controlla come nel login: se manca, il flusso reale si rompe.
2. Il redirect `http://localhost:5173/auth/discord/callback` vale per login e collegamento del canale.
3. Permesso necessario (`MANAGE_WEBHOOKS`?) e cosa arriva alla callback senza permesso.
4. Forma reale della risposta del token (`webhook.id`, `token`, `channel_id`, `guild_id`).
5. Execute con `?wait=true` → 200; `flags: 4096` accettato; `allowed_mentions` fa suonare solo gli utenti indicati; il link `[testo](url)` si vede.
6. Get Webhook with Token (piano B) restituisce `guild_id` e `channel_id`; quale URL copia il client Discord.
7. 404 «Unknown Webhook» dopo aver cancellato il webhook; forma del 429 (`retry_after` in secondi, header `X-RateLimit-*`).

### Esito della prova con Alex, 8 novembre 2026 (locale, `EXTERNALS=real`, app Discord «MTG Draft test»)

- Login con Discord vero: funziona con il redirect `http://localhost:5173/auth/discord/callback` (punto 2, parte login).
- Piano B (URL del webhook incollato): funziona. Get Webhook with Token e il messaggio di prova arrivano nel canale (punto 6, parte Get).
- Messaggi del draft con cubo e Scryfall veri: «tocca a te» arriva, il link `[Apri il draft](url)` si vede, la menzione di Alex fa arrivare la notifica sul telefono (punto 5, parte mentions e link). Le menzioni degli utenti dev compaiono come `@unknown-user`, come previsto.
- Collegamento con OAuth `webhook.incoming`: la pagina di Discord mostra il menu «Add to server» vuoto, anche se Alex è amministratore con il permesso webhook sul server. Causa non trovata (ipotesi: 2FA richiesta dal server, o altro). Da riprovare con un server nuovo creato da Alex (punti 1, 3, 4 ancora aperti).
- Non provati: `flags: 4096` di notte, 404 dopo la cancellazione del webhook, forma del 429 (punto 7).
- Durante la prova Alex ha deciso D-051 (notifiche a giri).
