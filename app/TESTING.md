# Testing

Sixteen suites, 1,119 checks. All of them are repeatable: none deletes data it did not
create, and none depends on state left by a previous run. `npm run test:all` runs the
lot against a running instance.

One ordering rule, learned the hard way: **never start a build while a browser suite is
running.** `next build` replaces `.next/standalone` underneath the server that is
serving from it, every static asset starts answering 400, and the failures that follow
look like product defects rather than what they are.

| Suite | Command | Checks | What it proves |
|---|---|---|---|
| Condition engine | `npm test` | 44 | every operator, DNF structure, validation, SQL compilation |
| Scoring & automation | `npm test` | 38 | decay, freezing, bounds, trigger selection, action execution |
| Field validation | `npm test` | 13 | one set of rules for what a field accepts, shared by the record, the public form and the importer |
| Template merge | `npm test` | 14 | every resolution path, and that an unfillable variable is reported rather than blanked |
| Dunning ladder | `npm test` | 11 | one rung at a time, in order, stopping when a fee settles |
| Fee adjustments | `npm test` | 13 | discount arithmetic and every rule that can refuse one |
| Object storage | `npm test` | 8 | request signing, expiry clamping, and keys that carry nothing the uploader chose |
| Domain integration | `npm run test:domain` | 15 | gates, suppression, counter rebuild, against a real database |
| SQL vs in-memory | `npm run test:engine` | 9 | the two condition paths return identical result sets |
| HTML structure | `npm run test:html` | 71 | every rendered page state is valid markup |
| Route smoke | `npm run test:smoke` | 76 | every page and API renders for a real session |
| Authorization | `npm run test:security` | 32 | tenancy, record scope, permission gates, hostile input |
| HTTP API | `npm run test:api` | 44 | authentication, authorisation, malformed input, tenant isolation, CSV safety |
| Capture parity | `npm run test:parity` | 32 | every catalogued capability is on a screen, not just in a table |
| Role matrix | `npm run test:roles` | 24 | every route opened as every role, and no control offered to someone who cannot use it |
| Dead controls | `npm run test:controls` | 72 | every link resolves, every form posts somewhere, every field has a name |
| Phone width | `npm run test:phone` | 71 | no sideways scroll, navigation reachable, thumb-sized targets, no iOS zoom |
| Browser end-to-end | `npm run test:e2e` | 56 | working a lead, from sign-in to sign-out |
| Configuration | `npm run test:features` | 249 | every admin and workflow control actually writes, including integration credentials |

## Unit — condition engine (no database)

```bash
npm install
npm test
```

Covers every operator, DNF structure, validation and SQL compilation — including that
values are always bound, unknown keys are dropped rather than interpolated, LIKE
wildcards are escaped, and a field id that is not a uuid is refused rather than spliced
into a jsonb path.

The multi-select containment operators (`has_any` / `has_all` / `has_none`) are covered
here because they were not, and that is how `compileToSql` came to emit a jsonb operator
(`?|`) against a text extraction (`->>`). `text ?| text[]` is not a defined operator, so
every containment condition on a custom field raised a database error at query time,
invisibly, for as long as nothing tested it.

## Integration — SQL and in-memory agreement (requires Postgres)

```bash
docker compose up -d db
export DATABASE_URL=postgres://crm:crm@localhost:5432/crm
npm run db:push && npm run db:seed && npm run db:seed:demo
npm run test:engine
```

This one matters more than it looks. The condition engine has two execution paths:
`compileToSql` for list queries and `evaluateConditionSet` for automation, which decides
in memory the moment an event fires. **If those two ever disagree, an automation fires on
a lead that the equivalent filter would not show** — precisely the inconsistency that
made the previous product's two separate condition builders untrustworthy.

It runs inside a single transaction that is rolled back, and its fixtures carry a random
reference prefix, so it can be run repeatedly against populated data without touching a
row.

## Structure — valid HTML on every page state

```bash
npm run test:html
```

React hydrates against the DOM the browser built from our markup. Invalid nesting — a
`<form>` inside a `<span>`, say — makes the parser silently rearrange the tree, the
client tree stops matching, and hydration fails. That surfaces as an intermittent
minified React error that names nothing, so the markup is checked directly instead.
Two real cases were found this way, on the attribution and integrations screens.

Only structural rules are enabled. Repeated control names are deliberate here — that is
how a checkbox group reaches `formData.getAll()`.

