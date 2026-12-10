# Demo data for screenshots (DIV-147)

A small Node CLI that builds a fixed, multilingual demo data set (German, English, Spanish) in the **local dev backend**
and checks it. It is meant for store and marketing screenshots: run `apply` once, switch the language with another
`apply`, take the screenshots.

The tool only talks to a loopback backend and to the local Postgres container. It never targets Railway or any other
remote host, and there is no option to change that.

## What it creates

Everything is owned by Ben. Anna and Clara join by invitation code.

| Group | Currency | Start | Members | Content |
|---|---|---|---|---|
| Unser Zuhause 🏡 / Our Home 🏡 / Nuestro hogar 🏡 | EUR | 2026-09-01 | Ben, Anna | 39 expenses (3 monthly), 5 shopping lists, 22 items (3 checked off) |
| Urlaub in Spanien ☀️ / Vacation in Spain ☀️ / Vacaciones en España ☀️ | EUR | 2026-08-01 | Ben, Anna, Clara | 12 expenses |
| Wochenendtrip London 🇬🇧 / London Weekend Trip 🇬🇧 / Escapada a Londres 🇬🇧 | GBP | 2026-11-20 | Ben, Anna, Clara | categories only |
| Freizeit & Freunde 🍕 / Friends & Fun 🍕 / Amigos y ocio 🍕 | EUR | 2026-10-01 | Ben, Clara | categories only |

The data set lives in `dataset/demo-dataset.json` (language-neutral: dates, amounts in cents, payers, categories) and
`dataset/i18n/{de,en,es}.json` (texts). Expense dates are fixed and lie before the reference date `2026-12-10`.

## Prerequisites

