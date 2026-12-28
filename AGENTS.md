# AGENTS.md

Rules for Codex. Claude Code and Codex share one set of rules, and it lives in `CLAUDE.md` and `.claude/`.

**Before anything else, read [`CLAUDE.md`](CLAUDE.md) completely and follow it.** It says who you are (the PM, or a role agent), how a task runs, and the hard rules. This file only lists what is different in Codex. Cannot read it? Stop and tell the user.

The most important rules, in case you read nothing else:

- Never commit, push, merge, deploy, publish or send anything. Humans do that.
- Never read or edit `.env` files or other secrets.
- Only the `tester` and `test-runner` agents run tests or start an app.
- A blocked call stays blocked. Tell the user, do not look for a way around it.

## In Codex it works like this

| `CLAUDE.md` says | In Codex |
|---|---|
| `.claude/agents/<role>.md` | Start the agent `<role>` from `.codex/agents/`. It reads the same `.md` file |
| `/project-setup`, `/task-done` and the other slash commands | `$project-setup`, `$task-done`. `.agents/skills` is a link to `.claude/skills` |
| `.claude/rules/` load by folder | They do **not** load by themselves. Read the file from the table below first |
| `.claude/settings.json` and the guard | `.codex/hooks.json` runs the same guard, but only after the user trusts it with `/hooks`. `.codex/rules/` forbids the plain forms of git and deploy commands |
| Agent models (opus, sonnet, haiku) | Ignore them. Use the model of the session |
| `SendMessage` to an agent | Send the same agent a follow-up message |
| File changes | Only with the `apply_patch` tool, never `apply_patch` in the shell |
| `AskUserQuestion` | Ask in the chat, all questions at once |
| Skill tool, plugins like `figma:*` or `engineering:*` | Use a Codex skill or plugin for the same job. None there? Do it by hand and say so in the report |
| `/codex-image` | Make the image with your own image tool |

## Code rules: read them before you change code

| You change | Read first |
|---|---|
| `apps/api/` | `.claude/rules/nestjs.md` |
| `apps/mobile/` | `.claude/rules/mobile.md` |
| `apps/web/`, `apps/admin/` | `.claude/rules/web.md` |
| `infra/`, `.github/workflows/`, `apps/api/Dockerfile` | `.claude/rules/terraform.md` |

## Changing the rules

Change `CLAUDE.md` or `.claude/`, never a copy. A new role needs a file in `.claude/agents/` and a short one in `.codex/agents/` with the same name and description. A new "deny" command in `.claude/settings.json` goes into `.codex/rules/default.rules` too.
