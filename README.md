# Product Boilerplate for Claude Code

A starting repo for building and launching a whole product with a team of Claude agents: idea, design, API, mobile app, web, admin panel, marketing, store pages and support.

You talk to one session, the **PM**. It plans the work, runs 14 role agents, has the code tested and reports back. You decide, commit and publish.

**What is in it:**

| Part | State |
|---|---|
| Agent team | Ready: 14 roles, slash commands, code rules, and a guard that blocks commits, deploys and secret files |
| API (`apps/api`) | Ready: NestJS 12 with auth, roles, mail, queues, webhooks, health checks and Swagger |
| Mobile (Expo), web, admin | Empty folders. The agents create these apps in the first task |
| Design, marketing, store, product | Folders and templates that the agents fill |
| Infra (`infra`) | Terraform for GCP or AWS. Deploy is off by default |

## Start a new project

1. Make your own **private** repo from this one: "Use this template" on GitHub if the button is there, or clone it and push it to a new repo. Do not fork it: a fork of a public repo stays public.
2. Install [Claude Code](https://code.claude.com/docs), Node, pnpm and Docker (versions in [Run the API](#run-the-api)), then run `pnpm install`.
3. Run `claude` in the repo and pick Opus for the PM session.
4. Run `/project-setup`. It asks for the name, the idea, the parts to build and the language of the MD files.
5. Say what you want to build, also when it is only a rough idea.

> [!WARNING]
> **Made a project from this template?** The template ships empty `docs/` and `communication/` folders, so git still tracks them even though `.gitignore` lists them. Run this once in your new project and commit, or your plans and team messages can end up in git:
>
> ```bash
> git rm -r --cached docs communication
> ```
>
> `/project-setup` reminds you about this.

## Working with Claude Code

Just tell the PM what you want: "Users should be able to delete their account" or "Plan the launch for next month". It starts the right agents and checks their work. You never carry messages between agents.

**Only a rough idea?** Say it as it is ("I want to make an English learning app") or run `/product-brief`. The PM talks it through with you like a business analyst: who it is for, which feature carries it, what comes first and what never. The result is `product/brief/PRODUCT.md`, and nothing gets designed or built before you say yes to it.

### The team

| Agent | Job | Model | Writes in |
|---|---|---|---|
| `analyst` | checks the product brief for gaps, writes feature specs | opus | `product/brief`, `product/specs` |
| `backend` | API, database, infra files | opus | `apps/api`, `infra` |
| `mobile` | iOS and Android app (Expo) | opus | `apps/mobile` |
| `web` | site, web app, admin panel | sonnet | `apps/web`, `apps/admin` |
| `designer` | screens, design system, images | opus | `design`, Figma |
| `tester` | writes tests, reviews every code change | sonnet | test files, `tasks` |
| `test-runner` | runs the commands for the tester | haiku | nothing |
| `security` | sensitive changes and releases | sonnet (opus when critical) | nothing |
| `marketing` | brand, launch plan, posts, landing copy | opus | `marketing` |
| `release` | store pages, release checklist, ship steps | sonnet | `store` |
| `researcher` | competitors, users, idea checks | sonnet | `product/research` |
| `growth` | what to measure, reports | sonnet | `product/metrics` |
| `legal` | privacy, terms, KVKK/GDPR drafts | opus | `product/legal` |
| `support` | sorts user feedback, drafts replies, keeps the FAQ | sonnet | `product/support` |

**Yours alone:** commits, pushes and PRs, deploys, store uploads, posts and emails, and anything that costs money. Agents prepare these and give you the steps.

**Task flow:** task file → agents → tester (and security for sensitive work) → fixes until PASS → `/task-done` → you commit. Work without code goes to you for a yes instead of the tester.

**Agents do not message each other.** They share files: the task file, specs, `DESIGN.md`, `BRAND.md` and Swagger. What the next agent must know goes under "Handoffs" in the task file, so you can always read who told whom what.

### Files

| File | What it does |
|---|---|
| [`CLAUDE.md`](CLAUDE.md) | Main rules: project info, hard rules, team, task flow, MD folders |
| `.claude/agents/` | One file per role: job, limits, model and skills |
| `.claude/rules/` | Code rules for the API, mobile, web and Terraform. They load by folder |
| `.claude/skills/` | Slash commands (below) |
| `.claude/templates/` | MD templates for tasks, logs, campaigns, posts and releases |
| `.claude/settings.json` | Blocks commit/push, deploy commands and secret files (`.env`, `*.tfvars`, keys) |
| `.claude/hooks/guard.mjs` | Blocks env and secret files, commit/push/deploy commands, secret managers, tests or app starts outside the tester, and tester writes to app code |

The guard fails closed: if it cannot run (for example `node` is not on your PATH), Claude's tool calls are blocked until you fix it. It needs Claude Code 2.1.295 or newer.

**Slash commands:**
- `/project-setup`: first run on a new project or a new clone. Asks the project questions, creates the folders and checks the skills.
- `/product-brief`: talks a rough idea or a vague feature through with you, until it is clear enough to build.
- `/task-done`: closes a task. Changelog, file moves, follow-ups and the final report.
- `/codex-image`: makes an image with your Codex login.
- `/compare-branches`: before you commit, checks other devs' branches for overlaps and conflicts.
- `/message <team> <topic>`: writes a message MD for people outside this repo, or handles the inbox.

### Work with Codex

Codex uses the same rules, roles and guard as Claude Code. Nothing is copied: `AGENTS.md` sends Codex to `CLAUDE.md`, and the files in `.codex/agents/` send each role to its file in `.claude/agents/`.

1. Install Codex CLI 0.180.0 or newer and run `codex` in the repo.
2. **Trust the project** when Codex asks. Without it, Codex ignores everything in `.codex/`.
3. Type `/hooks`, read the guard hook and **trust it before you do any work**. Until then nothing stops Codex from reading `.env`, running tests or writing outside a role's folder.
4. Codex asks again when `hooks.json` changes, but **not** when a script changes. So review every change to `.codex/hooks/guard.mjs` and `.claude/hooks/guard.mjs` before you run Codex on it.
5. Slash commands start with `$` in Codex: `$project-setup`, `$task-done`.

| File | What it does |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Sends Codex to `CLAUDE.md` and lists what is different |
| `.codex/agents/` | One short file per role |
| `.codex/hooks.json`, `.codex/hooks/guard.mjs` | Run `.claude/hooks/guard.mjs` before commands, file changes and new agents |
| `.codex/rules/default.rules` | Forbids the plain form of commit, push and deploy commands (`git push`, but not `git -C . push`). The hook is the real check |
| `.agents/skills` | Link to `.claude/skills`. On Windows, git needs `core.symlinks=true` |

Do not run the Codex import of Claude files here. It makes copies that point to folders that do not exist.

### Skills the agents use

These are not in the repo. A missing skill is skipped without an error, so check them on a new machine (`/project-setup` helps).

| Skill | Used by | How to get it |
|---|---|---|
| `figma:*` | designer, mobile, web | Figma plugin in your claude.ai account |
| `engineering:*` | tester, backend, security, release | Engineering plugin in your claude.ai account |
| `marketing:*` (optional) | marketing | Marketing plugin in your claude.ai account |
| `expo:*` | mobile, release | `claude plugin install expo@claude-plugins-official` |
| `react-native-best-practices` | mobile | `npx skills add software-mansion-labs/skills --skill react-native-best-practices -g -a claude-code` |
| `vercel-react-best-practices` | web | `npx skills add vercel-labs/agent-skills --skill vercel-react-best-practices -g -a claude-code` |
| `antislop`, `-ui`, `-human`, `-layoutmobile` | designer, marketing, web, mobile, release, support | `npx antislop-ai`, then `npx antislop-ai --mode during` |
| Codex CLI 0.180.0 or newer | designer, marketing | `npm install -g @openai/codex@latest`, then `codex login` |

`app-store-screenshot-studio` (release) and `apple-design` (web) are personal skills. The agents work without them.

**MD folders** (`docs/`, `tasks/`, `communication/`) stay on your machine (gitignored). `internal/INTERNAL_CHANGELOG.md` is committed and shared by the devs. `design/`, `marketing/`, `store/` and `product/` are committed. Put exports with user data only in `product/metrics/raw/` or `product/support/raw/`, which git ignores. Personal Claude settings go in `.claude/settings.local.json` (gitignored).

## Project structure

```
apps/
├── api/                    NestJS API (its own Dockerfile, tests and .env.example)
│   └── src/
│       ├── main.ts         bootstrap: helmet, CORS, validation, Swagger
│       ├── app.module.ts   modules + global guards
│       ├── swagger/        Swagger setup
│       └── modules/
│           ├── shared/     common (config, errors, guards, decorators), database, redis
│           ├── platform/   auth, mail, queue, webhooks, health, internal, seeds
│           ├── user/       features the apps call: account
│           └── _template/todo/   copy this to start a new feature
├── mobile/                 Expo app (created in the first mobile task)
├── web/                    public site and web app (created in the first web task)
└── admin/                  admin panel (created in the first admin task)
design/                     design direction (DESIGN.md) and images
marketing/                  brand, campaigns, posts, images
store/                      store texts, screenshots, release files
product/                    product brief, feature specs, research, metrics, legal drafts, support
infra/                      Terraform for GCP (infra/gcp) or AWS (infra/aws), see infra/README.md
test/                       tests for the repo itself: guard hook, deploy workflow, version pins
.claude/                    Claude Code setup (see Files above)
.codex/, .agents/           Codex setup, points to .claude/ (see Work with Codex)
```

**New API feature** (paths in `apps/api/`): copy `src/modules/_template/todo` into `src/modules/user/<name>` or `admin/<name>`, rename it, add its table in `src/modules/shared/database/schema/`, and import the module in `app.module.ts`. Code rules: [`.claude/rules/nestjs.md`](.claude/rules/nestjs.md).

## The API

**Stack:** NestJS 12 · TypeScript 6 · Drizzle ORM + PostgreSQL · Redis · BullMQ · Zod · Pino · Swagger · Node 26 · pnpm

### Run the API

Needs Node 26.12.1 or newer (`nvm use` picks the version in `.nvmrc`; older 26.x has known security bugs, fixed in the 26.12.1 security release), pnpm (`npm install -g pnpm`; it switches to the version in `package.json` by itself) and Docker.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # then fill in your values
docker compose up -d                     # local PostgreSQL + Redis
pnpm db:push                             # create the tables in the local DB
pnpm start:dev                           # http://localhost:3000
```

Swagger: http://localhost:3000/api/v1/docs (mobile view: `/api/v1/mobile/docs`).

### What is inside

Paths start in `apps/api/src/modules/`.

| Feature | What it does | Where |
|---|---|---|
| Auth | Email + password (register, login, email verification, forgot/reset/change password, logout), Google and Apple sign-in, JWT access + rotating refresh tokens | `platform/auth` |
| Account | See the own account, change the name, delete the account for good. Deletion asks for the password or a new Google/Apple sign-in | `user/account` |
| Error tracking | Optional Sentry reports for unexpected errors (5xx, failed jobs, startup, migrations). Error texts are hidden, and no user data is sent except the user ID. Off without `SENTRY_DSN` | `shared/error-tracking` |
| Guards | Every route needs a JWT unless `@Public()`. `@Roles(UserRole.ADMIN)` for admin routes. `@ApiKeyAuth()` for server-to-server routes | `shared/common/guards` |
| Rate limits | 100 requests/min per IP everywhere, 5/min on login, register and password routes | `../app.module.ts`, `auth/decorators` |
| Mail | Queued emails (ZeptoMail) with HTML templates. Skipped with a warning until configured | `platform/mail` |
| Webhooks | Signed (HMAC) outgoing webhooks with retries. Import `WebhookDeliveryModule` in the feature that needs it | `platform/webhooks` |
| Queue | BullMQ on Redis, shared by mail and webhooks | `platform/queue` |
| First admin | Creates an admin on startup from `FIRST_ADMIN_EMAIL` / `FIRST_ADMIN_PASSWORD` | `platform/seeds` |
| Health | `GET /health` (alive), `GET /health/ready` (DB + Redis) | `platform/health` |
| Errors | One error format with stable codes, one file per enum | `shared/common/errors` |
| Example | Full CRUD feature to copy from | `_template/todo` |

#### Response format

Every `/api/v1` response uses one envelope. The HTTP status is the truth; `success` repeats it.

```jsonc
{ "success": true, "data": { }, "meta": { } }                                  // 2xx (a 204 has no body)
{ "success": false, "error": { "code": "AUTH_INVALID_CREDENTIALS", "message": "...", "details": [] } }
```

Clients should branch on `error.code`, never on `message`.

#### Auth endpoints (`/api/v1/auth`)

| Method | Path | Access |
|---|---|---|
| POST | `register`, `login`, `google`, `apple` | Public, 5/min |
| POST | `register/verify-email`, `register/verify-email/resend` | Public, 5/min |
| POST | `forgot-password`, `reset-password` | Public, 5/min |
| POST | `refresh` | Public |
| PATCH | `change-password` | Logged in, 5/min |
| POST | `logout` | Logged in |

Email codes (verify and reset) allow 5 tries per code. After 10 wrong codes or 10 code mails in one day, that email waits up to 24 hours. Auth errors use `AUTH_*` codes, for example `AUTH_INVALID_CODE` or `AUTH_WRONG_PASSWORD`.

#### Account endpoints (`/api/v1/users/me`)

| Method | Path | What it does |
|---|---|---|
| GET | `/` | The own account, with `provider` and `hasPassword` |
| PATCH | `/` | Change `firstName` and `lastName` |
| POST | `/delete` | Delete the account for good, 5/min |

To delete, the app sends `password`, or a new `idToken` from the `provider` of the account. When `provider` is `apple` it also sends a new `appleAuthorizationCode`, also together with a password, because Apple asks apps to revoke the user's tokens. Set `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` for that; without them the account is still deleted, with a warning in the log. Admins cannot delete themselves here.

After 10 wrong passwords in 24 hours, changing the password and deleting with a password are blocked for that account. A password reset by email lifts the block.

### Environment variables

All of them are listed with short notes in [`apps/api/.env.example`](apps/api/.env.example) and checked at boot by [`env.schema.ts`](apps/api/src/modules/shared/common/config/env.schema.ts). The API does not start with an invalid value. The file belongs in `apps/api/.env`, not in the repo root. In production `JWT_SECRET` must be a random value of 32+ characters.

## Scripts

Run them in the repo root. `build`, `lint`, `format` and `test` run for every app. For one app, add a filter: `pnpm --filter api test`.

| Command | What it does |
|---|---|
| `pnpm start:dev` | API dev server with watch |
| `pnpm build` | Build every app |
| `pnpm --filter api start:prod` | Run the API build |
| `pnpm lint` / `pnpm lint:check` | Oxlint (fix / check) + project rules ([`check-rules.mjs`](apps/api/scripts/check-rules.mjs)) |
| `pnpm format` / `pnpm format:check` | Oxfmt |
| `pnpm test` / `pnpm test:e2e` | Jest unit / repo tests + e2e (needs `docker compose up -d --wait db-e2e redis-e2e`) |
| `pnpm test:repo` / `pnpm --filter api test:cov` | Repo tests only / API coverage |
| `pnpm db:generate` / `db:migrate` / `db:push` / `db:studio` | Drizzle migrations and tools |

**e2e on other ports:** set `E2E_PG_PORT` and `E2E_REDIS_PORT` for Docker, and `E2E_PG_URL` and `E2E_REDIS_URL` for the tests.

**Project rules** (`pnpm lint:check`): one class per `*.dto.ts`, one enum per file in an `enums/` folder, no `any`, no `as unknown as`, no `as never`, no `Promise<any|unknown>`, no database access in a `*.service.ts`.

## Git and CI

- Commit messages follow Conventional Commits (`feat(auth): add apple login`), checked by commitlint.
- Pre-commit: lint + format on staged files and a gitleaks secret scan. Pre-push: lint, format check and build.
- CI (GitHub Actions): secret scan, lint, format check, build and unit tests, plus e2e tests with Postgres and Redis, on every PR. A PR that changes only `*.md` files skips the API e2e tests.
- Work on a branch and merge through a PR. Migrations are generated at merge or release time, not on feature branches.

## Deploy

Terraform builds the infra on GCP (Cloud Run) or AWS (ECS Fargate). A manual GitHub **Deploy** workflow ships new versions.

Deploy is **off by default**, so a fresh copy never deploys. Turn it on by setting the repository variable `DEPLOY_TARGET` to `gcp` or `aws`. Steps: [`infra/README.md`](infra/README.md).

## Known limits

- **Rate limits behind the HTTPS load balancer.** The auth limit is 5 tries per minute per IP. With `enable_lb = true`, the app may see the load balancer's IP for every user (`trust proxy` is 1 in `src/main.ts`). Then all users share one limit. Check `req.ip` on a test deploy before you turn the load balancer on. The default deploy has no load balancer and is fine.
- **The guard is a safety net, not a sandbox.** It reads shell commands, not other languages, so a command that a Python or Node script builds can get past `.claude/hooks/guard.mjs`. A few rare zsh forms pass too, like `set -4` (a plain `*` then matches hidden files) or a `for ((...))` loop without `do`. Claude does not write these by accident. Where the guard cannot read a command, it blocks it: code piped into a shell, a variable or glob as the command name, unusual heredoc delimiters.
- **The guard is weaker in Codex.** It works only after you trust the project and the hook. The folder of a role limits file edits, not files written from the shell, and in Codex every role has a shell (in Claude Code four roles have none). Codex does not check text typed into a program that already runs, and it has no second block for secret files like the `deny` list in `.claude/settings.json`. Your Codex sandbox and approval settings are the real border for changes and the network, so do not turn them off. They do not stop Codex from reading files such as `.env`.
- **`pnpm audit`** still shows a few low and moderate warnings in development tools (`glob` and `minimatch` under jest and the Nest CLI). They never reach production. `pnpm audit --prod` must stay clean.
- **Unverified accounts.** When somebody signs in with Google or Apple and an account with that email was never verified, the account is taken over: password, session and names of the first person go. Data they already created stays, and their access token works until it expires (15 minutes). Deleting the old account would also hit real users who never verified. Does your product show private data right after sign-in? Then ask for a verified email first. Verifying an email with the code keeps the password that was set at sign-up, so never lead people who did not sign up themselves to that step.
- **Apple tokens** are revoked only when Apple is the last sign-in the account used.
- **Swagger** does not list `AUTH_PROVIDER_DISABLED` on the Google and Apple routes, or `AUTH_SOCIAL_ACCOUNT` on change-password. The API returns them as 400.
