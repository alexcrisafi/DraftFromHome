# Review delle milestone M6 e M7 (notte 7–8 novembre 2026)

Lavoro fatto di notte, su delega di Alex, con decisioni tampone da confermare.

## Stato

Verde. `npm run check` a 0, `npm run test:e2e` a 56 su 56. Dopo un draft finito si vedono il pool, il mazzo e le partite con la classifica.

## Cosa c'è

- **M6, pool e mazzo.** Pool di ogni giocatore, ordinato per colore e costo (A-023), con export. Liste dei pool per l'admin. Costruzione del mazzo con terre base W/U/B/R/G da 0 a 60 (A-022).
- **M7, partite e classifica.** Tutti contro tutti, raggruppati per turno. Al meglio di 3 (A-025). Ognuno inserisce il risultato delle sue partite, l'admin può modificarle tutte. Classifica a punti con percentuali di partite e game, pari merito condiviso (1, 1, 3).

Commit: M6-T1–T3 in `362db5e` (file in comune), M6-T4 in `c7ee6e0`; M7-T1–T3 in `b158ff3`, M7-T4 in `97dd495`.

## Da confermare con Alex

- A-022: terre base da 0 a 60 per colore.
- A-023: ordine del pool.
- A-025: al meglio di 3; pari merito con rank condiviso 1, 1, 3.
- Un admin che gioca vede sia «Inserisci risultato» sia «Modifica» sulle sue partite in attesa. Aprono lo stesso modulo. Si può tenere un solo bottone.

## Dopo (non bloccanti)

- Legenda di «V-P-S» sotto la classifica.
- Il modulo del risultato si chiude da solo se nel frattempo l'altro giocatore ha inserito il risultato.
- Se l'admin inserisce una partita in attesa, salvare anche chi l'ha inserita.
- Nell'intestazione, i nomi utente lunghi vengono tagliati.
