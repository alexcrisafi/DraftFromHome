# Review della milestone M8 (8 novembre 2026)

## Stato

Verde. `npm run check` a 0: 273 test unit e 363 di integrazione. `npm run test:e2e`: 63 test. Copertura: 192 AC in 44 task chiusi, 2 manuali saltati.

## Cosa c'è

- **Statistiche del gruppo** (`/g/:id/stats`, link «Statistiche» nella pagina del gruppo). Giocatori con record, % game e colori dei mazzi; colori dei mazzi con % vittorie; primi pick; posizione media di pick; carte nel main con % vittorie. Solo draft finiti e partite giocate.
- **Replay** (`/d/:id/replay`, link «Replay» sul tavolo finito). Scegli la sedia e vai avanti e indietro pick per pick. Le carte prese sono evidenziate.

## Commit

`0809547` (M8-T2), `3e52ded` (M8-T3 replay), `ac69522` (M8-T1), `0267c17` (M8-T3 statistiche).

## Correzioni durante la review

- Le query delle statistiche leggevano le tabelle di tutti i gruppi. Ora leggono solo i draft del gruppo; un test sul piano delle query lo controlla.
- Le terre colorate (es. Dryad Arbor) non contano più per i colori del mazzo.
- «Carte nel main» ora dice «vittorie» accanto alla percentuale; legenda dei colori.

## Da confermare con Alex

- A-028–A-034: statistiche mostrate, soglie, colori del mazzo (almeno 3 carte), combinazioni esatte, posizione media, pareggio non è vittoria, replay di tutte le sedie.
- A-035 (domanda aperta): colori dei mazzi e carte nel main visibili a tutti i membri. Con pochi mazzi segnati si capisce il main di qualcuno. Alternativa: solo carte presenti in almeno 2 mazzi.

## Dopo (non bloccanti)

- Barra del replay vicina alla barra home dell'iPhone (safe-area).
- Bordi di due carte prese vicine che si toccano.
- Pagina «gruppo non trovato» duplicata: da rendere un componente unico.
