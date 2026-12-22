<p align="center">
  <img src="docs/assets/banner.svg" alt="Admissions CRM" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f59e0b.svg"></a>
  <img alt="Next.js 15" src="https://img.shields.io/badge/Next.js-15-000000?logo=next.js">
  <img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white">
  <img alt="Drizzle" src="https://img.shields.io/badge/schema-Drizzle%20%2B%20SQL-C5F74F">
  <img alt="Unit tests" src="https://img.shields.io/badge/unit%20tests-330%20passing-22c55e">
  <img alt="Suites" src="https://img.shields.io/badge/test%20suites-16-0ea5e9">
  <img alt="Self-hosted" src="https://img.shields.io/badge/deploy-Docker%20%2B%20Caddy-8b5cf6">
</p>

<h3 align="center">The admissions CRM for schools, colleges and course providers: from first enquiry to enrolled student, on your own server.</h3>

<p align="center">
  Leads, pipeline stages with SLAs, lead scoring, routing, a real automation engine, WhatsApp, SMS and email with
  contact governance, telephony, fees with coupons and scholarships, payments, applications and a passwordless student
  portal. One Next.js app, one background worker, one PostgreSQL database.
</p>

---

## See it in action

<p align="center">
  <img src="docs/assets/hero.png" alt="Admissions CRM hero" width="100%">
</p>

### Demo video

<p align="center">
  <a href="docs/assets/demo.mp4"><img src="docs/assets/demo.gif" alt="Admissions CRM demo: sign in, dashboard, leads, lead detail, applications, payments, calendar, stages, automations" width="88%"></a>
  <br><sub>Screen recording (53 s). Click for the full-quality MP4. Shows sign-in, the dashboard, the leads list, a lead record, applications, payments, the calendar, pipeline stages and the automation builder.</sub>
</p>

### Animated walkthrough

<p align="center">
  <a href="docs/assets/walkthrough.mp4"><img src="docs/assets/walkthrough.gif" alt="Admissions CRM animated walkthrough" width="88%"></a>
  <br><sub>Feature walkthrough. Click for the MP4.</sub>
</p>

### Screenshots

<table>
<tr><td width="50%"><a href="docs/assets/01-dashboard.png"><img src="docs/assets/01-dashboard.png" alt="Dashboard"></a><br><b>Dashboard</b><br><sub>Outcome-first overview: intake, needs-attention queue and response times.</sub></td><td width="50%"><a href="docs/assets/02-leads.png"><img src="docs/assets/02-leads.png" alt="Leads"></a><br><b>Leads</b><br><sub>Search, saved views and an advanced filter builder that lives in the URL.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/03-lead-detail.png"><img src="docs/assets/03-lead-detail.png" alt="Lead detail"></a><br><b>Lead detail</b><br><sub>Timeline, follow-ups, communications, payments and applications on one record.</sub></td><td width="50%"><a href="docs/assets/04-pipeline-stages.png"><img src="docs/assets/04-pipeline-stages.png" alt="Pipeline stages"></a><br><b>Pipeline stages</b><br><sub>Stages and sub-stages with SLAs, entry gates and transition rules.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/05-automations.png"><img src="docs/assets/05-automations.png" alt="Automation engine"></a><br><b>Automation engine</b><br><sub>Trigger, condition and action, authored on screen with a dry-run mode.</sub></td><td width="50%"><a href="docs/assets/07-payments.png"><img src="docs/assets/07-payments.png" alt="Payments"></a><br><b>Payments</b><br><sub>Fees, installments, coupons and offline payments in one ledger.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/08-applications.png"><img src="docs/assets/08-applications.png" alt="Applications"></a><br><b>Applications</b><br><sub>Applications, offers and acceptance rate at a glance.</sub></td><td width="50%"><a href="docs/assets/09-calendar.png"><img src="docs/assets/09-calendar.png" alt="Calendar"></a><br><b>Calendar</b><br><sub>Follow-ups, tasks and fee due dates on one grid.</sub></td></tr>
</table>

### How it works

Every enquiry follows the same path: it arrives from a channel, is routed to a counsellor, moves through SLA-tracked stages with automations firing along the way, and ends as a paid, enrolled student.

