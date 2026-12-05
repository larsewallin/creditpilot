# Run CreditPilot yourself

Two ways: the demo on your own computer (one command), or your own production install on a free Supabase project. Both run the same code as the hosted demo; the only switch between demo and production is `DEMO_MODE`.

## A. The demo on your computer

You need [Docker Desktop](https://docs.docker.com/get-docker/) (running) and [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/larsewallin/creditpilot.git
cd creditpilot
scripts/setup-local.sh
```

This starts a local Supabase stack in Docker (database, sign-in, edge functions), applies every migration and creates three sign-in accounts, whose passwords it prints once. Then, in two terminal windows:

```bash
npx supabase@3.1.0 functions serve --env-file supabase/functions/.env.local   # agents and CIA
npm run dev                                                                    # web app
```

Open http://localhost:5173, sign in, and press **Reset Demo** on the Actions page: it builds the demo portfolio (40 fictional customers with invoices, payments, news and filings) and runs the agents on it.

Optional keys, read from your shell when you run the setup script:

| Variable | What it adds |
| --- | --- |
| `ANTHROPIC_API_KEY` | CIA answers questions; AI tagging in the agents (or use your own model, see [section C](#c-use-your-own-model)) |
| `TAVILY_API_KEY` | Live news search for the News agent (production) |
| `KEEN_API_KEY` | Keen scores at onboarding (ask the Keen team for a key); without it, onboarding uses your other score sources |

Company Lookup and Trade Credit Monitor use their free hosted copies. Point `COMPANY_LOOKUP_URL` or `TCM_API_URL` at your own copies if you run them (both are MIT and run with `npm run dev`).

`ADMIN_EMAIL=you@company.com scripts/setup-local.sh --empty` sets up the same stack without the demo data, with one admin account (its password is printed once) and nothing readable without signing in. Stop everything with `npx supabase@3.1.0 stop`.

The same setup runs from scratch in CI on every change to the schema, the seed or the setup script (`.github/workflows/fresh-install.yml`), so it stays working.

## B. Your own production install

1. **Create a Supabase project** at supabase.com (the free tier works). Note its project ref, URL, anon key and service role key (Project Settings → API).
2. **Create the database** from this repo (no demo data):
   ```bash
   npx supabase@3.1.0 login
   npx supabase@3.1.0 link --project-ref <your-ref>
   npx supabase@3.1.0 db push
   ```
3. **Set the function secrets** (Edge Functions → Secrets):

   | Secret | Value |
   | --- | --- |
   | `DEMO_MODE` | `false` |
   | `ANTHROPIC_API_KEY` | your Anthropic key, or the `LLM_*` settings for your own model ([section C](#c-use-your-own-model)) |
   | `SCHEDULER_SECRET` | a long random value (`openssl rand -hex 32`) |
   | `TAVILY_API_KEY`, `KEEN_API_KEY` + `KEEN_API_URL`, `COMPANIES_HOUSE_API_KEY` | optional |

4. **Let the scheduler call the agents.** In the SQL editor, store the project URL and the same scheduler secret in Vault (pg_cron reads them every 15 minutes):
   ```sql
   select vault.create_secret('https://<your-ref>.supabase.co', 'project_url');
   select vault.create_secret('<the SCHEDULER_SECRET value>', 'scheduler_secret');
   ```
5. **Deploy the functions:** `npx supabase@3.1.0 functions deploy --project-ref <your-ref>`.
6. **Deploy the web app** (Vercel or any static host) with `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_DEMO_MODE=false`.
7. **Create your first admin:** `SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/create-demo-users.mjs --admin you@company.com "Your Name"` (prints a password once). Add the rest of the team the same way or in Supabase Auth plus a row in `app_users`. There is no public sign-up: in Authentication › Sign In / Providers keep **Allow new users to sign up** off. Do **not** run the script without `--admin` here: that creates the shared demo personas.
8. **Check it is private:** Settings shows a red warning if this database is still marked as a public demo (`instance_settings.public_demo`) while `DEMO_MODE` is `false`. A fresh project starts private; nothing is readable without signing in.
9. **Load your data:** customers through onboarding or the AR aging CSV upload (AR Aging page).
10. **Choose when the agents run:** Settings › Agent schedules (defaults: news every 6 hours, SEC every 12, the rest daily, then the Risk agent and CIA's proposed actions). Settings › Credit score source puts Keen or your provider (D&B, Creditsafe, Coface, Allianz Trade, Experian…) first. "What would run now?" in Settings shows what the scheduler will start.

What changes with `DEMO_MODE=false`: the agents read live sources instead of the seed tables, the scheduler starts them on your schedules, customers are re-scored from Keen (monthly or after a new 10-K) when Keen is your first score source, and nothing ever self-resets.

## C. Use your own model

By default the CIA and the AI tagging call Claude through the Anthropic API, and the README's ["Your data"](../README.md#your-data) section lists what is sent. To keep everything inside your network, point CreditPilot at a model you run yourself. Any server that speaks the OpenAI Chat Completions API works: [Ollama](https://ollama.com), [vLLM](https://docs.vllm.ai), LM Studio, llama.cpp's server, or a gateway such as LiteLLM.

| Setting | Value |
| --- | --- |
| `LLM_PROVIDER` | `openai-compatible` |
| `LLM_BASE_URL` | your server's address, ending in `/v1`, e.g. `http://my-gpu-box:11434/v1` (Ollama) or `http://my-vllm:8000/v1` |
| `LLM_MODEL` | the model that writes answers, e.g. `qwen2.5:14b`, `llama3.1:8b`, `gpt-oss:20b` |
| `LLM_SMALL_MODEL` | optional: a smaller model for the quick calls (picking the data a question needs, suggesting follow-ups, tagging news); defaults to `LLM_MODEL` |
| `LLM_API_KEY` | optional, if your server asks for a key |

Set them as function secrets (production) or in your shell before `scripts/setup-local.sh` (on your computer). For the local stack, the functions run in Docker, so an Ollama on the same Mac is `http://host.docker.internal:11434/v1`.

Example with Ollama on your computer:

```bash
ollama pull qwen2.5:14b
LLM_PROVIDER=openai-compatible LLM_BASE_URL=http://host.docker.internal:11434/v1 LLM_MODEL=qwen2.5:14b scripts/setup-local.sh
```

What changes with your own model:
- **Nothing leaves your network.** No call goes to Anthropic, and the CIA shows no cost per answer.
- **No web research.** It uses Claude's own search tool, so it is off with any other model.
- **Answers depend on the model.** All totals, rankings and lists are computed in code, so the model only has to explain finished numbers and cite them. Larger models (14B and up) follow the citation rules more reliably than small ones. Run the CIA eval (`tests/cia/eval.mjs`) against your install to see how yours does.

All model calls go through one module, [`supabase/functions/_shared/llm.ts`](../supabase/functions/_shared/llm.ts).
