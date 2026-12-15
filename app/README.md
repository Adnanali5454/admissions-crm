# Admissions CRM: application guide

The engineering guide to the app. The project overview, quick start and feature tour are in the [top-level README](../README.md).

**Provider-agnostic by design.** Node 20 + Postgres 15, `output: 'standalone'`, one
Dockerfile. It runs on a VM, on Docker, on a Mac, or on any managed Node
host. No platform-specific primitives anywhere.

## Run it

```bash
cp .env.example .env
docker compose up -d db          # or point DATABASE_URL at any Postgres
npm install
npm run db:push                  # apply the schema
npm run db:seed                  # starter organization, pipeline and configuration
npm run dev                      # http://localhost:3000
```

`npm run build` runs a `postbuild` step that copies `public/` and `.next/static` next
to the standalone server, so `npm start` serves a fully styled app. Skipping that copy
is the classic standalone mistake: every route still returns 200 and every page renders
without CSS.

Whole stack in containers:

```bash
docker compose up --build
```

## What exists today

| Area | State |
|---|---|
| Schema — 42 tables, 79 indexes, 86 FKs | **Done, applied to Postgres 16** |
| Condition engine (shared by filters, rules, automation, reports) | **Done, 36 unit tests + 9 SQL/memory agreement tests** |
| Seed with a complete starter configuration | **Done** |
| Auth — sessions, roles, permissions, server-side data scope | **Done** |
| Leads list — search, sort, pagination | **Done** |
| **Advanced filter builder** | **Done.** Any field in the catalogue, every operator valid for its kind, AND within a group and OR across groups. Reference fields offer the real option list. The filter lives in the URL, so it can be shared and refreshed |
| **Saved views** | **Done.** Personal by default; sharing one org-wide needs `report.manage`. Stored as a condition set, not a rendered query, so the same definition can drive an automation. Create, update, delete, audited |
| **Lead field editing from the record** | **Done.** Contact details and every custom field group, with one-time-edit and validation enforced server side |
| **CSV export** | **Done.** Seven entities, each scoped and audited with its row count; the leads export carries the active filter or a ticked selection |
| Lead detail — 11 tabs, 8 write actions, contact-governance banners | **Done** |
| Lead scoring — fit vs decaying engagement, frozen in terminal stages | **Done** |
| Contact governance — daily/weekly caps, quiet hours, recorded overrides | **Done** |
| Automation engine — 16 action types, first-match routing, run history | **Done** |
| Background worker — job queue, follow-up and SLA sweeps, nightly decay | **Done** |
| CRM screens — all 14 modules of a full admissions CRM, incl. reports, comms, payments, calendar, coupons, bulk actions, audit | **Done** |
| Admin screens — a complete admin portal: the 14 CRM settings, the 7 Student Portal screens, the 5 Communications screens, the 3 Forms screens and data migration | **Done** |
| **Report definitions** | **Done.** A report stores the question somebody asked and a *structured definition* — never generated SQL. The query compiles on every run, so renaming a field updates every report at once instead of silently breaking one. Measures, dimensions, date buckets, filters in the same condition language the leads list uses, drill-down declared per column, per-user and per-role sharing, and a draft state. A report cannot be published until somebody has run it and confirmed the plain-English readback matches the intent; changing the definition clears that and sends it back to draft |
| **Applications and the student portal** | **Done.** Application forms built from the one field registry (no second registry to drift), a configurable application number allocated in the same statement that reads it, fees that vary by the applicant's own answers, an admissions cycle per course that actually closes the form, and the scoped audited re-open — unlock named fields for a named cohort, notify them through the governed messaging path, and keep the record of who did it. The portal itself is passwordless: a hashed, single-use, attempt-limited code to the address already on the record |
| **Telephony and IVR** | **Done.** Six providers, a DID registry that says how many days since each number was last confirmed, agent mapping, and one inbound webhook that turns six payload shapes into one decision. A call to a number we do not know is recorded as unattributed with the reason, never dropped. Retries are recognised rather than duplicated, and a number can be set to record calls without creating leads |
| **CRM data migration** | **Done.** A real RFC 4180 reader (the old splitter shifted every column after the first quoted comma), column mapping with saved presets, dry run by default and commit as the opt-in, dedupe on phone/email/both with skip, fill-blanks or re-enquiry, duplicates *inside* the file caught by line number, a downloadable error file that is re-uploadable CSV, and an undo that removes what the run created and keeps what anybody has since worked |
| **Landing pages** | **Done.** Blocks rather than raw HTML, so a marketer editing a page cannot break it in ways nobody can review and nothing pasted from elsewhere runs on our origin. Built-in and tenant templates, custom domains with ownership verification, published-but-edited-since as a visible state, per-page view and lead counts, and a dependency-free QR encoder — verified by decoding its own output with a real scanner |
| **Communications setup** | **Done.** India's DLT registry as a first-class concept (an unregistered sender ID or template is rejected by the operator, silently), the Meta approval lifecycle with a real sync against the Graph API and the rejection reason kept verbatim, archive rather than delete, send volume per template, and system-event bindings with built-in fallbacks so the product always has something to send |
| **Bulk operations with full rollback** | **Done.** Eighteen bulk actions: assignment and transfer, the three messaging channels, lead / offer-letter / payment download, upload and bulk field update, stage change, re-churn, push-to-integration, Meta CAPI, Meta / Google / Snapchat retargeting, and AI agent calls. Each run re-checks the selection against the caller's data scope, records the prior values in the same path that performs the change, and reports per-lead refusals rather than forcing them. A field update above 500 leads asks once before it proceeds; the old product had no threshold and no undo for any of the eighteen |
| **Discounting, with a redemption audit** | **Done.** Coupons and scholarships share one fee-adjustment model — percentages first against the original, fixed amounts against the remainder, nothing below zero — and every application and removal is recorded with the lead, the counsellor, the payment and the amount. Codes leak; without that ledger a staff-only code circulating publicly is indistinguishable from a popular campaign |
| **Printable documents** | **Done.** Offer letters, receipts and ID cards, merged through the same engine as messages, sanitised before they reach a browser, and issued as one file with a page break per lead. A copy of what was rendered is kept, so editing a template next term cannot change what a student was sent last term |
| **Variables and secrets** | **Done.** `{{vars.KEY}}` in any template or automation step. A variable is stored in the clear; a secret is encrypted with the same key that protects integration credentials, never returned to a screen, and stamped with the last time anything read it — a value nobody can tell is still in use never gets rotated |
| **Field grouping** | **Done.** The sections of the lead edit page: create, rename, reorder and collapse by default, with an explicit sort order swapped inside a transaction. The old product stored the sequence as array position, so two administrators reordering at once overwrote each other |
| Pipeline editing — stages, sub-stages, SLAs, gates, transition blacklist | **Done** |
| Field registry editing — add, relabel, resurface, retire | **Done** |
| Role matrix editing — grant, scope per permission, create roles | **Done** |
| Roster — invite, change role, set the reporting line | **Done** |
| Query handling — answer, close, reopen, assign | **Done** |
| Raw-lead triage — promote into the pipeline, discard with a reason | **Done** |
| Offline payments — record, mark paid | **Done** |
| Automation operation — enable, disable, reprioritise | **Done** |
| Templates — edit, approve, retire | **Done** |
| Attribution vocabulary — add and retire channels, sources, mediums | **Done** |
| **Public forms and landing pages** | **Done.** A form is a selection from the field registry — never a second definition of the same fields — published at `/f/<slug>` as a brand-styled page a stranger can open with no session. Attribution is bound to the form, not supplied by the page. Spam is caught by a honeypot, a signed render timestamp and a per-address ceiling, with no CAPTCHA asked of a real person. A returning enquirer becomes a re-enquiry, not a duplicate. Every submission is recorded, including the refusals |
| **Form builder** | **Done.** Pick fields, mark which are required, order them, bind the attribution, choose where submissions land, write the copy, and copy the embed snippet. A form that collects no phone and no email is refused at build time; a form with submissions on record cannot be deleted, only closed |
| **Messaging end to end** | **Done.** One outbound path for WhatsApp, SMS and email: merge, contact governance, timeline entry, job queue — in that order, for a counsellor's send, a bulk run, a reply and an automation alike. Compose panel and quick actions on the lead record; the preview is the same merge the send uses |
| **Template merge** | **Done.** `{{variables}}` resolve from an explicit value, a declared field key, a built-in lead attribute or a custom field; a variable nothing can fill is reported and the send is refused rather than delivered with braces in it |
| **Bulk messaging** | **Done.** A template to a ticked selection, merged and governed per lead, skips counted, recorded as not reversible |
| **Dunning ladder** | **Done.** Four rungs — courtesy, overdue, in writing, final notice — escalating in tone and channel. One rung per sweep, never repeated, held rather than burned when governance refuses, and off the ladder the moment a fee settles |
| REST: `POST /api/leads`, `GET /api/conditions` | **Done** |
| **Integrations — configured in the admin panel** | **Done.** WhatsApp (Meta), SMTP email, SMS (MSG91/DLT), telephony (Exotel, MCube), AI voice agent, payments (Razorpay, Stripe), Meta CAPI and Custom Audiences, Google Ads, Snapchat Ads, S3-compatible storage, inbound webhook. Credentials are encrypted at rest, tested on save, and read by the worker at send time — no redeploy to change a key |
| **Automation authoring** | **Done.** Build a rule from the screen: trigger and its narrowing, conditions through the same builder the leads list uses, and an ordered list of steps rendered from one action catalogue the engine and the validator both read. A step naming something this organization does not have is refused at save rather than skipped at run time |
| **Dry run** | **Done.** Run a rule against a named lead with every side effect replaced by a recorder. It reports which conditions matched and what each step would have done, changes nothing — and does not even advance the round-robin cursor, because that would change who the next real lead goes to |

