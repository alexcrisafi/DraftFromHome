# Review della milestone M1 — Motore del draft

Data: 7–8 novembre 2026 (notte, senza fermarsi: delega di Alex).

## Stato

Verde. `npm run check` a 0. 122 test del motore in circa 5 secondi, compresi 500 draft casuali giocati fino alla fine. Review di design della milestone: PASS.

## Task chiusi

| Task | Commit | Note |
| --- | --- | --- |
| M1-T1 Generatore e mescolamento | d219fa6 | sfc32 + xmur3, valori fissi (D-027). |
| M1-T2 Pacchetti e sedie | da37c8f | Lista di carte trovate, flussi separati (D-029). |
| M1-T3 Passi di un pacchetto | b721707 | Errori come valori (D-028). |
| M1-T4 Replay | dd6ab6b | Verifica dei campi salvati (D-030). |
| M1-T5 Validazione del pick | 20d8853 | Doppio tocco → 409 (D-033). |
| M1-T6 Viste derivate | 20d8853 | A-017 provvisoria. |
| M1-T7 Eventi da notificare | 3b52752 | Un solo messaggio a inizio round (D-034). |
| M1-T8 Test di proprietà | (questo commit) | |

## Decisioni da rivedere con Alex

- A-017: «pacchetti in coda» comprende quello in mano; alla fine del round il pick mostra «7 di 7».
- D-034: a inizio round un solo messaggio «nuovo round» con tutti, niente «tocca a te» separati.

## Debiti tecnici (da chiudere nei task indicati)

1. M4-T2: aggiungere `packView(state, seatNo)` nel motore e non mandare mai `state` al client: contiene le carte di tutti.
2. M4-T2: mappare a 500 anche gli errori di replay (`INVALID_LOG`, `INVALID_CONFIG`, `CUBE_TOO_SMALL`), con uno `switch` esaustivo.
3. M8-T2: il replay pick per pick costa un replay per prefisso. Serve un `replaySteps` in un passaggio o il replay nel browser.
4. M3-T4: per mostrare le carte mancanti prima dell'avvio serve una funzione pura `cubeShortfall(config, cardCount)`.
5. Formule duplicate (numero del pick, direzione): da raccogliere in piccoli helper.
6. `createRng` lancia `RangeError` su seed vuoto: documentarlo o non esportarlo.
