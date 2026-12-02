# CreditPilot — rules for contributors and coding agents

Read at the start of every Claude Code session in this repo. These rules keep the numbers right, the data safe and production predictable. How the system works: [README](README.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/AGENTS.md](docs/AGENTS.md).

## The model explains numbers; code computes them

A language model must never add, average, count or rank values across more than a couple of records, however careful the prompt: the same question can give different totals.

- Compute every aggregate, ranking and list in code (a SQL view, an RPC, or a reduce over fetched rows) and hand it to the model as a fact.
- A complete list goes into the answer through a marker (`{{HIGH_RISK_LIST}}`, `{{INDUSTRY_LIST}}`, …) that code replaces; the model never names a list's members itself.
- Before wiring new data into a prompt, ask: does the model have to sum, average or count records? If so, compute it first.
- Reference: `supabase/functions/cia-agent/index.ts`, the sections starting with `OFFICIAL`.

## One rule, one place

- Every threshold is part of the company's Credit Policy (`supabase/functions/_shared/policy`) and read with `loadPolicy` / `policyFor`. Screens import the same modules (`score_scale.ts`, `policy/defaults.ts`); SQL that applies a policy reads `company_settings`. Before changing a rule, search for every other copy of its numbers.
- `publishEvent` is the only way to write `credit_events`.

## Secrets

- Never print a credential: to check that a variable is set, show its name only (`env | cut -d= -f1 | grep -i database`). A Postgres URL contains its password.
- If a credential is ever shown, say so at once and recommend rotating it.
- Secrets never go in code, commits, the frontend or chat. Production values live in `.env.production` (gitignored) and in GitHub/Supabase secrets.

## Shipping

Work goes on a branch and a pull request. CI must be green before merging: unit tests, Deno check, migration dry run, Page check, Demo stories, Fresh install, and the CIA harness. Every merge to `main` runs **Deploy**: secrets sync, backup, migrations, changed functions, and the CIA harness again. Anything that deletes data waits for the owner's go-ahead.

- Deploy and migrate only through the workflow or `scripts/deploy.sh <fn> prod` and `scripts/migrate.sh <file.sql> [--apply]` (dry run by default), never with bare `supabase functions deploy`, `supabase db push` or `psql -f`. Read-only queries are fine.
- Run production commands with `npm run db:prod -- <command>`: it loads `.env.production` for that command only and refuses to run unless the URLs point at the production project.
- The Deploy workflow moves the `prod-migrated` / `prod-deployed` tags; move them by hand only if production was changed outside the workflow.

## Migrations

- Check that a column or function does not exist yet before adding it (`src/integrations/supabase/types.ts`, earlier migrations). `tests/guards/migrations.test.ts` fails on adding an existing column and on calling a function by a schema it was moved out of.
- No `BEGIN`/`COMMIT` in a migration file: `migrate.sh` wraps it in a transaction for its dry run.
- New tables start closed (row-level security on, restrictive policies); `tests/security/check-public-access.sh` checks what a signed-out visitor can reach.

## Demo data comes from the story table only

The public demo is built from `supabase/functions/_shared/demo/stories.ts` (40 fictional customers, one story each) by `buildDemo(today)`; Reset Demo and the daily refresh rebuild it.

- Never add or change demo rows with a migration or by hand: change the story table and its expected outcome in the same pull request.
- Every company, person and source in the demo is fictional (sites on example.com, news from "Demo Newswire"). Never write invented news, filings or scores about a real company, in the demo or in tests.
- Dates are relative to today; nothing in the demo stores a calendar date of its own.

## Check what users see

Before merging a change to what users see, open the affected pages on the pull request's Vercel preview and look for codes, `undefined`, `NaN`, wrong labels and numbers that disagree with another page. The Page check in CI catches the obvious ones; it does not replace looking. Do not ask the CIA on a preview just to check a page: every live answer costs money.
