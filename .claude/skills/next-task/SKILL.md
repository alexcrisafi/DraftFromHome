---
name: next-task
description: Runs the full cycle of one task (or two parallel tasks) of the MTG async draft app — plan, tests, implementation, verification, design review, UI review, commit. Use when Alex types /next-task, /next-task M1-T3, or /next-task M1-T3 M2-T2.
---

# /next-task

The main session is the orchestrator. It does not write production code or acceptance tests itself: it delegates to the agents in `.claude/agents/` and integrates their work.

## 0. Pick the task

- With an argument: use that task id (or the two ids, for parallel work).
- Without an argument: the first task in `docs/progress.md` in `todo` whose dependencies («Dipende da» in `docs/03-piano-milestone.md`) are all `done`.
- Two ids: allowed only if the plan marks them «Parallelo con» each other and both have their dependencies `done`. Otherwise run them one after the other and say why.
- Check the working tree is clean (`git status`), except for the previous task's hash in `docs/progress.md`. If not, stop and report.
- Set the task to `doing` in `docs/progress.md`.

## 1. Plan — `task-planner`

Launch `task-planner` with the task id. Read the plan.

- BLOCKING doubts (requirements, design and ACs disagree; an AC cannot be verified; a design deviation is needed): set the task to `blocked`, add the question to «Assunzioni in attesa di conferma» in `docs/decisions.md` with a proposed default, and stop for Alex (see «Stop» below).
- NON-BLOCKING doubts: apply the default assumption from `docs/decisions.md` and go on.

## 2. Tests — `test-author`

Launch `test-author` with the task id and the plan. Check its report: every non-manual AC has a test with the AC id in the name, and each test fails for the right reason. If not, send it back once with the specific gap.

## 3. Code — `implementer`

Launch `implementer` with the task id, the plan and the list of acceptance tests.

- If it reports a test it believes is wrong: judge it. If the test is wrong, ask `test-author` to fix it (never the implementer). If the AC itself is wrong, stop for Alex.
- If it reports a needed design deviation: write it in «Deviazioni dal design» in `docs/decisions.md` and stop for Alex.

Parallel tasks: launch one `implementer` per task with `isolation: "worktree"`. Then integrate one task at a time into the main tree, and run step 4 after each merge.

## 4. Verify and review — in parallel

Launch these together in one message (all read-only):

- `verifier` (with «UI task: yes» when the task has «Test: e2e» for screens).
- `design-reviewer` with the diff range.
- `ui-reviewer` only for tasks with screens (M2-T5, M3-T4, M4-T3, M4-T4, M5-T4-AC3, M6-T4, M7-T4, M8-T3, and any task whose card says «revisione UI»).

## 5. Corrective cycle

If anything is RED or FAIL, send the findings to `implementer` (or to `test-author` for a test defect), then repeat step 4.

Count the corrective cycles. After 3 in a row without closing the task, set it to `blocked` and stop for Alex.

## 6. Close

When `npm run check` is green, design review is PASS, and UI review is PASS (if run):

1. Set the task to `done` in `docs/progress.md`. Add a short note if useful.
2. Run `npm run ac:coverage` (when it exists) to confirm the `done` state is covered.
3. One local commit for the task: `git add -A` then `git commit -m "M1-T3: <task title>"` with the attribution lines required by the session. Never push.
4. Write the short commit hash in the «Commit» column of `docs/progress.md`. Do not amend: amending changes the hash. Leave this one-line change uncommitted; it goes into the next task's commit (this is the only change allowed in the tree at step 0).
5. Tell Alex in Italian, in 3–5 short lines: task closed, what changed, assumptions used, next task.

If the task was the last of its milestone, run `/milestone-review` instead of starting the next task.

## Stop

When you stop for Alex, write a short summary in Italian: what is done, what blocks, the questions with a proposal for each. Add new questions to the assumptions table in `docs/decisions.md`.

## Hard rules

- Everything local. Never `wrangler deploy`, `git push`, `--remote` D1 commands, real Discord apps or real accounts.
- No real external calls in tests (`EXTERNALS=fake`).
- One task at a time (or a declared parallel pair). No work outside the task.
- The implementer never edits acceptance tests.