One exception is carved out, and only one. The public form pages at `/f/…` generate
their metadata asynchronously, so Next streams `<title>`, `<meta>` and `<link>` after
the shell has flushed and the served HTML carries them at the end of `<body>`; the
browser's parser and React both hoist them into `<head>`. Which of the three appears,
and which rule it trips, varies run to run with where the stream broke — so the
exception names the cause rather than chasing each symptom. It applies to those three
elements, on those routes, and nothing else.

### The residual hydration error, and why it is not treated as a markup bug

A recoverable React hydration error (`#418`) still appears at a low rate in the browser
suites, and it is worth writing down what is known about it rather than leaving the next
person to re-derive it.

What was found and fixed along the way: two `<select multiple>` controls, two disabled
placeholder `<option>`s, a select whose stored value was absent from its own option
list, and — twice — a standalone build serving no `.next/static`, which makes every
script 400 and leaves React bootstrapping against a tree it cannot rebuild. That last
one is now guarded twice: the `postbuild` step fails if the stylesheet is not in place,
and both browser suites assert that every referenced script, stylesheet and public asset
returns 200.

What remains does not behave like a markup bug. Measured against the production build in
this container: roughly one per hundred page loads, spread evenly across routes rather
than attached to any one of them — 320 plain page loads produced three, on three
different pages, with no server action and no data changing underneath. It does not
reproduce in a development build (224 loads, none), and it does not reproduce when the
same page is loaded repeatedly (200+ loads of a single route, none). When one fires the
live DOM is captured to `/tmp/hydration-*.html` and structurally validated on the spot;
it has always been valid.

It is recoverable by definition — React re-renders that subtree on the client, and every
functional assertion in the same run still passes. So the browser suites judge it two
ways, and the second is the one that actually catches a regression:

- **a ceiling on the rate** — 10% of the document loads that run really made, floor of
  two. Comfortably above the measured background, so it only trips on a collapse. The
  loads are counted from the browser's own document responses, not from the navigations
  the test file happens to write, because every server action that redirects is a page
  load too; a budget that ignored them would tighten silently as the suite grew.
- **a ceiling on the share of a route's own visits** — more than one failure, and more
  than half the times that route was opened. Counting bare failures per route punished
  the busiest page: `/leads` is opened nine or more times in a run, so a background rate
  spread evenly across loads lands there more often than anywhere else, which is
  arithmetic rather than a defect. A real markup fault fails that route on *every* visit
  and clears the share threshold immediately.

Each occurrence is still reported with its route and its captured DOM, and any
non-hydration client error fails on the first.

## The messaging section, and what it is actually asserting

```bash
npm run test:features
```

Messaging is the part of a CRM that reaches a real person, so the checks are about
consequences rather than controls. Each send asserts four separate facts in the
database: that the template merged against this lead, that the contact rules were
applied, that the timeline records it, and that the job reached the queue with a
destination the server resolved rather than one the form supplied.

Three refusals get their own checks, because they are the ones that matter:

- a message with a placeholder nothing can fill is refused, and nothing is queued;
- the daily cap blocks a WhatsApp message exactly as it blocks a call, and the
  override appears only after the cap is hit and lands on the audit trail;
- a suppressed lead cannot be messaged at all, and is not even offered an override.

The dunning ladder is checked for the property that makes it safe rather than for the
messages it sends: it climbs one rung per sweep, it never repeats a rung, a rung
refused by governance is held rather than spent and is offered again once the obstacle
clears, and a fee that settles leaves the ladder immediately. One check exists purely
to catch the naive implementation — a payment ignored for a month must receive the next
message in the sequence, not all four at once because the sweep noticed late.

Two notes on running it. The sweep is global, so every dunning assertion is about one
specific payment rather than about the run's totals; the demo data has overdue fees of
its own. And in production the rungs are days apart, so the hour-long minimum gap
between contacts never binds — in a test they land seconds apart, so the suite clears
that lead's counters between sweeps to stand in for the days that would really have
passed. The gap rule is then proven deliberately in its own check rather than worked
around silently.

## Public forms — the only route a stranger reaches

```bash
npm run test:features    # the behaviour
npm run test:security    # the boundary
```

The public form is checked from a browser context with no cookie at all, because that
is what the person filling it in has. The behavioural checks cover the whole journey:
the page renders without a session, a registry field appears with the registry's own
label, a submission creates an attributed lead, the course they picked lands as a
preference, and the enquiry is on the timeline.

Four refusals matter more than the happy path, and each is asserted twice — that it was
refused, and that the refusal was *recorded*:

- a submission with no phone and no email, because a lead nobody can reply to is not a
  lead — and the typed values are handed back so nobody fills the form in twice;
