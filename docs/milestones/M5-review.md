# Review della milestone M5 e di M2-T4 (8 novembre 2026)

## Stato

Verde. `npm run check` a 0: 260 test unit e 346 di integrazione. `npm run test:e2e`: 60 test. Copertura: 181 AC in 41 task chiusi, 2 manuali saltati.

Tutto è provato solo con il Discord finto. La prova con Discord vero manca (elenco in `docs/spikes.md`).

## Cosa c'è

- **Collegamento del canale (M2-T4).** Dalla pagina del gruppo: «Collega canale» (passa da Discord) oppure incolla l'URL di un webhook. Il token è cifrato nel database e non compare mai in risposte o log. Dopo il collegamento arriva un messaggio di prova.
- **Messaggi (M5-T1).** In italiano, con menzioni solo per chi deve agire. I nomi non possono menzionare nessuno (`@everyone` e simili sono resi innocui).
- **Notifiche (M4-T1-AC5, M5-T2).** «Draft iniziato», «tocca a te» (silenzioso di notte nel fuso del giocatore), «nuovo round» con tutti, «draft finito» senza menzioni. Un errore di Discord non annulla mai un pick.
- **Promemoria (M5-T3).** Ogni ora: chi tiene fermi gli altri da 4 ore riceve un promemoria, uno per draft, mai di notte nel proprio fuso.
- **Errori (M5-T4).** Su 429 si riprova fino a 3 volte (DEV-009). Su 404 il canale diventa «da ricollegare» e non parte più niente.

## Commit

`df6331d` (M2-T4 server, M5-T1), `c8f491b` (M2-T4 schermata), `71c40e8` (M5-T2 con M4-T1-AC5), `e320048` (M5-T3, M5-T4).

## Da confermare con Alex

- A-026: «draft finito» senza menzioni.
- A-027: un promemoria può arrivare subito dopo un pick se il pacchetto successivo era già in coda da ore. Proposta: contare anche l'ultima scelta.

## Dopo (non bloccanti)

- Se annulli su Discord, il telefono mostra un errore tecnico in inglese. Serve un messaggio in italiano con ritorno al gruppo (vale anche per il login).
- Sul pick, 3 tentativi da 10 s possono superare il tempo concesso al Worker: la notifica si perderebbe in silenzio.
- Letture del database: il polling ogni 30 s rilegge tutto il draft. Con 8 giocatori sono circa 0,8 milioni di righe all'ora su 5 milioni al giorno gratis. Da ottimizzare prima del deploy.