57 routes build. **1,119 checks across sixteen suites.**
See `TESTING.md` for what is actually proven.

## The interface

Dark by default, with a designed light theme one click away in the topbar. Neither is an
inversion of the other: on a dark canvas elevation is a hairline of light along a panel's
top edge, and on a light one it is a shadow; semantic colours are lifted on black and
darkened on white. The choice is stored per person in `localStorage` and applied by a
four-line script before the first paint, so nobody ever sees a flash of the wrong theme —
and no route is forced dynamic to answer a question about colour.

Dense by default. Small type, tight rows, and tabular figures everywhere so a column of
numbers stays a column. Someone working a queue gets roughly forty leads on screen rather
than twelve.

**⌘K** opens a command palette over every screen the signed-in person may open, the
handful of actions they repeat, and live lead search through the same scoped endpoint the
list uses. The command list is built from the same permission set that filters the
sidebar, so it can never offer a screen that would bounce them.

Nothing here uses a component library, a CSS framework, or a charting library. The whole
interface is one stylesheet of tokens and about twenty components, and every chart —
the intake area chart, the sparklines on the dashboard tiles, the funnel meters — is SVG
drawn from those same tokens, so it follows the theme instead of carrying its own palette.

Three client components exist in the entire product: the filter builder, the command
palette and the theme toggle. Everything else, including the calendar grid, the two-pane
inbox and every form, is server-rendered. State that matters lives in the URL, which is
why a particular week, a filtered list or an open conversation can be refreshed,
bookmarked and sent to a colleague.

