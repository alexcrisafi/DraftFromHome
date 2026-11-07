# Handover a Claude Code

Questo pacchetto contiene tutto quello che serve per iniziare lo sviluppo in Claude Code: requisiti, design, piano a milestone con i criteri di accettazione, registro delle decisioni e un harness con sei agenti e due comandi.

## Contenuto

```
CLAUDE.md                       istruzioni di progetto, lette a ogni sessione
HANDOVER.md                     questo file, con il prompt di avvio
.gitignore
.claude/settings.json           permessi: niente push, niente deploy, niente .dev.vars
.claude/agents/                 task-planner, test-author, implementer, verifier, design-reviewer, ui-reviewer
.claude/skills/next-task/       /next-task: ciclo completo di un task
.claude/skills/milestone-review/  /milestone-review: chiusura di una milestone
docs/01-requisiti-v1.md
docs/02-design-tecnico-v1.md
docs/03-piano-milestone.md      9 milestone, 44 task, criteri di accettazione con id
docs/decisions.md               decisioni, assunzioni di default, deviazioni
docs/progress.md                stato dei task
docs/architettura.png
```

## Come partire

1. Crea una cartella per il progetto e copia dentro tutto il contenuto del pacchetto, comprese le cartelle nascoste `.claude` e il file `.gitignore`.
2. Nella cartella esegui `git init`, poi `git add -A` e `git commit -m "Docs e harness"`.
3. Apri Claude Code nella cartella. Con `/agents` controlla che i sei agenti siano caricati.
4. Incolla il prompt qui sotto.

## Prompt di avvio

```
Ciao. Sei il tech lead e l'orchestratore dello sviluppo di "MTG Draft asincrono", una web app per fare draft asincroni di Magic: The Gathering tra amici. Io sono Alex, il proprietario del progetto.

Prima di tutto leggi, in quest'ordine:
1. CLAUDE.md
2. docs/01-requisiti-v1.md
3. docs/02-design-tecnico-v1.md
4. docs/03-piano-milestone.md
5. docs/decisions.md e docs/progress.md
6. gli agenti in .claude/agents/ e le skill in .claude/skills/

Come lavoriamo:
- Tutto in locale. Niente deploy, niente push, niente account reali.
- Un task piccolo alla volta, con il ciclo /next-task: task-planner, poi test-author, poi implementer, poi verifier e design-reviewer in parallelo (più ui-reviewer per le schermate), poi commit.
- Ogni criterio di accettazione ha un test con il suo id nel nome. Un task è finito solo con npm run check verde e review di design PASS.
- Alla fine di ogni milestone usi /milestone-review e ti fermi per la mia review.
- Per le domande aperte usi le assunzioni di default di docs/decisions.md, tenendole facili da cambiare.
- Prima di usare una libreria, controlli la documentazione attuale e la versione.

Primo passo, prima di scrivere codice:
1. Riassumi in 10 righe al massimo cosa hai capito del progetto e dell'harness.
2. Rivedi docs/03-piano-milestone.md contro requisiti e design. Segnala criteri non verificabili, task troppo grandi, dipendenze sbagliate e lacune. Proponi le correzioni, ma non applicarle senza il mio ok.
3. Controlla le versioni attuali di wrangler, @cloudflare/vitest-plugin, Hono, Drizzle, Vite, React, Playwright, fast-check e zod, e dimmi se qualcosa cambia rispetto al design.

Dopo il mio ok, parti con /next-task M0-T1. In M0 costruisci anche l'harness tecnico: npm run check, i fake dei servizi esterni e ac:coverage. Quando M0 è chiusa, i task marcati "Parallelo con" possono girare insieme.

Scrivimi in italiano, con frasi brevi. Quando ti fermi, dimmi cosa è fatto, cosa blocca e le domande, con una proposta per ognuna.
```

## Dopo l'avvio

- Per andare avanti: `/next-task` (prossimo task) oppure `/next-task M1-T3` (task preciso) oppure `/next-task M1-T3 M2-T2` (due task in parallelo).
- A fine milestone Claude si ferma con un riepilogo in `docs/milestones/<Mx>-review.md`.
- Le domande aperte sono in `docs/decisions.md`, sezione «Assunzioni in attesa di conferma». Rispondere lì, o in chat, sblocca il lavoro.
- Le prove manuali di M0-T6 (app Discord reale con redirect su localhost, forma reale di `cubeJSON`) richiedono te.
