> **The one-command production stack (Docker Compose + Caddy) is described in the top-level README. This file is the generic reference for running the pieces by hand.**

# Deployment

Provider-agnostic on purpose. There is no platform SDK, no edge runtime, no managed
queue and no hosted identity service anywhere in this codebase. The contract is:
**Node 20+, PostgreSQL 15+, and somewhere to put files.**

## What runs

| Process | Command | Notes |
|---|---|---|
| Web | `node .next/standalone/server.js` | Reads `PORT` (default 3000) |
| Worker | `npm run worker` | Automations, sends, SLA sweeps, nightly score decay |

The worker is a separate process. Run at least one; run several if volume demands it —
jobs are claimed with `FOR UPDATE SKIP LOCKED`, so workers never collide.

## Environment

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://user:pass@host:5432/db` |
| `SESSION_SECRET` | yes | Long random string. Rotating it signs everyone out |
| `APP_URL` | yes | Public base URL. Also decides the session cookie's `Secure` flag: an `https://` value sets it, anything else does not |
| `CREDENTIALS_KEY` | recommended | Encrypts integration credentials at rest (AES-256-GCM). Falls back to `SESSION_SECRET` if unset, but keep them separate: rotating the session secret would otherwise orphan every stored API key |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | for sign-in | Sends the email sign-in codes until an email provider is saved in Admin → Integrations (that one wins once saved). Port 465 uses TLS, others STARTTLS |
| `PASSWORD_LOGIN` | no | Set `false` in production to remove the password form and leave email OTP as the only way in. Default allows both |
| `OTP_DEV_ECHO` | no | `true` prints sign-in codes to the server log instead of emailing them when no provider is set. Local development only; ignored when `APP_URL` is https |
| `COOKIE_SECURE` | no | Overrides that inference. `true` forces `Secure` (use behind a TLS-terminating proxy that forwards over plain HTTP), `false` disables it (local HTTP only). Leave unset in normal deployments |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | for attachments | Any S3-compatible store: MinIO, Wasabi, Backblaze, R2, S3 |
| `WORKER_POLL_MS` | no | Default 2000 |
| `WORKER_BATCH` | no | Default 10 |

## Option 1 — Docker, anywhere

```bash
cp .env.example .env        # edit SESSION_SECRET
docker compose up --build -d
docker compose exec app npm run db:push
docker compose exec app npm run db:seed
```

Brings up Postgres, MinIO and the app. Point a reverse proxy at port 3000 and
terminate TLS there.

## Option 2 — A plain VM

```bash
git clone <your-remote> && cd app
npm ci
npm run build
export DATABASE_URL=... SESSION_SECRET=... APP_URL=...
npm run db:push && npm run db:seed
node .next/standalone/server.js &
npm run worker &
```

Put both under systemd or pm2. A minimal unit:

```ini
[Unit]
Description=Admissions CRM
After=network.target postgresql.service

[Service]
WorkingDirectory=/srv/crm/app
EnvironmentFile=/srv/crm/.env
ExecStart=/usr/bin/node .next/standalone/server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

Duplicate it with `ExecStart=/usr/bin/npm run worker` for the worker.

## Option 3 — A Mac

Same as option 2. Node 22 and npm are already there. Postgres is the only addition
(`brew install postgresql@16`). It sits comfortably alongside the existing services.

## Migrations

`npm run db:push` applies the schema directly — right for early development.
For production, generate and review SQL first:

```bash
npm run db:generate      # writes drizzle/NNNN_*.sql
# review the file, then apply it through your normal change process
psql "$DATABASE_URL" -f drizzle/0000_*.sql
```

## Before going live

- [ ] `SESSION_SECRET` set to something random and stored in a secrets manager
- [ ] TLS terminated in front of the app; `secure` cookies then apply automatically
- [ ] Postgres backups with a tested restore, not just a scheduled dump
- [ ] At least one worker running, and alerting on `jobs` rows in state `dead`
- [ ] Object storage configured; attachments are served only through short-lived
      signed URLs, so **never** expose the bucket publicly
- [ ] Message providers wired — until then, sends are enqueued and logged rather than
      delivered, and the worker says so explicitly instead of reporting false success
- [ ] Review the role matrix in Admin > Permissions and confirm it with the team
- [ ] Decide the contact policy in `src/lib/governance/contact.ts` (defaults: 5/day,
      15/week, 60-minute gap, 09:00–21:00)

## Health

| Check | How |
|---|---|
| Web | `GET /login` returns 200 |
| Database | `SELECT 1` |
| Worker | `SELECT count(*) FROM jobs WHERE state='queued' AND run_at < now() - interval '5 minutes'` should stay near zero |
| Dead letters | `SELECT count(*) FROM jobs WHERE state='dead'` should be zero |