## Money: fees, coupons and scholarships

One fee schedule per course, broken into components — application fee, registration, course
fee, installments — rather than five screens that disagree. A **coupon** and a **scholarship**
are the same object, an amount off a fee; they differ only in how they are granted, by a code
the student quotes or by a decision somebody made, which is why they share one form.

Applying one enforces every rule the adjustment carries, in `src/lib/fees/adjustments.ts`
and not in the screen: validity window, which courses it covers, total and per-lead usage
counted from the payments that actually carry it, stackability in both directions, and
whether it needs approval. A refusal names the rule that refused, because "cannot apply" is
not an answer to give someone holding a printed coupon.

The arithmetic is fixed and tested: percentages apply first against the original amount,
then fixed amounts against the remainder, a cap limits what any percentage may take, and
nothing takes a fee below zero. The order is fixed precisely so the same two coupons cannot
produce two different totals depending on which was clicked first.

## Documents

Files live in any S3-compatible bucket — AWS, R2, Wasabi, Backblaze, MinIO — signed by hand
in `src/lib/storage/s3.ts` rather than through a platform SDK, because the deployment
contract is Node, Postgres and somewhere to put files.

Nothing is ever public. Every read goes through `/api/attachments/:id`, which checks the
caller's permission and record scope, writes the access to `attachment_access_log`, and only
then issues a link that expires in five minutes. That log is on the lead's Attachments tab,
so the claim the screen makes is one the screen can also show you.