```mermaid
flowchart LR
  A[Enquiry<br/>forms, landing pages, WhatsApp, calls] --> B[Raw lead triage<br/>dedupe + merge]
  B --> C[Routing<br/>round-robin or rules]
  C --> D[Counsellor works the lead<br/>timeline, follow-ups, scoring]
  D --> E{Pipeline stage + SLA}
  E -- breach --> F[Automation<br/>escalate, message, task]
  F --> D
  E --> G[Application + offer]
  G --> H[Fees, coupons, payments]
  H --> I[Enrolled student<br/>portal access]
```

<sub>All media above was captured from a local run against seeded dummy data (fake names, `example.com` addresses). The CRM screens run exactly as shipped; only the data is demo data.</sub>

## Table of contents

- [See it in action](#see-it-in-action)
- [Why this CRM](#why-this-crm)
- [Feature tour](#feature-tour)
- [Architecture](#architecture)
- [Quick start (local)](#quick-start-local)
- [Production deployment](#production-deployment)
- [Configuration](#configuration)
- [Roles and data scope](#roles-and-data-scope)
- [Integrations](#integrations)
- [The design decision that matters](#the-design-decision-that-matters)
- [Security model](#security-model)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License and credit](#license-and-credit)

---

## Why this CRM

Admissions teams live in a CRM all day, and most admissions CRMs are rented, closed and slow to change. This one is
built to be owned:

| | Typical hosted admissions CRM | This project |
|---|---|---|
| Cost | Per counsellor, per month | Free, MIT licensed |
| Filters vs automation | Often two different condition builders, one unfinished | **One** condition engine for lists, rules, reports and automations |
| Configuration | Vendor tickets | Every stage, field, role, template and automation is a settings screen |
| Data | Vendor cloud | Your PostgreSQL; CSV export of seven entities, audited |
| Change history | Opaque | Audit log, bulk actions with full rollback, dry-run for automations |
| Hosting | Their region | Docker Compose with automatic HTTPS on any VM |

## Feature tour

**Lead management**
- Leads list with search, sort, pagination and an **advanced filter builder** (any field, every valid operator, AND
  within a group and OR across groups) that lives in the URL, so a filtered view can be shared or bookmarked.
- Saved views (personal or org-wide), raw-lead triage, duplicate detection and merge, reactivation and referrals.
- Lead detail with 11 tabs and 8 write actions: timeline, follow-ups, communications, payments, documents, applications.
- **Lead scoring** that separates *fit* from decaying *engagement*, frozen once a lead reaches a terminal stage.

**Pipeline**
- Stages and sub-stages with SLAs, entry gates and a transition blacklist; SLA breaches raised once, not every minute.
- Round-robin and rule-based routing, daily targets, team scopes and reporting lines.

**Automation**
- 16 action types, first-match routing, run history and a **dry run** that executes a rule against a named lead with every
  side effect replaced by a recorder (it does not even advance the round-robin cursor).
- Rules are authored on screen with the same condition builder as the leads list.

**Communication**
- One outbound path for WhatsApp, SMS and email: merge, governance, timeline entry, job queue, in that order, for every
  send (counsellor, bulk, reply or automation).
- **Contact governance**: daily and weekly caps, quiet hours, DND and recorded overrides.
- India's DLT registry for SMS sender IDs and templates, and the Meta template approval lifecycle synced from the Graph API.
- Template merge refuses to send when a variable cannot be filled, instead of delivering `{{braces}}`.
- A four-rung **dunning ladder** for overdue fees that stops the moment a fee settles.

**Money**
- Fee schedules per course broken into components (application, registration, course fee, installments).
- Coupons and scholarships share one adjustment model with a fixed, tested order of operations and a redemption audit.
- Offline and online payments, finance cases, revenue and ad-spend reporting.

**Applications and the student portal**
- Application forms built from the single field registry, configurable application numbers, fees that vary by answers.
- A passwordless portal for applicants and students.

**Forms, landing pages and documents**
- Public forms at `/f/<slug>` with attribution and an embed snippet; block-based landing pages with custom domains and
  ownership verification.
- Printable offer letters, receipts and ID cards rendered through the same merge engine, issued as one file per batch.
- Documents in any S3-compatible bucket; every download is permission-checked, logged and served by a 5-minute link.

**Telephony**
- Six providers behind one inbound webhook, a DID registry, agent mapping and call attribution.

**Reports and admin**
- Reports stored as structured definitions, never generated SQL, so renaming a field updates every report.
- Admin screens for organization, taxonomy, stages, channels, fields and grouping, rules, scoring, automation,
  variables and secrets, scholarships, coupons, users and roles, forms, student portal, integrations, communications,
  audit logs, data import (dry run first, with undo), privacy controls and API keys.
- A ⌘K command palette, a designed dark and light theme, and a dense layout built for people working a queue.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>counsellors, managers, admins] --> W
  ST[Students and applicants<br/>portal, forms, landing pages] --> W
  P[Providers<br/>WhatsApp, SMS, telephony, payments] -- webhooks --> W
  subgraph Server["Docker Compose"]
    C[Caddy<br/>automatic HTTPS] --> W[web<br/>Next.js 15 standalone]
    WK[worker<br/>job queue + sweeps]
    DB[(PostgreSQL 16)]
  end
  W --> DB
  WK --> DB
  WK -- sends --> P
  W --> S3[(S3-compatible storage)]
```

- **One process for the web, one for work.** The worker polls PostgreSQL with `FOR UPDATE SKIP LOCKED`, so it scales by
  running more copies. Sweeps (missed follow-ups, SLA breaches, engagement decay) are idempotent.
- **Plain SQL migrations** in `app/drizzle/`, applied automatically when the web container starts.
- **No component library, no CSS framework, no chart library.** One stylesheet of tokens, about twenty components, SVG
  charts, and only three client components in the whole product.

The engineering guide, with every design decision, is in [app/README.md](app/README.md).

## Quick start (local)

New to this? Follow the [step-by-step guide](docs/STEP_BY_STEP.md). It starts from an empty computer.

Needs Node 22 and PostgreSQL 16.

```bash
git clone https://github.com/Adnanali5454/admissions-crm.git
cd admissions-crm/app
cp .env.example .env              # local defaults work
npm ci --include=dev
export DATABASE_URL=postgres://crm:crm@localhost:5432/crm   # same value as in .env, used by psql below
npm run db:push                   # baseline schema
for f in drizzle/00[0-9][0-9]_*.sql; do psql "$DATABASE_URL" -q -f "$f"; done   # migrations (idempotent)
npm run db:seed                   # starter organization and configuration
npm run db:seed:demo              # optional: demo users and leads (admin@demo.crm and friends)
npm run dev                       # http://localhost:3000
npm run worker                    # second terminal
```

Sign-in is by a one-time code sent by email; there are no passwords. Locally, set `OTP_DEV_ECHO=true` to print codes to
the server log (ignored on any `https://` deployment). On macOS, `./run-local.sh` does all of the above in one step and
`./verify-local.sh` checks it. It creates random local secrets once, in `.local-secrets`
(git-ignored). The app refuses to start a session without `SESSION_SECRET`, so set one everywhere else.

## Production deployment

```bash
cp .env.example .env          # set DOMAIN, APP_URL, SESSION_SECRET, CREDENTIALS_KEY, SMTP_*
docker compose up -d --build  # db, app, worker, caddy
./scripts/health.sh https://crm.example.com
```

- Point your domain's DNS at the server first so Caddy can obtain the certificate.
- Back up with `scripts/backup.sh`, restore with `scripts/restore.sh`.
- Migrations run on container start and are written to be applied repeatedly.
- [app/DEPLOY.md](app/DEPLOY.md) covers running the pieces by hand on a VM, any container host or a Mac.

## Configuration

Settings the server needs at boot are in [`.env.example`](.env.example). Everything a person may need to change later
(integration keys, templates, stages, roles, automations, variables) is a **settings screen**, not an environment variable.
Integration credentials and secrets are encrypted at rest with `CREDENTIALS_KEY` and never returned to a screen.

## Roles and data scope

Eleven roles ship by default, each with a data scope that limits which leads it can reach (own, team or org):

| Role | Type | Default scope |
|---|---|---|
| Admin, Manager, Floor Controller, Marketing | Internal | Organization |
| Team Leader, Loan Team, Post Sales Team, Finance | Internal | Team |
| Counsellor | Internal | Own leads |
| Publisher, Interviewer | External | Own records |

Roles and permissions are editable in **Admin > Permissions**, including scope per permission. The scope applies to
detail pages as well as lists, so a pasted URL cannot walk past it.

## Integrations

Configured in the admin panel, encrypted at rest:

| Area | Providers |
|---|---|
| Messaging | WhatsApp (Meta Cloud API), SMTP email, SMS (MSG91 with DLT) |
| Telephony | Exotel, Knowlarity, MCube, MyOperator, Tata Tele, plus a generic IVR, through one inbound webhook; an AI voice agent hook |
| Payments | Razorpay, Stripe, Cashfree, Easebuzz |
| Advertising | Meta Lead Ads, Conversions API and Custom Audiences, Google Ads, Snapchat Ads |
| Meetings | Google Meet |
| Storage | Any S3-compatible bucket (AWS, R2, Wasabi, Backblaze, MinIO) |
| Your systems | API keys, intake endpoints, outbound webhooks, `POST /api/leads` |
| Migration | CSV import with column mapping, saved presets, dedupe, dry run and undo (including exports from common admissions CRMs) |

## The design decision that matters

`app/src/lib/conditions/` is one condition engine with two back ends: `compileToSql` for lists and reports, and
`evaluateConditionSet` for automations that must decide in memory the instant an event fires. An integration test
asserts both return identical results, because if they ever diverged an automation would fire on a lead the equivalent
filter would not show. Anything a counsellor can *find*, the business can *automate*.

## Security model

- **Two boundaries on every read and write**: organization and record scope. Ids from forms or URLs are re-fetched under
  the caller's own organization before anything is written. Both are tested as attacks (`npm run test:security`).
- Passwordless sign-in with short-lived, HMAC-hashed one-time codes.
- Secrets and integration credentials encrypted with a server key; never sent to the browser.
- Uploaded files are never public; object keys are built from trusted ids, not filenames.
- CI runs a secret scan (`app/scripts/check-secrets.sh`), the type check, the unit tests, a full build, a dependency
  audit and a production image build. Report vulnerabilities privately per [SECURITY.md](SECURITY.md).

## Testing

```bash
cd app
npm run typecheck && npm test          # 330 unit tests, no database needed
npm run test:domain && npm run test:engine          # need DATABASE_URL
BASE=http://127.0.0.1:3000 npm run test:smoke       # against a running app: also security, roles, api, e2e, phone, ...
npm run test:all                                     # all sixteen suites
```

Run the browser and API suites against a **copy** of the data: they create and delete test rows.
[app/TESTING.md](app/TESTING.md) describes what each suite proves.

## Project layout

```
admissions-crm/
├── app/
│   ├── src/app/        61 pages and the API routes (Next.js App Router)
│   ├── src/lib/        conditions, scoring, automation, messaging, fees, payments, telephony, import, storage, ...
│   ├── src/worker/     background worker
│   ├── src/db/         schema (65 tables), seed and demo seed
│   ├── drizzle/        SQL migrations
│   └── *.ts            browser and API test suites
├── scripts/            backup, restore, health
├── Dockerfile, docker-compose.yml, Caddyfile
└── .env.example
```

## Known limits

Being upfront saves you time:

- **Passwordless sign-in needs email.** Login uses one-time codes, so production needs working SMTP. Locally, set `OTP_DEV_ECHO=true` to print codes to the log.
- **Messaging providers are yours to set up.** WhatsApp (Meta), SMS (including India's DLT registration) and telephony need your own provider accounts and approvals.
- **Built with Indian admissions teams in mind.** DLT sender IDs and Meta template approval are included; other regions may need extra provider work.
- **Respect contact rules.** Contact governance (caps, quiet hours, DND) helps, but you remain responsible for consent and local messaging law.
- **Back up before upgrading.** Use `scripts/backup.sh` first.

Found a gap? [Open an issue](https://github.com/Adnanali5454/admissions-crm/issues).

## Roadmap

- Multi-organization admin for agencies running several institutions.
- Built-in calendar sync (Google, Microsoft) for counsellor availability.
- More payment and messaging providers behind the existing catalogue.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Fixtures must use invented people and
`example.com` addresses, and every change keeps `npm run typecheck` and `npm test` green.

## License and credit

Released under the [MIT License](LICENSE).

**Copyright © 2026 Syed Ali Adnan.** You are free to use, modify and distribute this project, including commercially. The MIT
License requires that the copyright notice and license text stay with every copy or substantial portion. If you build on
this CRM, please credit **Syed Ali Adnan** with a link to [github.com/Adnanali5454](https://github.com/Adnanali5454) in your README or about page.
