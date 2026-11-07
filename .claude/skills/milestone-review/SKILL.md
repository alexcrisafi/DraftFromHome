---
name: milestone-review
description: Closes a milestone of the MTG async draft app — full checks, end-to-end run, fresh design review of the whole milestone, review report in docs/milestones/<Mx>-review.md, then stops for Alex. Use when the last task of a milestone is done, or when Alex types /milestone-review M1.
---

# /milestone-review

## 0. Scope

- Milestone id from the argument, or the milestone of the last `done` task.
- Every task of the milestone must be `done` in `docs/progress.md`. If not, list the missing ones and stop.
- The working tree must be clean.

## 1. Full checks — `verifier`

Launch `verifier` with: run `npm run check`, `npm run test:e2e` and `npm run ac:coverage`; list every AC of the milestone with its test and result; list the `(manuale)` ACs separately.

## 2. Milestone review — in parallel

Launch together:

- `design-reviewer` on the whole milestone diff (`git diff <commit before the first task of the milestone>..HEAD`). Ask for: design conformance across tasks, consistency between tasks, security rules, leftovers (TODO, dead code, skipped tests), deviations not recorded in `docs/decisions.md`.
- `ui-reviewer` if the milestone has screens: all screens of the milestone at 390×844.

## 3. Report

Write `docs/milestones/<Mx>-review.md` in Italian, short sentences:

- **Stato**: verde o rosso, con l'esito dei comandi.
- **Task chiusi**: tabella task, commit, note.
- **Criteri di accettazione**: quanti automatici e passati; elenco degli AC `(manuale)` con le istruzioni per Alex.
- **Assunzioni usate** (A-xxx) e **deviazioni** da approvare.
- **Esito della review di design e UI**: findings ancora aperti.
- **Rischi e debiti tecnici**.
- **Domande per Alex**, ognuna con una proposta.
- **Prossima milestone**: i primi task e cosa può andare in parallelo.

Add new questions to «Assunzioni in attesa di conferma» in `docs/decisions.md`.

Commit locally: `git add -A` then `git commit -m "<Mx>: review della milestone"` with the attribution lines required by the session. Never push.

## 4. Stop

Stop and tell Alex in Italian, in a few short lines: milestone closed or not, what to check by hand, the questions with a proposal for each, and the path of the report. Do not start the next milestone without Alex's ok.