Object keys are built from ids the server already trusts plus a fresh UUID — never from the
submitted filename, which is a place to hide a path traversal or somebody else's lead id.
The original name is kept in the database for display and for the download header.

## Multi-tenancy and scope

Two boundaries are enforced on every read and every write, and both are tested as
attacks rather than as features (`npm run test:security`):

- **Organization.** Every query filters `organization_id`. Ids arriving from a form or
  a URL are never trusted: `requireLeadAccess` and `requireChildAccess` re-fetch the
  target under the caller's own organization before anything is written.
- **Record scope.** A role's `lead.view` scope — own, team or org — restricts which
  records a user reaches, on detail pages as well as lists. A pasted URL does not walk
  past it.

## The one design decision that matters

`src/lib/conditions/` is the whole point.

In many admissions CRMs, the Advanced Filters drawer supported ten operators and
the Rules engine supported exactly one — `Equal To`. Same data, same product, two
condition builders, only one finished. The result was that a counsellor could *find*
"more than three follow-ups completed and the next one overdue" in a filter, but
nothing in the business could *automate* against it.

Here there is one engine. `compileToSql` serves list queries; `evaluateConditionSet`
serves the automation engine, which must decide in memory the instant an event fires.
`src/db/integration.test.ts` asserts the two return identical result sets — because if
they ever diverge, an automation fires on a lead the equivalent filter would not show.

## Tests

```bash
npm test               # condition engine, scoring, governance, automation — no database
npm run test:domain    # gates, suppression, counter rebuild — needs DATABASE_URL
npm run test:engine    # SQL and in-memory agreement
npm run test:html      # valid markup on every page state — app running
npm run test:smoke     # every route, API, asset, permission and enum — app running
npm run test:security  # tenancy, scope, permission gates, hostile input — app running
npm run test:api       # the three HTTP endpoints: auth, input, isolation, CSV safety
npm run test:parity    # every configured capability is on a screen, not just in a table
npm run test:applications  # applying as a stranger, and the passwordless portal
npm run test:telephony     # the inbound call webhook: auth, idempotency, attribution
npm run test:migration     # dry run, commit, the error file, and the undo
npm run test:roles     # every route opened as every one of the eight roles
npm run test:controls  # no dead link, no form without an action, no field without a name
npm run test:phone     # every screen at 390px: no sideways scroll, thumb-sized targets
npm run test:e2e       # working a lead in a real browser — app running
npm run test:features  # every configuration and workflow control — app running
npm run test:all       # all of the above
```

All sixteen suites are repeatable: none deletes or depends on data left by a previous
run. One rule: do not start a build while a browser suite is running — `next build`
replaces the directory the server is serving from, and every failure after that is an
artefact rather than a defect. See `TESTING.md`.

## Running the worker

```bash
npx tsx src/worker/index.ts        # or: node dist/worker.js in a container
```

One process, polling Postgres with `FOR UPDATE SKIP LOCKED`, so it scales by running
more copies. It re-enqueues three sweeps a minute — missed follow-ups, stage-SLA
breaches, engagement decay — and each is idempotent: a lead sitting past its SLA
raises one breach, not one a minute, and re-arms only when it next changes stage.

## Extended modules
Beyond the core CRM: Access & Intake (API keys, intake endpoints, outbound webhooks, time-boxed access, groups),
Privacy & Controls (consent coverage, DND, claims, erasure, export caps, full-export approval, working hours), Duplicates,
Finance Cases, Daily Targets, Operational Reports, Referrals, Reactivation, Notifications, Profile, Ad Spend.
Operations: `scripts/backup.sh`, `scripts/restore-drill.sh`, `scripts/check-secrets.sh`, `/api/health`.
Tests: `npm run test:kb` (104 checks) alongside the existing suites.
