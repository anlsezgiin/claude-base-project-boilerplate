---
name: project-setup
description: Set up a project made from this boilerplate, or a fresh clone on a new machine. Asks the project questions (name, idea, parts to build, MD language, more than one dev), fills "Project info" in CLAUDE.md, creates the work folders and checks the skills the agents need. Use it when the user says init, setup or new project, or when Project info in CLAUDE.md still says NOT SET.
---

# Project setup

Talk simply. Ask with the AskUserQuestion tool and put your recommended option first.

## 1. Ask (skip what is already filled in CLAUDE.md → Project info, unless the user wants to change it)

1. **Project name**: short name of the product.
2. **What it is and for whom**: one sentence. Only a rough idea? Write it as it is. `/product-brief` makes it clear in step 7.
3. **Parts we build**: API, mobile, web, admin. More than one answer is fine, and so is "decide after the brief".
4. **MD language** for the MD files: English (recommended for mixed teams) or Turkish.
5. **More than one dev?** If yes, ask the base branch name (default `main`).

## 2. Save the answers

Update the "Project info" block in `CLAUDE.md`. Keep its format, replace every NOT SET, and remove the "Setup first" note.

- One dev: `- **Devs:** one`
- More than one: `- **Devs:** more than one → run /compare-branches before every commit and log every finished task in internal/INTERNAL_CHANGELOG.md` (keep the backticks)

## 3. Create the folders (keep files that already exist)

```bash
mkdir -p docs tasks/{todo,in-progress,done,test-logs,corrections}
mkdir -p communication/{frontend,backend,design}/{inbox,will-send,sent-waiting,sent-done}
mkdir -p design/assets marketing/{campaigns,posts,assets} store/{listing,releases,screenshots} product/{brief,specs,research,legal}
mkdir -p product/metrics/{reports,raw} product/support/{replies,raw}
```

Keep `/` out of the `{...}` lists. The guard cannot read them and blocks the command.

- `docs/PLAN.md`, `docs/ROADMAP.md`, `docs/CHANGELOG.md` from `.claude/templates/plan.md`, `roadmap.md`, `changelog.md`.
- More than one dev: `internal/INTERNAL_CHANGELOG.md` from `.claude/templates/internal-changelog.md`.

Raw exports with user data go only in `product/metrics/raw/` and `product/support/raw/`. Git ignores both.

Write the MDs in the chosen MD language.

## 4. Make the MD folders local

The template ships `docs/` and `communication/` as empty folders, so git tracks them even though `.gitignore` lists them.

- Check `.gitignore` still has `/docs/`, `/tasks/` and `/communication/`. Add them if not.
- Run `git ls-files docs communication`. If it lists files, warn the user clearly: "git still tracks `docs/` and `communication/`, so your plans and team messages can end up in a commit. Run this once, then commit:"
  ```bash
  git rm -r --cached docs communication
  ```
- Do not run it yourself. Humans do all git writes.

## 5. New project from the boilerplate only

Suggest these changes (ask before each one, do not commit):
- root `package.json` name, README title, Swagger title in `apps/api/src/swagger/setup-swagger.ts`
- real roles in `UserRole`, real error codes in `apps/api/src/modules/shared/common/errors/`
- `MOBILE_TAGS` in `apps/api/src/swagger/setup-swagger.ts`
- remove the `_template/todo` example once the first real feature exists

## 6. Check the agents' tools

Compare the skills in your own skill list with the table in `README.md` → Skills the agents use. A missing skill does not stop an agent, but its work gets weaker. List what is missing with the command from the table. Install nothing without a yes.

For images, run `codex --version` and `codex login status`.

## 7. Suggest the first steps

For a new product, in this order: `/product-brief` turns the idea into a clear product with the user, `researcher` checks the facts, `analyst` writes the feature specs, `marketing` fills `marketing/BRAND.md`, `designer` fills `design/DESIGN.md`, then the first code task. Skip what the user already has. When the brief is agreed, update "What it is" and "Parts we build" in `CLAUDE.md`.

## 8. Finish

End with the final report from `CLAUDE.md`.
