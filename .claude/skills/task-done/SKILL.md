---
name: task-done
description: Close a finished task. The PM (main session) runs it at the end of every task, after the tester said PASS or, for work without code, after the user agreed. Writes the changelog, moves the task files, checks what must follow (README, messages, release, metrics) and gives the final report.
---

# Close a task

Only the PM runs this, never a role agent.

## 1. Check it is really done

**Tasks with code:**
- The last round in `tasks/test-logs/<task-name>.md` is **PASS**.
- `tasks/corrections/<task-name>.md` has no open HIGH or MEDIUM items.
- Sensitive area (list in `CLAUDE.md` → How a task runs)? The security agent looked at the final code.

**Tasks without code** (design, marketing, research, store, legal):
- Every point under "Done when" in the task file is true. Open the files and look, do not trust the report alone.
- The user saw the result and agreed.

**All tasks:** no open note under "Handoffs" in the task file. Not needed any more? Tick it and say why.

If not: stop. Report **Not done ❌** and list what is open.

## 2. Write it down

- Add an entry at the top of `docs/CHANGELOG.md` (format in `.claude/templates/changelog.md`).
- More than one dev (see `CLAUDE.md` → Project info): add an entry to `internal/INTERNAL_CHANGELOG.md` too. Use `git config user.name` and the current branch.
- Update `docs/PLAN.md` (and `docs/ROADMAP.md`) if the task was listed there.
- New app or module, changed setup, new env vars or endpoints? Update `README.md`.

## 3. Move the files

- `tasks/in-progress/<task-name>.md` → `tasks/done/` and set **Status: done**.
- Communication MDs for this task: move them to the right folder (see `CLAUDE.md` → MD files).

## 4. What follows from this task

Name only what is real. Create a file in `tasks/todo/` when the user agrees.
- The API changed: do mobile, web or admin need to follow?
- Users will notice it: a release note, a post, a store text?
- It collects new data: `EVENTS.md`, the data map, the privacy text?
- The tester left LOW items open: worth a task?

## 5. Compare branches (more than one dev only)

Run the `/compare-branches` steps and add the result to the report.

## 6. Final report

Use the final report from `CLAUDE.md`. Suggest one commit message in Conventional Commits form, or several when the change should be split.

## 7. Clean up (only with a clear yes)

Ask: "The task is in the changelog. Should I delete its task, test log and corrections files?" Delete only after the user says yes.
