# CIA tests

Two checks of the Credit Intelligence Agent's question mode, both against a deployed CIA on the demo data.

| | What it checks | When |
|---|---|---|
| `run.mjs` (harness) | 9 questions in `questions-stories.json`: must-mention facts, sources, confidence | Every deploy (CI) |
| `eval.mjs` (eval) | About 67 questions checked against the database: first the facts handed to the model (no model call), then a sample of live answers and their suggested follow-ups | Weekly, and on demand |

## Setup

    export SUPABASE_URL="https://<your-project>.supabase.co"
    export SUPABASE_ANON_KEY="<anon key>"
    export CIA_INTERNAL_TEST_SECRET="<same value as the edge function secret>"

`CIA_INTERNAL_TEST_SECRET` lets the tests skip the per-visitor question limit of the public demo. Generate one with `openssl rand -hex 32` and set it as an edge function secret too. The eval also needs `DATABASE_URL` (read-only queries) for its answer key.

## Run

    node tests/cia/run.mjs      # harness: results in tests/cia/results/<timestamp>.json
    node tests/cia/eval.mjs     # eval: EVAL_LIVE=all for every question live, EVAL_ONLY="words" for one
