# Set up Admissions CRM, step by step

Admissions CRM is a CRM for schools and colleges that you run yourself. It is free and open source. This guide is for people who have not done this before.

## 1. Install three free tools

| Tool | Why you need it | Check it works |
|---|---|---|
| [Git](https://git-scm.com/downloads) | Downloads the code | `git --version` |
| [Node.js](https://nodejs.org) 22 or newer | Runs the app | `node -v` |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Runs the database | `docker ps` |

Open Docker Desktop once and leave it running. Then open a terminal: **Terminal** on Mac or Linux, **Git Bash** on Windows (it comes with Git).

## 2. Download Admissions CRM

```bash
git clone https://github.com/Adnanali5454/admissions-crm.git
cd admissions-crm/app
```

## 3. Start a database

```bash
docker run -d --name crm-db -e POSTGRES_USER=crm -e POSTGRES_PASSWORD=crm -e POSTGRES_DB=crm -p 127.0.0.1:5432:5432 postgres:16
```

## 4. Make your settings file

```bash
cp .env.example .env
```

Open `.env` in a text editor. Leave `DATABASE_URL` as it is and set two lines:

| Line | What to put |
|---|---|
| `SESSION_SECRET` | A long random value. Run `openssl rand -hex 32` and copy the result. |
| `OTP_DEV_ECHO` | `true` (remove the `#` in front). Sign-in codes are then printed in the terminal, so you do not need email yet. |

## 5. Set up and start

```bash
npm ci --include=dev
npm run db:push
for f in drizzle/00[0-9][0-9]_*.sql; do docker exec -i crm-db psql -U crm -d crm -q < "$f"; done
npm run db:seed
npm run db:seed:demo
npm run dev
```

The loop prints "already exists" for the first file. That is normal, because `db:push` made those tables.

Open a second terminal in the same folder and start the background worker:

```bash
npm run worker
```

## 6. Open it

Go to http://localhost:3000 and type `admin@demo.crm`. The sign-in code appears in the first terminal.

## 7. Your first five minutes

1. Open **Leads** and look at the demo students.
2. Press **New Lead** and add one of your own.
3. Move it to the next stage.
4. Open **CRM Settings**, then **Stages**, and rename the stages to match how your school works.
5. Open **Automation** to see how follow-ups are set.

## When you are ready for real people

You need working email (SMTP), because sign-in codes are sent by email. Remove `OTP_DEV_ECHO`, set new secrets, and use the `docker-compose.yml` in the main folder. WhatsApp, SMS and phone calls each need your own provider account. Only contact people who agreed to it.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Cannot connect to the Docker daemon` | Open Docker Desktop, wait until it says it is running, then try again. |
| `port is already allocated` (5432) | Another database is using that port. Use `5433:5432` in the step 3 command, and in `.env` change `localhost:5432` to `localhost:5433`. |
| `Port 3000 is in use` | Next.js picks the next free port and prints it. Use the address it prints, and set the same one in `.env`. |

## Good to know

- WhatsApp, SMS and phone need your own provider accounts and approvals.
- It is built with Indian admissions teams in mind.

The steps up to opening the app were run on a clean copy on 22 December 2026, with a separate test database.

## Stuck?

- Open an [issue](https://github.com/Adnanali5454/admissions-crm/issues) and say which step you were on.
- Want it set up for you? Visit [landingease.com](https://landingease.com).
