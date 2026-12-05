# CreditPilot

**Perplexity for trade credit.** Ask anything about your customer portfolio in plain English. The assistant reads your customers, invoices, payments and the alerts its monitoring agents raise, checks the web for current news (on your own install), and cites every figure it gives you. Agents can propose actions, such as a lower credit limit, but nothing changes until a person approves it. Every rule behind an alert or a proposal comes from the company's own **[Credit Policy](#the-credit-policy)**.

Open source (MIT). **Live demo: [creditpilot.vercel.app](https://creditpilot.vercel.app)**, no sign-up needed.

![Ask anything about your customer portfolio](docs/images/cia-home.jpg)

---

## What the assistant (CIA) does

| | |
|---|---|
| **Answers from your data, with sources** | Every claim carries a numbered citation. Click it to see the record behind it: an invoice, a payment, an agent's alert. |
| **Reads the web too** | For a question about a customer, a sector or "what's happening", it searches the web and puts the news next to your exposure. Web facts are cited to their pages. Figures about your own customers only ever come from your data. *Off in the public demo, which runs on fictional companies; on when you [run it yourself](#run-it-yourself).* |
| **Shows its work** | You see each step as it happens ("Reading 1 customer, 8 payments, 5 credit events…", "Searching the web: …"), then the answer as it is written. |
| **Never does the arithmetic itself** | Totals, aging buckets, payment trends, limit use and every chart are computed in code and handed to the model as facts. The model explains numbers; it does not produce them. |
| **Ends advice with next steps** | "Should I reduce Marlow Industrial Castings' limit?" gets the facts, then 2–3 steps you can take, in CreditPilot first. Missing or out-of-date accounts become "ask for the latest annual accounts". |
| **Lets you act from the answer** | Open the customer, or approve or reject the action an agent proposed, right under the answer. |
| **Keeps the conversation** | Follow-ups stack on the page and keep the context, so "is that more than their limit?" knows who "their" is. |
| **Shares an answer** | One link opens the question, the answer, its sources and charts. |

![An answer with citations from the ledger and the web](docs/images/cia-answer.jpg)

<details>
<summary>More screenshots: the steps while it works, and a web source opened (web research runs on your own install; it is off in the public demo)</summary>

![Steps while answering](docs/images/cia-steps.jpg)
![A cited web page in the side panel](docs/images/cia-source.jpg)

</details>

### Try these in the demo

- Should I reduce Marlow Industrial Castings' credit limit?
- Where are steel prices heading, and which of our customers are exposed?
- Why is Carrick Process Equipment flagged across multiple agents?
- Which customers have the highest credit risk right now?
- Whose payments are getting worse?

The demo runs on a fictional portfolio of 40 customers in the US, Germany, the UK and Japan: every company, score, invoice, payment, event and news item is invented. It replays the same story each day with today's dates. Answers are written live by Claude (10 questions per visitor per day); a question someone already asked today is answered from the saved answer. Web research is off in the demo, since its companies are fictional.

---

## How it works

```
DATA IN            customers, AR aging (CSV from any ERP), payments, news, SEC filings,
                   sector and country data, FX rates, credit scores
     │
MONITORING AGENTS  each writes what it finds to one shared event log (credit_events)
                   AR aging · news · SEC filings · payment behaviour · industry ·
                   country · FX · credit score · sanctions
     │
CIA                reads the log and the data, answers questions with citations,
                   flags customers several agents agree on
     │
PEOPLE             approve or reject proposed actions (Actions page); nothing changes
                   without sign-off, and every decision is kept in an audit trail
```

| Agent | What it watches |
|---|---|
| AR aging | Overdue invoices and how much of each limit is used |
| News monitor | Negative news per customer, classified by severity |
| SEC monitor | Filings with distress signals (EDGAR, no key needed) |
| Payment behaviour | Customers paying later (or earlier) than they used to |
| Industry risk | Sector downturns and disruptions (FRED economic data, GDELT news) |
| Country risk | Country ratings and policy changes for where customers sit |
| FX risk | Open receivables in currencies that moved against you |
| Credit score | Score changes from the provider you choose |
| Sanctions | Customers and their owners against sanctions lists |
| CIA | Answers, daily briefing, multi-signal convergence |

New-customer onboarding (register checks via [Company Lookup](https://github.com/larsewallin/company-lookup), sanctions screening, the credit provider's report and a proposed limit for approval) is in the code and works on your own install; it is switched off in the public demo.

More detail: [docs/AGENTS.md](docs/AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## The Credit Policy

Every alert, limit proposal and answer follows one set of rules: the company's own Credit Policy, in **Settings › Credit policy**. CreditPilot ships with starting values; a credit team sets them to match its written policy and risk appetite.

| The policy decides | For example |
|---|---|
| **Payments** | How many days after the due date still count as on time; when a customer is paying late or getting slower, against its own terms |
| **Alerts** | When overdue invoices, high limit use, a falling score or a currency move raise an alert, and how serious it is |
| **Limit cuts** | The limit use at which a cut is proposed, how much each warning sign lowers it, the largest single cut, and what happens at a High risk score or in bankruptcy |
| **Approvals** | The largest limit each role or person may approve; above it, a proposal waits for someone whose authority covers it |
| **New customers** | What evidence to ask for, how the first limit is set, when screening sends an application to a person |
| **Customer groups** | Rules set differently for a group, e.g. more room for strategic accounts, no grace days for high-risk ones |

Changes are previewed before saving and every version is kept with who changed it and when. The assistant quotes the same rules, with their values, when it explains an alert or a proposal, and **Download policy** exports the whole policy as a document. The rules live in one module ([`_shared/policy`](supabase/functions/_shared/policy)) that every agent, page and the assistant read, so a threshold is never typed twice. In the demo the policy is read-only.

Not yet in the policy: the age bands for overdue invoices, the severity of SEC filing findings, and the country and industry triggers.

---

## Run it yourself

The demo on your own computer, with one command (needs Docker and Node.js):

```bash
git clone https://github.com/larsewallin/creditpilot.git
cd creditpilot
scripts/setup-local.sh
```

It starts a local Supabase stack, applies the schema and prints sign-in accounts. Then run `npx supabase@3.1.0 functions serve --env-file supabase/functions/.env.local` and `npm run dev`, open http://localhost:5173, sign in and press **Reset Demo** (Actions page) to build the 40-customer demo portfolio and run the agents on it.

For a real install on your own Supabase project (your data, `DEMO_MODE=false`, agent schedules, score sources), follow **[docs/RUN_IT_YOURSELF.md](docs/RUN_IT_YOURSELF.md)**.

---

## Your data

CreditPilot is built to run on your own infrastructure: your Supabase project (or Postgres) holds every customer, invoice and event. Vercel only serves the compiled frontend.

By default, the only outside AI calls go to the Anthropic API. **To keep everything in your network, run your own model instead** (Ollama, vLLM or any OpenAI-compatible server): set `LLM_PROVIDER`, `LLM_BASE_URL` and `LLM_MODEL`, see [Use your own model](docs/RUN_IT_YOURSELF.md#c-use-your-own-model). With Anthropic, this is what is sent:

| Feature | What is sent |
|---|---|
| CIA answers | The question, plus the records relevant to it: customer names, limits, balances, scores, invoices and payments when the question needs them, and the agents' alerts. No database IDs. |
| CIA web research | Search queries the model writes (they can include a customer's name), run by Anthropic's web search tool. Switch off with `CIA_WEB_SEARCH=off` (off by default in demo mode). |
| News monitor | Public headlines and summaries, for classification. |

Anthropic does not train on API data by default ([privacy policy](https://www.anthropic.com/privacy)). Every model call goes through one module, [`_shared/llm.ts`](supabase/functions/_shared/llm.ts).

Security: every table has row-level security with restrictive policies; signed-out visitors can read only when an instance is explicitly a public demo; writes go through edge functions that check the caller's role; `tests/security/check-public-access.sh` runs in CI against a fresh install.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, TypeScript, Tailwind CSS, shadcn/ui, TanStack Query |
| Backend | Supabase Edge Functions (Deno, TypeScript) |
| Database | Supabase Postgres |
| AI | Anthropic Claude (Haiku in the demo, Sonnet for production answers), with web search; or your own model through any OpenAI-compatible server |
| Hosting | Vercel (frontend), Supabase (database and functions) |

```
src/                     React app (pages/, components/cia/ for the assistant)
supabase/functions/      one folder per agent and endpoint; _shared/ for skills and helpers
supabase/migrations/     the schema, one dated migration per change (each with a rollback)
tests/                   CIA harness and eval, onboarding golden cases, security check
docs/                    architecture, agents, deployment, run-it-yourself
```

---

## How it is tested

- **485 unit tests** (Vitest) across the skills, the policy, the CIA's helpers and the app, plus a Deno type check of every edge function.
- **CIA eval**, weekly and on every change to it:
  - **Facts, free:** for each of 66 questions, the assistant returns the facts and lists it would answer from, without calling the model, and each fact the question needs is checked against the database. Totals, rankings and lists are computed in code, so this is where an error would start.
  - **Live answers:** 15 of those questions (a different 15 each week) answered live and checked against the database.
  - **Follow-ups:** the follow-up questions the assistant suggests are asked too, checked against the data where they ask for a figure, and always for being answerable.
- **CIA harness**: 9 questions every pull request and every deploy must pass against the live assistant.
- **Demo stories**: the agents run on the 40 fictional customers in a throwaway install, and each customer must show exactly the events and proposal its story expects.
- **Page check**: every page of a pull request's build is opened and fails on errors, `undefined`, `NaN` or raw codes.
- **Onboarding golden cases**: 14 applications with known outcomes.
- **Fresh install**: CI builds the whole stack from scratch in Docker and checks that a signed-out visitor can read nothing.
- Every merge to `main` deploys automatically (functions, migrations after a dry run, frontend) and checks the live app afterwards.

---

## Built with Claude Code

Most of this code was written with [Claude Code](https://claude.com/claude-code), and Claude powers the assistant in the app. [CLAUDE.md](CLAUDE.md) holds the engineering rules learned along the way, for example: never let a language model add up numbers across records.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, how to add an agent and the pull-request checklist.

## License

MIT: use it, fork it, build on it.

## About

I have spent the last two decades in trade and receivables finance. I'm a non-technical person exploring what tools can be built for trade credit.

I'm not looking to build a SaaS product, more a framework for what an internal tool could look like.

I believe agents will run a big part of companies' finance and operations. This is a way to explore what that could look like: the advantages and the challenges of building internal tools with AI.

This project has been built mainly using Claude Code.

For other projects: [larsewallin.com](https://larsewallin.com)

Let's connect on [LinkedIn](https://www.linkedin.com/in/larsewallin/).