- Node.js ≥ 22 (no `npm install` needed; the tool has no dependencies).
- The backend running locally with the `dev` profile on `http://localhost:9090`.
- Docker container `budgetapp_dev_db` (the dev Postgres) running; the CLI calls `docker exec … psql` (see
  [SQL step](#sql-step)).
- The users Ben, Anna and Clara registered in the dev database, with display names `Ben`, `Anna` and `Clara`.
- Today (UTC) must not be before the reference date `2026-12-10`.

## Credentials

The CLI logs in as Ben, Anna and Clara with their normal app credentials. Provide them as environment variables or in
`tools/demo-data/.env.local` (git-ignored; environment variables take precedence):

```
DEMO_BEN_EMAIL=...
DEMO_BEN_PASSWORD=...
DEMO_ANNA_EMAIL=...
DEMO_ANNA_PASSWORD=...
DEMO_CLARA_EMAIL=...
DEMO_CLARA_PASSWORD=...
```

Credentials, tokens and invitation codes are never logged or written to the state file. Each user gets its own device
id (`divvy-demo-data-<user>`); the sessions are logged out at the end of every run.

## Commands

Run from `tools/demo-data/`:

```sh
node src/cli.mjs apply  --lang de|en|es [--dry-run]   # create what is missing / rename to the language, then verify
node src/cli.mjs apply  --discard-pending <key>       # drop an open journal entry of a group creation (sends nothing)
node src/cli.mjs verify --lang de|en|es               # read-only: check everything against the data set
node src/cli.mjs verify --contract-only               # read-only: check response shapes on an existing group of Ben
npm test                                              # offline test suite (fake backend, no network)
```

Common options: `--target http://localhost:<port>` (loopback only, default `http://localhost:9090`),
`--db-container <name>` (default `budgetapp_dev_db`), `--reference-date YYYY-MM-DD`.

Exit codes: `0` ok, `1` failed (the log says why), `2` wrong usage.

- `apply` is idempotent: a second run with the same language sends no write request and ends with a green `verify`.
- `--dry-run` sends only GET requests and the read-only database check, writes no state file and lists the planned
  steps.
- Before any write the CLI checks that the logged-in sessions really belong to the database in `--db-container` (the
  JWT session id is looked up in `auth_session`), so the SQL step can never hit a different database than the REST calls.

## Operating rule

**Nobody edits the demo groups while `apply` runs** (close the app or stay out of these groups). The REST API has no
versioning (last write wins), so a concurrent change between the tool's check and its update cannot be prevented. The
final `verify` and the next run will report such a difference; the tool never silently overwrites foreign changes.

## SQL step

Joining by invitation code starts a membership *today*. The demo data needs Anna's and Clara's memberships to start at
the group start (e.g. 2026-08-01), otherwise the backend rejects their older expenses and Ben's expenses would not be
shared with them. There is no API for this, so after each join the CLI moves the start of the open `MEMBER` row in
`group_membership_history` to the group start date:

- one transaction, the group row is locked first (`FOR UPDATE`) and owner, start date and name must match;
- the update must hit exactly one row, otherwise `ROLLBACK`;
- the group name is passed as a psql variable, never concatenated into SQL;
- afterwards the new start is checked via REST (`history-by-group-and-user`).

This is the only change outside the API. It never runs if the database check above failed.

## Switching the language

```sh
node src/cli.mjs apply --lang en
```

A language switch only renames. Nothing is created or deleted, and ids, amounts, dates, payers and checked-off states stay
the same:

- groups (Ben, currency sent unchanged), categories, shopping lists and items (Ben);
- expenses as their own payer (only the payer may edit an expense);
- the three monthly expenses are updated with `templateUpdateSelected = true` so that future occurrences carry the new
  language. The backend deactivates the old template and creates a new one; the state file keeps the old template ids
  so `verify` still recognises carts the scheduler generated from them. Texts that are identical in two languages
  (e.g. "Internet") are not updated.

## State file, journal and resuming

The CLI keeps `tools/demo-data/.state/localhost_<port>.json` (git-ignored): user ids, the server id of every object it
created, the last applied language and a journal of all write operations. It contains no secrets.

Every write is journaled: a `pending` entry is written **before** the request, and set to `done` with the server id
after the response was checked. Only objects with a `done` entry are considered the tool's own; anything else (e.g.
Ben's private groups) is never changed or adopted.

If a run stops (network error, crash, Ctrl+C), just run the same command again. Open entries are resolved like this:

| Open entry | Next run |
|---|---|
| creation of a category, expense, list or items | exactly one matching object without journal entry → adopted; none → created again; several → abort ("unklare Zuordnung") |
| rename | target text already there → done; previous text → request repeated; anything else → abort |
| rename of a monthly expense | title already in the target language → the cart's new template id is adopted |
| join / invitation | decided from the member list; the invitation is always revoked at the end |
| SQL step | membership start read via REST; already moved → done, otherwise repeated (atomic) |
| **group creation** | **always aborts** – see below |

The tool aborts instead of guessing whenever ownership is unclear, e.g. a group with a demo name that is not in the
journal, a title changed by hand, or a monthly expense whose template is no longer active.

### Interrupted group creation

The API cannot prove that a group was created by this tool, so an open group creation is never resolved
automatically. Example:

1. `apply` stops with `Offene Gruppenanlage im Journal: group.spain ("Urlaub in Spanien ☀️", Anlage begonnen …)`.
2. Open the app as Ben and check whether the group exists. If it does, delete it.
3. Make sure no group with that name (in any of the three languages) is left.
4. `node src/cli.mjs apply --discard-pending group.spain` (only drops the journal entry, sends nothing).
5. `node src/cli.mjs apply --lang de` again.

## Resetting

1. In the app as Ben, delete the four demo groups.
2. Delete `tools/demo-data/.state/localhost_9090.json`.
3. Run `apply` again.

Without the state file the tool refuses to adopt existing groups with demo names and tells you to delete them first.

## Scheduler

The three monthly expenses have active templates, so the scheduler creates follow-up expenses once the next date is
reached (first: 2026-12-28 for "Streaming subscription" when created on 2026-12-10; after a language switch the next
date is computed from the switch day). From then on `verify` (and the final check of `apply`) lists them as
`Scheduler-Ausgabe` and fails. Take the screenshots before that date, or delete the generated expense in the app as
Ben.

## Screenshots

Six motifs × three languages × light/dark = 36 images, named `<motif>-<lang>-<theme>.png` (e.g.
`expenses-en-dark.png`). Log in to the app as Ben.

| Motif | App page | Group | Filter / state |
|---|---|---|---|
| `overview` | Overview | Unser Zuhause | – |
| `expenses` | Expenses | Unser Zuhause | – |
| `shopping-lists` | Shopping lists | Unser Zuhause | list "Wocheneinkauf" |
| `statistics-categories` | Statistics, categories | Urlaub in Spanien | period "All" |
| `statistics-timeline` | Statistics, timeline | Unser Zuhause | year 2026 |
| `groups` | Group overview | – | all groups |

Per language:

1. `node src/cli.mjs apply --lang <de|en|es>` → ends with `verify ok`.
2. Set the app language to the same language; pull to refresh (expenses and categories are not synced live).
3. Take the six motifs in light mode, then in dark mode.
