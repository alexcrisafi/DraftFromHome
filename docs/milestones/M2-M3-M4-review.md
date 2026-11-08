# Review delle milestone M2, M3 e M4 (notte 7–8 novembre 2026)

Lavoro fatto di notte, su delega di Alex: senza fermarsi a fine milestone, con decisioni tampone da confermare (vedi sotto).

## Stato

Verde. `npm run check` a 0: 213 test unit e 241 di integrazione. `npm run test:e2e`: 50 test, compresi due draft completi giocati da 3 utenti dalla UI. Copertura: 132 AC in 28 task chiusi, 2 manuali saltati.

Come provare il prototipo: `docs/PROTOTIPO.md`.

## Task chiusi

| Task | Commit |
| --- | --- |
| M2-T1 Login con Discord | 12cc28b |
| M2-T2 Profilo e fuso orario | 41a8af9 |
| M2-T3 Gruppi, membri e inviti | d1f79da |
| M2-T5 Schermate di login e gruppo | 5cf67c1 |
| M3-T1 Parser di cubeJSON | 0cb6eef |
| M3-T2 Creazione e configurazione del draft | 3575418 |
| M3-T3 Import nel Worker | 08e13b6 |
| M3-T4 Schermata di setup | 097ea7a |
| M4-T1 Lobby e avvio (AC1–AC4) | dc06eda |
| M4-T2 API del draft | 8aa2f80 |
| M4-T3 Tavolo ovale e barra informazioni | b5d9929 |
| M4-T4 Schermata del pick | 6af8d9d |
| M4-T5 Draft completo end-to-end | 70fe1ff |
| M4-T6 Schermata della lobby (nuovo) | e9bb7f0 |

## Ancora aperti

- **M2-T4 Collegamento del canale** e **M4-T1-AC5** (messaggio «draft iniziato»): rimandati, perché il prototipo non ne ha bisogno e manca la tua prova manuale del webhook (M0-T6-AC2).
- **UI review di M3-T4**: fatta solo sugli screenshot, la review completa va rifatta insieme alle prossime schermate.

## Decisioni di prodotto da confermare con Alex

Tutte provvisorie, in `docs/decisions.md`:

- **A-017** — «pacchetti in coda» conta anche quello in mano; alla fine del round il pick mostra «7 di 7».
- **A-018** — link d'invito validi 7 giorni, usabili da più persone.
- **A-019** — draft nuovo: 8 giocatori, 3 pacchetti da 15, pick 1, l'admin gioca.
- **A-020** — l'admin si iscrive come tutti; «gioca» vale se è tra gli iscritti.
- **A-021** — sotto le sedie il nome visualizzato; in locale carte di testo al posto delle immagini.
- **D-034** — a inizio round un solo messaggio «nuovo round», niente «tocca a te» separati.

## Deviazioni dal design (tecniche, approvate per delega)

DEV-004 `GET /api/me`, DEV-005 `GET /api/drafts/:id`, DEV-006 `GET /api/groups`, DEV-007 `GET /api/drafts/:id/players`; nuovo task M4-T6 (lobby); migrazione `0002` con `UNIQUE (draft_id, seat_no)`.

## Rischi e debiti

1. Dal telefono vero il login di prova non funziona senza HTTPS (cookie `__Host-`).
2. Notifiche (M5): con pick paralleli alcuni eventi possono perdersi; nota in D-040.
3. Codice dei fake nel bundle di produzione (da togliere entro M9).
4. Fronte/retro delle carte a due facce non visibile nella schermata del pick.
5. Formule duplicate nel motore (numero del pick, direzione).
