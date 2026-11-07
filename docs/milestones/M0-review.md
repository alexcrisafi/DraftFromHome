# Review della milestone M0 — Setup locale e harness

Data: 7 novembre 2026.

## Stato

Verde.

| Comando | Esito |
| --- | --- |
| `npm run check` | 0. Typecheck, lint, `ac:coverage`, 54 test unit, 142 test di integrazione. |
| `npm run test:e2e` | 0. 10 test, telefono 390×844. |
| `npm run ac:coverage` | OK: 26 AC in 7 task chiusi, 2 manuali saltati. |
| Clone pulito | `npm ci`, `check`, `test:e2e` e `db:reset` tutti a 0. |

Review di design della milestone: PASS, nessun problema bloccante.

## Task chiusi

| Task | Commit | Note |
| --- | --- | --- |
| M0-T1 Scaffold del monorepo | c1c5270 | TypeScript 6.0.3, ESLint 10, Prettier. |
| M0-T2 Worker e web in locale | 6242011 | Un solo `npm run dev` per Worker e web (D-017). |
| M0-T3 Migrazioni D1 | a4ea155 | SQL a mano più schema Drizzle allineato da un test (D-018). |
| M0-T4 Harness di test | d65f363 | D1 isolato per file. Blocco della rete su due livelli (D-019). 1 ciclo correttivo. |
| M0-T5 Fake dei servizi esterni | bef9f3b, c6f6744 | Diviso in due parti (D-020, D-021). 1 ciclo correttivo per parte. |
| M0-T6 Prove tecniche | f80926d | Fusi orari verificati. Due prove manuali per Alex. |
| M0-T7 Copertura degli AC | d5ccbb3 | Controllo automatico in `npm run check` (D-022). |

Correzioni dalla review della milestone (commit di chiusura):

- `wrangler` non controlla più gli aggiornamenti su npm durante i test (`WRANGLER_HIDE_BANNER`).
- `.dev.vars.example` non attiva più `ENV` ed `EXTERNALS`, che finivano anche nella build.
- Il test di M0-T1 controlla anche il workspace `fakes`.
- D-017 aggiornata.

## Criteri di accettazione

- Automatici: 26, tutti con test e tutti verdi.
- Manuali, da fare:
  - **M0-T6-AC2**: collegare un canale con `webhook.incoming` usando un'app Discord di prova. Passi in `docs/spikes.md`. Serve prima di M2-T4.
  - **M0-T6-AC3**: controllare la forma reale di `cubeJSON` su un tuo cubo. Passi in `docs/spikes.md`. Serve prima di M3-T1.

## Decisioni da approvare

Decise da me su tua delega. Sono in `docs/decisions.md`.

- D-013…D-016: versioni (TypeScript 6.0.3, Drizzle 0.45) e correzioni al piano.
- D-017…D-022: scelte tecniche di M0.
- DEV-001…DEV-003: deviazioni dal design (stato del canale, revoca degli inviti, URL del webhook incollato).
- A-011…A-013: assunzioni nuove (conteggio dei pick, tempo d'attesa visibile, modifiche del proprietario del cubo).

## Rischi e debiti tecnici

Da sistemare prima dei task indicati:

1. **E2e senza blocco della rete** (prima di M2-T5 e M3-T4). Serve un controllo Playwright che faccia fallire ogni richiesta fuori da localhost, con le immagini delle carte servite in locale (D-021).
2. **E2e sul database di sviluppo** (prima di M2-T5). I test e2e scrivono nel tuo D1 locale e avviano sempre tutti e due i server. Proposta: una cartella separata per gli e2e e solo il server necessario.
3. **Fake nel bundle di produzione** (entro M9). Oggi li spegne solo `ENV`. Proposta: escluderli dalla build di produzione.
4. **Login in M2-T1.** Il redirect a Discord in modalità finta deve puntare a `/__fakes/discord/oauth2/authorize`.
5. **Token nei log** (prima di M2-T4). Serve un gestore degli errori che non scriva mai URL o token.
6. **Prova da telefono vero.** Il cookie `__Host-session` richiede HTTPS. Su `http://192.168…` dalla rete di casa il login di prova non funziona. Si prova da telefono solo dopo il deploy, oppure con un tunnel HTTPS.
7. **Modello dati** (in M1). Fissare la base dei numeri: sedie da 0, round e pick da 1. Valutare `UNIQUE (draft_id, seat_no)`.
8. **Inviti** (M2-T3). Valutare di salvare l'hash del token, come per le sessioni.
9. **Durata di `check`.** Oggi circa 2–3 minuti, per via dei test di M0-T1 che rilanciano `check`. Da tenere d'occhio.

## Domande per Alex

1. **Prove manuali.** Le fai tu prima di M2-T4 e M3? Proposta: sì, con un tuo server Discord di prova e il link del tuo cubo.
2. **Decisioni.** Approvi D-013…D-022, DEV-001…DEV-003 e A-011…A-013? Proposta: sì. Quelle che vuoi cambiare le correggo prima di M1.
3. **Cubo.** Posso leggere io il JSON pubblico del tuo cubo da CubeCobra (una sola richiesta, in sola lettura, fuori dai test) per fare io AC3? Proposta: sì, se mi mandi il link.

## Prossima milestone

M1 — Motore del draft, TypeScript puro in `packages/engine`, solo test unit.

- Si parte con M1-T1 (generatore pseudo-casuale) e M1-T3 (passi di un pacchetto), in parallelo.
- In parallelo con M1 possono girare M2 (login e gruppi, con il Discord finto) e M3-T1 (parser di `cubeJSON`).
- Proposta: M1 per prima, da sola. È il cuore dell'app, e M2-M3 lavorano meglio con il motore già fermo.
