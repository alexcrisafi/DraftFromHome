# Avanzamento

Stati: `todo`, `doing`, `blocked`, `done`, `superato (D-xxx)` (task sostituito da una decisione; non conta per `ac:coverage`). Solo l'orchestratore cambia questo file. Un task è `done` quando `npm run check` è verde e la review di design è PASS. `ac:coverage` legge questa tabella.

| Task | Titolo | Stato | Commit | Note |
| --- | --- | --- | --- | --- |
| M0-T1 | Scaffold del monorepo | done | c1c5270 | Prettier con `--ignore-path .prettierignore`. Node >= 22.18 (ESLint 10, M0-T7). |
| M0-T2 | Worker e web in locale | done | 6242011 | Dev con `@cloudflare/vite-plugin` (D-017). `check` include test:unit e test:int. |
| M0-T3 | Migrazioni D1 | done | a4ea155 | SQL a mano + schema Drizzle allineato da test (D-018). |
| M0-T4 | Harness di test | done | d65f363 | Guard su fetch + outboundService (D-019). 1 ciclo correttivo: URL `.invalid` nel test del secondo livello. |
| M0-T5 | Fake dei servizi esterni | done | c6f6744 | Diviso in M0-T5a (bef9f3b) e M0-T5b, D-020 e D-021. Un ciclo correttivo per parte. |
| M0-T6 | Prove tecniche | done | f80926d | AC1 automatico (25 test). AC3 fatta (D-026). AC2 manuale: esito da fare (Alex), prima di M2-T4. |
| M0-T7 | Copertura dei criteri di accettazione | done | d5ccbb3 | Scanner AST dei titoli dei test (D-022). |
| M1-T1 | Generatore pseudo-casuale e mescolamento | done | d219fa6 | sfc32 + xmur3, flussi separati, valori fissi (D-027). |
| M1-T2 | Pacchetti e sedie | done | da37c8f | Lista di card_idx, flussi separati, valori fissi (D-029). |
| M1-T3 | Passi di un pacchetto | done | b721707 | Errori come valori, `INVALID_CONFIG` in più (D-028). |
| M1-T4 | Replay: code, direzione e barriera | done | dd6ab6b | Verifica dei campi salvati, INVALID_LOG (D-030). |
| M1-T5 | Validazione del pick | done | 20d8853 | Rigioca il log; STALE prima di NO_PACK (D-033). |
| M1-T6 | Viste derivate | done | 20d8853 | Viste pure; A-017 provvisoria. |
| M1-T7 | Eventi da notificare | done | 3b52752 | Nuovo round senza «tocca a te» separati (D-034). |
| M1-T8 | Test di proprietà | done | fc04a55 | 500 draft casuali in ~5 s. |
| M2-T1 | Sessioni e login con Discord | done | 12cc28b | Segreti tipizzati in env.d.ts (D-031). 1 ciclo correttivo. |
| M2-T2 | Profilo e fuso orario | done | 41a8af9 | Nome del fuso salvato in forma canonica. |
| M2-T3 | Gruppi, membri e inviti | done | d1f79da | Token salvato come hash, 404 uniforme (D-035). Log con il pattern della rotta. |
| M2-T4 | Collegamento del canale | doing | df6331d | Server (df6331d) e schermata «Canale Discord» fatti, review PASS. Prova con Discord vero l'8/11: login, piano B e messaggi ok, anche in produzione; resta aperto il collegamento OAuth (menu server vuoto, spikes.md). Dopo: errore OAuth in italiano con ritorno al gruppo (oggi JSON crudo, anche nel login); rifiutare token di soli punti; commento di `safeName` sui link; spazio vuoto sotto il piano B; focus dopo «Salva». |
| M2-T5 | Schermate di login e gruppo | done | 5cf67c1 | wouter, e2e con guardia di rete e DB separato (D-038). 1 ciclo correttivo UI. |
| M3-T1 | Parser di cubeJSON | done | 0cb6eef | Fixture aggiornata con le forme del cubo vero (D-026, D-032). |
| M3-T2 | Creazione e configurazione del draft | done | 3575418 | Default A-019 provvisori; lobby solo con cubo sufficiente (D-036). |
| M3-T3 | Import nel Worker | done | 08e13b6 | Carte non trovate cancellate, SQL con json_each (D-037). |
| M3-T4 | Schermata di setup | done | 097ea7a | Import e configurazione insieme (~1080 righe). UI review rimandata alla review di M4 (notte, priorità prototipo). |
| M4-T1 | Lobby e avvio | done | dc06eda | AC1–AC4 in dc06eda; AC5 (messaggio «draft iniziato») nel commit di M5-T2. |
| M4-T2 | API del draft | done | 8aa2f80 | packView nel motore; done con conteggio SQL nel batch (D-040). 1 ciclo correttivo. |
| M4-T3 | Tavolo ovale e barra informazioni | done | b5d9929 | Propria sedia in basso, orario; attesa con ora del server (D-041). |
| M4-T4 | Schermata del pick | done | 6af8d9d | Carta di testo se l'immagine non carica (A-021). |
| M4-T5 | Draft completo end-to-end | done | 70fe1ff | 3 utenti, pick 1 e pick 2, tutto dalla UI. Fix: il tavolo si aggiorna anche a draft finito. |
| M4-T6 | Schermata della lobby | done | e9bb7f0 | Aggiunto il 8/11 (D-039). usePolling condiviso (D-041). |
| M5-T1 | Costruzione dei messaggi | done | | Commit unico con la parte server di M2-T4 (il messaggio di prova usa i builder). A-001, A-026. |
| M5-T2 | Notifiche sugli eventi del draft | done | | Con M4-T1-AC5. Eventi ricalcolati dopo il commit (D-044). Dopo: controllare il canale prima di rileggere il log; non rileggere le carte; `events(c.env)` dentro il task. Da valutare: letture D1 del polling a 30 s (circa 0,8 M righe/ora con 8 giocatori). |
| M5-T3 | Promemoria con il cron | done | | Commit unico con T4 (file condivisi). Attesa come da design (A-027 da confermare). Massimo 12 messaggi per cron. |
| M5-T4 | Errori del webhook | done | | Commit unico con T3. DEV-009. Dopo: sul pick i 3 tentativi da 10 s possono superare il tempo di `waitUntil`; con `retry_after` > 10 s forse meglio rinunciare. |
| M6-T1 | Pool ed export | done | 362db5e | Commit unico con T2 e T3 (file condivisi). cardViews a blocchi (D-042). |
| M6-T2 | Liste per l'admin | done | 362db5e | Commit unico con T1 e T3. |
| M6-T3 | Mazzi | done | 362db5e | Commit unico con T1 e T2. DEV-008. |
| M6-T4 | Schermate di fine draft | done | c7ee6e0 | T4a e T4b insieme (~920 righe). Ordine A-023, copia A-024. |
| M7-T1 | Abbinamenti tutti contro tutti | done | b158ff3 | Commit unico con T2 e T3. Migrazione 0003; partite nel batch dell'ultimo pick (D-043). |
| M7-T2 | Risultati | done | b158ff3 | Commit unico con T1 e T3. |
| M7-T3 | Classifica | done | b158ff3 | Commit unico con T1 e T2. Rank 1, 1, 3; scontro diretto tra due pari (A-025, task successivo). |
| M7-T4 | Schermate di partite e classifica | done | | Review PASS. Dopo: legenda «V-P-S», chiusura del modulo se la partita non è più in attesa. |
| M8-T1 | Query delle statistiche | done | | Review PASS dopo una correzione: filtro `IN` per non leggere le tabelle intere, test sul piano delle query. Terre colorate escluse dai colori (A-030). |
| M8-T2 | Replay | done | | Review PASS. Dopo: niente `throw` nel ramo irraggiungibile di `replaySteps`; test di `cardViews` oltre 90 carte. |
| M8-T3 | Schermate di statistiche e replay | done | 3e52ded | T3b replay in 3e52ded; T3a statistiche nel commit di M8-T3a. Review PASS. Dopo: barra del replay con safe-area iPhone; bordi delle carte prese che si toccano; 404 del gruppo come componente condiviso. |
| M9 | Deploy | doing | f6603ab | Primo deploy l'8/11 su https://draftfromhome.drafters.workers.dev (D1 `mtg-draft` in WEUR, segreti impostati, cron orario). App Discord «MTG Draft test» riusata. Da fare: cancellare il worker vecchio `mtg-draft`, ridurre le letture del polling prima di gruppi più grandi. |
| D-053 | Pick rivisto e tavolo antracite (D-053, D-054) | done | | AC M4-T4-AC1..AC13 e M4-T3-AC8. Le righe degli AC sono finite per errore nel commit 3a54567. |
| M10-T1 | Home con i draft in corso | done | | Motore `seatProgress`, `GET /api/me/drafts` (DEV-011), indice 0004 (DEV-010, da applicare in produzione), home con «I tuoi draft». A-038, A-039. |
| M10-T2 | Menu | superato (D-091) | | Menu ☰ a destra in ogni pagina (D-052, A-040). Da fare dopo: header fisso in alto (☰ sparisce scorrendo), intestazione del menu fissa con molti gruppi, «Riprova» sull'errore dei gruppi. |
| M10-T3 | Menu con draft in corso e azioni dei gruppi | superato (D-091) | | Menu ☰ con «Draft in corso» e, per gruppo, «Nuovo draft», «Invita amici» (condivisione del telefono, A-041 da provare su iPhone), «Statistiche»; «Crea gruppo» porta al modulo in home (D-056; da M10-T12 il modulo è nel menu). Da fare dopo: «Statistiche» su una riga a parte. |
| M10-T4 | Notifiche a giri | done | | Messaggi nel canale per giro (D-051): inizio, «Tutti hanno scelto il pick k», nuovo round, fine; niente «tocca a te»; notte silenziosa se almeno uno dorme (A-042). Testi A-043, A-044. Nessuna migrazione. |
| M10-T5 | Solo il proprietario collega il canale | done | | Collegare o cambiare il canale (OAuth e piano B) solo per il proprietario, 403 per gli altri (D-055). Flusso OAuth legato all'utente (DEV-012). Tutti i membri vedono stato e «Apri il canale su Discord». A-045. Da fare dopo: testo per `forbidden` nel pannello; icona sul link Discord. |
| M10-T6 | Giocatori = iscritti | done | | Niente più «Giocatori» nella configurazione: il draft parte con gli iscritti, da 2 a 8 (D-050). Controllo del cubo sugli iscritti, avviso per 8. A-046, A-047, DEV-013. Nessuna migrazione. Da fare dopo: «Apri iscrizioni» disattivato con il cubo troppo piccolo per 2; avviso per 8 più visibile; nomi lunghi in lobby con ellissi. |
| M10-T8 | Messaggio «iscrizioni aperte» | done | | Messaggio nel canale quando l'admin apre le iscrizioni, con le menzioni dei membri tranne l'admin (D-058, A-049, A-050, A-051). Una volta sola per draft. Nessuna migrazione. |
| M10-T10 | Testo dell'attesa sulle sedie | done | | Sotto la sedia solo il tempo («ora», «3 h»); dettaglio «Tocca a Marco da 3 h (pacchetto arrivato alle 14:32).» (D-060, A-055). |
| M10-T11 | Tocco veloce nella griglia del pick | done | | Un tocco seleziona, un secondo tocco sulla carta selezionata la ingrandisce (D-061); Pick 2 sostituisce la prima scelta (A-053, A-056). Da fare dopo: fuoco da tastiera aprendo lo schermo intero; stile `:focus-visible` distinto dalla selezione. |
| M10-T12 | Crea gruppo solo dal menu | done | | La home non ha più il modulo «Nuovo gruppo»: «Crea gruppo» nel menu apre il campo dentro il menu (D-062, A-054). Da fare dopo: fuoco sul campo dopo un errore del server; togliere l'avviso del nome vuoto mentre si scrive; controllare la tastiera del telefono su un menu lungo. |
| M10-T13 | Tavolo più essenziale | done | | Una sola riga sotto il tavolo («Pacchetto 2 di 3 · Pick 5 di 15»); via «Carte in mano», «Direzione», «Pacchetti in coda», «Carte prese» e «In attesa di un pacchetto». Pacchetti in coda disegnati accanto alle sedie, fino a 3 dorsi più il badge «+N» (D-063, A-063). «Crispy (tu)» in basso; la propria sedia non si tocca. Da fare dopo: una sola fonte per la larghezza della propria sedia (`table-layout.ts` e `styles.css`); classe `.seat-own` al posto di `div.seat`; valutare con Alex se togliere «Pacchetto 1 di 3» al centro, che ripete la riga sotto. |
| M10-T15 | Menu solo navigazione | done | | Menu solo navigazione con la X «Chiudi il menu»; pagine `/gruppi/nuovo` e `/impostazioni` (fuso orario); pagina del playgroup nell'ordine di D-067 con «Condividi» (D-065, D-066, D-067, A-041). «Playgroup» in tutti i testi e nel messaggio Discord (D-069, A-066). Freccia «← …» uguale in ogni pagina, la stessa X sui pannelli, cornice leggera sopra i 480 px (D-073, D-074, A-069). `groupName` nelle risposte del draft e delle statistiche (DEV-017). Da fare dopo: la riga «←» del pick 16 px più in alto delle altre pagine; il titolo del pick scende di 10 px aprendo la carta; «Statistiche» come riga invece di link; «Draft in corso» nel menu mostra anche i draft finiti. |
| M10-T14 | Nome del draft | done | | Campo «Nome del draft» in cima alla pagina per l'admin, in setup e lobby, con «Salva» sulla stessa riga; il titolo è il nome, altrimenti il cubo. Nome nei messaggi Discord, in home, nel menu e nel playgroup (D-064, A-064, DEV-016). Home: «Apri il draft» sulle righe in lobby (A-070). **Migrazione 0005: in produzione va applicata prima del deploy del Worker.** Da fare dopo: test M10-T13-AC8 instabile nella suite completa (passa da solo). |
| M10-T19 | Pacchetto solo al centro del tavolo | done | | La riga sotto il tavolo dice solo «Pick 5 di 15»; «Pacchetto r di N» resta al centro (D-075). |
| M10-T16 | Matita per rinominare il playgroup | done | | Il proprietario vede ✎ «Cambia il nome» accanto al titolo; il campo prende il posto del titolo con «Salva» e «Annulla» (D-068, A-065). Nuovo `PATCH /api/groups/:id` (DEV-018). Da fare dopo: «Stato API: ok» in fondo alle pagine è superfluo per i giocatori. |
| M10-T17 | Simboli di mana | done | | I costi sono simboli di mana SVG dentro l'app (glifi della font Mana, SIL OFL 1.1, commit 6ca9e69), con lettura per esteso per gli screen reader (D-071, A-067). Lista di «Le mie carte», pool, mazzo e carta di testo. Primi test unit della web app (`apps/web/test`). |
| M10-T18 | Filtro e ordinamento in «Le mie carte» | done | | «Ordina» (A–Z / Costo) scorre con le carte e si azzera alla chiusura (D-072, A-068). Il filtro «Tipo» è uscito con D-081 (M10-T24). |
| M10-T7 | I miei cubi | blocked | | In pausa per scelta di Alex (10/11): non iniziare senza il suo ok. |
| M10-T9 | Timer di 15 minuti e autopick | done | 00a1b96 | Parte a fatta (elo da CubeCobra all'import, `autopickChoice` nel motore, migrazione 0006). Parte b1 fatta (la prima `GET /pack` apre il pacchetto e fa partire il timer; `POST /picks` non dà più il pacchetto successivo). Parte b2 fatta (`POST /autopick`, autopick in `GET /pack` allo zero, messaggio «Tempo scaduto», una sola scelta anche in gara). Parte c fatta (cron `*/5` per l'autopick con al massimo 4 per giro, un draft rotto non blocca gli altri; promemoria «Hey …, devi aprire il pacchetto!», niente promemoria a chi ha il pacchetto aperto). Parte d fatta (barra ambra «Hai ancora X minuti» con il testo sulla stessa riga, «Apri il prossimo pacchetto» dopo un pick, «X min rimasti per scegliere» nel dettaglio della sedia; carta della vista singola un po' più piccola per lasciare scoperto «Deseleziona»). 2 cicli correttivi in UI review. AC29 manuale: da fare (Alex). Parte e fatta: AC30, «sempre tocco apri» (D-076), con `GET /pack?peek=1` per il controllo ogni 30 s e le ricariche. Parte f fatta: AC31, la selezione completa non si perde se un controllo arriva allo zero (5 s di margine, A-061), e il flake «Route is already handled» del test AC22 è risolto. 3 cicli correttivi nella review di design della parte f. D-059, DEV-015. Migrazione 0006 e nuovo cron `*/5`: in produzione la 0006 va applicata prima del deploy. |
| M10-T22 | Tendina «Raggruppa» in «Le mie carte» | done | 594f0fb | D-079. Tendina nativa «Colore» / «Tipo» sotto «Ordina»; filtro e ordinamento invariati. Le carte partono a circa 378 px: ritocchi proposti ad Alex. |
| M10-T20 | Elimina draft | done | b007fd0, 6f69171 | D-077, DEV-019, A-072. Parte a (server): `DELETE /api/drafts/:id`, cancellazione in un solo batch, messaggio nel canale, richieste in volo con 404. Parte b (interfaccia): «Elimina draft» con bordo rosso in fondo alla pagina del draft, solo per l'admin; finestra con «delete» da scrivere; poi la pagina del gruppo. |
| M10-T21 | Avatar Discord | done | 459ece7 | D-078, DEV-020, A-074. Foto Discord al posto dell'iniziale su sedie, lista giocatori, membri e intestazione; iniziale se manca o non si carica; sedia spenta in bianco e nero. |
| M10-T23 | Anello del timer al tavolo | done | 5e739a2 | D-080, A-073. Anello ambra attorno alla sedia col pacchetto aperto, al posto dell'anello blu; via il tempo sotto la sedia e «X min rimasti» nel dettaglio. Superati M4-T3-AC3, M10-T10-AC1 e metà di M10-T9-AC28. |
| M10-T24 | Via il filtro «Tipo» da «Le mie carte» | done | 3eca6b7 | D-081. Restano «Raggruppa» e «Ordina»; le carte salgono di 52 px. Superati M10-T18-AC2 e AC3. |
| M10-T25 | Dopo il pick, al tavolo o alla lista | done | cb25f2a | D-082. Coda vuota: al tavolo; ultimo pick: alla lista; al tavolo «Il draft è finito!» e niente «Pick X di Y». |
| M10-T26 | Timer proporzionale alle carte rimaste | done | 1b16dc0 | D-083, A-078, DEV-021. 1 min per carta (max 15); la scelta obbligata la fa il server appena il pacchetto è primo in coda; barra e anello sul tempo del pacchetto. Migrazione 0007 (`deadline_at`). |
| M10-T27 | Controlli di «Le mie carte» nella lista a draft finito | done | 066f7ec | D-084. «Le tue carte» ha Vista, Raggruppa e Ordina come durante il draft (componente comune); «Copia lista» copia l'ordine dello schermo. |
| M10-T28 | Mazzo con schede Main / Side e quantità | done | 1aa29cc | D-085. Schede «Main (N)» / «Side (N)»; un tocco sposta una copia; righe «2x Nome»; terre base nel main. |
| M10-T29 | Replay solo a torneo finito | done | fe4dbf5 | D-086. A draft finito ognuno vede i propri pick; tutti a torneo finito (tutte le partite con un risultato, «non giocata» compresa). |
| M10-T30 | Contapunti delle partite | todo (v2) | | D-087. Rimandato alla v2 (Alex, 10/11: la prossima settimana). |
| M10-T31 | Tavolo: solo avatar, fumetto al tocco, via lo stato | done | 9341b2f | D-089, A-075, A-076. Sedie senza nome; tocco su un avatar apre un fumetto (nome e turno, «Tu» per sé) che si chiude da solo dopo 4 s; via il dettaglio sotto il tavolo e il chip dello stato col tavolo. |
| M10-T32 | Partite da giocare in home | done | 165c6ae | D-090, A-079. Stato `matches` in `/me/drafts`: «Partita da giocare contro Marco» / «Partite da giocare: N» con «Partite». |
| M10-T33 | Via il menu ☰ | done | 7f26dcd | D-091. Logo → home, avatar → «Impostazioni» (con «Esci»), «+ Crea playgroup» in home. Superati M10-T2, M10-T3 e gli AC del menu di M10-T12, M10-T15. |
| M10-T34 | «Partite»: una lista sola | done | c9305a2 | D-092. Una lista per turno, «Tu» in grassetto nelle proprie partite, «Classifica» in fondo. |
| M10-T35 | Risultati e classifica su Discord | done | 3d3a5d3 | D-093, A-080. Messaggio a ogni risultato (anche corretto) con la classifica in un blocco di codice; all'ultimo «Torneo finito! Vince …». |
| M10-T36 | Promemoria partite martedì e sabato | done | 37098e8 | D-094, A-077, DEV-022. Alle 18 di Roma, un messaggio per draft con le partite da giocare e le menzioni dei giocatori; al massimo 6 per giro (i rimasti fuori vanno per primi la volta dopo). Migrazione 0008. |
| M10-T37 | «Invita al draft» | done | a7831f4 | D-095, DEV-023. Invito al playgroup legato al draft in lobby: chi entra va dritto alla lobby. Migrazione 0009. |
| M10-T38 | L'admin aggiunge e toglie i giocatori | done | 8ccd6dd | D-096, A-081, A-082. |
| M10-T39 | Temi «Chiaro» e «Scuro» | done | ea9c0a5 | D-097, A-083. |
