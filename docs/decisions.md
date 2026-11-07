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
| A-009 | Limiti della configurazione. | `players` 2–8, `packs_per_player` 1–5, `pack_size` 5–20, `picks_per_pass` 1–3 e mai più di `pack_size`. | M3-T2 |
| A-010 | Come si apre la lobby. | `PATCH /api/drafts/:id` con `status: "lobby"`. È un dettaglio che il design non specifica. | M3-T2 |

## Deviazioni dal design

Ogni deviazione si scrive qui prima di implementarla. Alex la approva alla review della milestone.

| Id | Data | Task | Cosa cambia | Perché | Approvata |
| --- | --- | --- | --- | --- | --- |