- a value the CRM itself would reject, proving the shared validator is genuinely shared;
- a filled honeypot, which is answered as though it worked, because a bot told it failed
  simply tries again differently;
- a form submitted faster than a person can read it, caught by a render timestamp signed
  with the session secret so it cannot be back-dated.

A returning enquirer is checked for the thing that goes wrong otherwise: one record, not
two, flagged as a re-enquiry, with the second enquiry recorded as a second attributed
source — and a short re-submission never blanking a field a counsellor filled in on a
long call.

The security suite covers the boundary rather than the behaviour: that the page leaks
nothing about the CRM behind it, that a crafted post naming another organization's id or
attribution cannot forge either, and that the builder is closed both to the public and
to a signed-in user without the configuration permission.

One note on running it. The tests wait for the submission to land before asserting. A
click on a server-action form returns before the round trip completes, and `networkidle`
can resolve before the navigation has even begun — so an assertion made straight
afterwards reads the database one submission behind, which is exactly the false pass
this suite exists to avoid.

## Automation authoring — and the dry run

```bash
npm run test:features
```

The engine could always run these rules; until now they could only be written through
the API. What these checks cover is the gap that closed — that the screen produces
exactly what the engine reads, and refuses what the engine would otherwise fail on
quietly at three in the morning:

- a step missing something it needs is refused *by the server*. The browser blocks an
  empty required field first, so the test strips the attribute and makes the request the
  browser would never send — the client check is the first line, not the only one;
- a step naming a stage, member, field, template or integration this organization does
  not have is refused, rather than skipped at run time in a log nobody reads;
- an SMS template cannot be sent as WhatsApp;
- conditions written here come out in the same shape a saved view stores, because they
  are written by the same builder in the same language;
- and the round trip: a rule authored on the screen fires on a real dispatched event and
  its run is readable back on the rule.

The dry run gets its own set, and they are all about restraint. It reports which
conditions matched and what each step would have done — then five checks assert that it
changed nothing: the lead did not move, was not reassigned, no message was queued,
nothing reached the timeline, and no run was recorded. A sixth covers the subtle one:
a dry run must not advance the round-robin cursor, because that would change who the
next *real* lead is given to. And because contact governance is reported rather than
bypassed, one check confirms a step the caps would block reads as blocked rather than
as working.

## Route smoke — every page renders for a real session

```bash
npm run test:smoke
```

Creates a genuine session, then requests all 36 routes and both API endpoints as that
user. Also asserts three things that no page assertion catches:

- every stylesheet and script the page references is actually served (a standalone build
  with `.next/static` missing returns 200 everywhere and renders unstyled)
- every permission string in the codebase exists in the catalogue — `requirePermission`
  denies an unknown id *silently*, so a typo turns a working feature into a dead one
- every `pgEnum` the app declares matches the labels in the database — a hand-written
  list that drifts reaches Postgres as an invalid cast and surfaces as a 500 on a form
  the user just submitted

## Authorization — the refusals

```bash
npm run test:security
```

Written as attacks rather than features, because that is how the gaps were missed. It
builds a second organization and a deliberately narrow role, then tries to reach past
both: opening another tenant's lead, replaying its jobs, writing notes and reassigning
by posting ids directly, reading its job payloads from the admin screens, and opening an
out-of-scope lead by pasted URL. It also checks that malformed JSON, a non-numeric page,
a bad day count and a malformed uuid are refused with 400 or 404 rather than a 500.

Everything it creates is removed afterwards.

## Browser end-to-end — working a lead

```bash
export CHROMIUM_PATH=/path/to/chromium
npm run test:e2e
```

Drives a real Chromium through the product: signs in, rejects a wrong password, creates
a lead, proves duplicate detection, logs notes and calls, checks the counters and score
move, proves the stage gates refuse a move without a note, and proves the two halves of
contact governance behave differently — **a suppressed lead cannot be called even with
the override ticked, while a daily cap can be overruled and the override is written to
the audit log**. Then follow-ups, tasks, reassignment, admin writes, an import dry run,
a bulk reassign and its rollback, sign-out. It fails the run if any client-side console
error occurred anywhere.

## Configuration — every control writes

```bash
npm run test:features
```

Drives the controls that close the read-only gaps, asserting the database actually
changed each time — a form that submits and reloads looks identical to one that works.
Pipeline (stages, SLAs, gates, blacklist, sub-stages), the field registry, the role
matrix, the roster, queries, raw-lead triage, offline payments, automations, templates,
attribution vocabulary and the inbox reply. It also checks the refusals that keep the
configuration coherent: a stage cannot blacklist itself, a duplicate field key is
rejected with a reason, the last role that can manage roles cannot drop that permission,
a reporting line cannot form a loop, a template body cannot use an undeclared variable,
and a raw lead cannot be discarded without a reason.

It also covers the integration credential store, which is the part most worth proving:
that a secret is encrypted at rest, that it never reaches the browser (only its last
four characters do), that saving with the secret field blank leaves the stored value
alone rather than wiping it, that a provider missing a required field cannot be
switched on, and that disconnecting requires typing the word and really deletes the
secrets.

## Capture parity

```bash
npm run test:parity
```

The CRM ships with a full reference configuration: a realistic admissions pipeline, the fields
an admissions team collects, loss reasons, integration catalogues and the condition keys the
filters expose. All of it lives in reference data and catalogues.

Carrying it into the database is half the job. A stage that exists in a table and appears
on no screen is a stage nobody can edit; a condition key the engine understands but no
builder offers is a filter nobody can write; an integration in a catalogue with no card on
the admin screen is a credential nobody can save. Each is the same defect — captured, then
buried — and it is invisible to every other suite here, because everything still passes
when a feature is merely unreachable.

So this walks the captured inventory and proves each item is in front of somebody:

| Captured | Proven reachable |
|---|---|
| 66 condition keys (44 built in, 22 from the tenant's own fields) | offered by the leads filter builder *and* the automation builder — one language, no dialects |
| 10 triggers, 17 actions | every one selectable in the rule editor, every one carrying a description |
| 12 integration providers | every one has a card, opens, and declares the fields it needs |
| 19 permissions, 8 roles | every permission grantable with a per-record scope; every role listed |
| 14 stages, 34 sub-stages | every one editable on screen |
| 19 loss reasons | every one classified, and the report groups by that classification |
| 22 fields | on the registry, on the lead record, and offerable on a public form by context |
| 18 scoring rules | every one tunable, both dimensions represented |
| 25 sources, 12 mediums, 7 channels | every one editable |
| 10 templates, 3 fee components | every one editable |

It found the shape of the problem rather than an instance of it: everything captured was
surfaced. What it could not see is the category below — things captured into the *schema*
and never given a catalogue at all.

## The four audits

These were added last, after the features were finished, because they ask a different
question from the rest of the battery. Everywhere else the question is "does this work";
here it is "can a person actually use it, whoever they are and whatever they are holding".

All four read the same route list — `src/lib/testing/routes.ts`, about seventy page
states. One list, so a screen added for one audit is audited by all of them rather than
being covered by one and quietly skipped by the others.

### The HTTP API

```bash
npm run test:api
```

Three endpoints are reachable without a screen, which makes them the ones most likely to
be handed to an integration and the ones where a missing check leaks data rather than
breaking a page. Each is asked the same four questions: does an anonymous caller get
nothing; does a signed-in caller without the permission get nothing; is malformed,
hostile and out-of-range input refused with a 4xx that says why; and does everything that
comes back belong to the caller's organisation and scope.

Every role the product ships with can view leads, so the 403 branch had nothing to
exercise it. The suite creates a role holding no permissions at all for the length of the
run — it is the only way to prove that *signed in* and *allowed* are separate questions,
which is exactly the distinction an API gets wrong.

The CSV checks read the response bytes rather than the decoded text, because
`Response.text()` strips the byte-order mark that is the thing being checked for, and
because a cell beginning `=` is a formula waiting to run on someone else's machine.

### Dead controls

```bash
npm run test:controls
```

A page that renders is not a page that works. This opens every page state in a real
browser and interrogates the live DOM — not the HTML, because the filter builder
assembles part of its markup on the client — for the four ways a control can exist and do
nothing: a link pointing at a route that does not answer, a form with nowhere to post, a
submit button with no form to submit, and a field or icon button with no accessible name.

Every internal destination is collected across all pages, deduplicated, and fetched once:
390 of them. A redirect counts as working; a 404 or a 500 does not.

It found a 500. `?edit=g:<group>` on a lead record — the link that opens the editor for a
group of custom fields — rendered an option object as a React child and took the whole
page down. Options are stored as `{value, label}` everywhere else in the product; the
record alone treated them as plain strings, so **every select-type custom field was
uneditable**, and the read-only view had been showing the stored token
(`working_professional`) rather than the label anyone had chosen. It also found forty
controls with no accessible name, nearly all of them inline controls in table rows where
a visible label would be noise and an `aria-label` is the right answer.

### The role matrix

```bash
npm run test:roles
```

Every other suite signs in as an Admin, who can see everything, so the failures that
matter here are the ones an Admin never sees. This signs in as each of the eight roles in
turn and walks every route, asserting three things: the route answers correctly for that
role — 200 if permitted, a redirect if not, never a 500 and never a 200 carrying an error
shell; every link the sidebar offers that role leads somewhere they can open; and no
screen offers a control they are not permitted to use.

### Phone width

```bash
npm run test:phone
```

The product is used standing at a front desk as often as sitting at one, so every screen
is measured at 390 × 844 with touch on. Four things break first and all four are
measurable rather than matters of taste: the page scrolls sideways, which is the worst of
them because the reader loses a column and often never learns it was there; a wide block
overflows without its own scroll container, which is what causes the first; controls too
small to hit with a thumb; and a field under 16px, which makes iOS Safari zoom the whole
page on focus and never zoom back.

Two thresholds, both about the input device rather than taste. Buttons, links and selects
are held to 40px, because a fingertip contact patch is about 9mm and anything smaller is
hit by aiming rather than pointing. Tick boxes are held to the platform's 24px, because
they nearly always sit inside a label that is itself the target.

The suite opens the navigation the way a person would — it clicks the menu control and
then judges what they get — and re-runs the whole measurement with the drawer open, so a
menu that pushes the page sideways fails too.

What it changed: the sidebar now collapses behind a single control below 1000px. It was
twenty-eight links laid flat, which is ten rows of chips before any content begins — the
layout that teaches people to scroll past the navigation rather than use it. The toggle
is a checkbox and a label rather than a button and a click handler, so the shell stays a
server component and the whole thing works with no JavaScript and nothing to hydrate.

## The interface, and what the audits had to learn

The product was redesigned after these suites existed, which is the useful order: every
suite that broke, broke on something real.

**The structure suite caught an invalid nesting the same hour it was written.** The
calendar's hover actions were wrapped in a `<span>` containing two `<form>` elements. A
form is flow content; a browser silently lifts it out of a phrasing parent, React then
hydrates against markup nobody wrote, and the failure names no component. `npm run
test:html` named the element and the line.

**The phone suite caught the dense redesign leaking into touch.** Row and calendar-item
actions are 19px on a desktop, where they sit in a tight grid and are reached with a
cursor. At 390px that is not a target anyone can hit, so below the breakpoint they become
40px — and the suite is what insisted on it.

**The dead-control suite grew from 390 link destinations to 581**, because row actions
put three links on every lead row. All of them still answer.

**Three behavioural assertions were reading the old interface** and were updated to read
the new one rather than the other way round: the stage form now opens on request, so the
test opens it the way a counsellor does; the bulk-run history names actions in English, so
the test looks for "Sent a message" rather than `lead_bulk_message`; and an action's
refusal now arrives in the dismissible flash rather than a standing note.

Two capabilities gained coverage because they did not exist before: completing and pushing
a follow-up from the calendar grid, and raising a query by hand.

## A note on selectors

The shell renders a **Sign out** submit button in the sidebar, which precedes the page
body in the DOM. Test selectors for page forms must be scoped (`.main button…`); a bare
`button[type=submit]` matches sign-out and silently ends the session — which reads
exactly like a broken server action and cost several hours before it was spotted.

## Verified results

| Check | Result |
|---|---|
| Condition engine unit tests | **44 / 44 pass** |
| Scoring, governance and automation unit tests | **38 / 38 pass** |
| TypeScript | **clean** |
| Production build | **passes**, 37 routes |
| Migrations on Postgres 16 | **42 tables, 80 indexes, 86 foreign keys** |
| SQL vs in-memory agreement | **9 / 9 condition sets agree** |
| Domain integration | **15 / 15 pass** |
| HTML structure | **71 / 71 page states valid** |
| Route smoke | **76 / 76 pass** |
| Authorization | **32 / 32 pass** |
| HTTP API | **44 / 44 pass** |
| Capture parity | **32 / 32 pass** — every captured item is on a screen |
| Role matrix | **24 / 24 pass** across all eight roles |
| Dead controls | **72 / 72 pass**, 581 distinct link destinations all answer |
| Phone width | **71 / 71 page states pass** at 390 × 844 |
| Browser end-to-end | **56 / 56 pass** |
| Configuration | **249 / 249 pass** |
| Full suite repeatability | **three consecutive clean runs** |
| Background worker | 37 jobs processed, **0 failed**; sweeps idempotent across cycles |
