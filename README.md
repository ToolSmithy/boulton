<p align="center"><img src="app/src/toolsmithy/logo.png" width="120" alt=""></p>

# BOULTON — Production Master

A free, open-source work tracker for small teams, on a phone or a
computer: boards of items with statuses, dates, people and updates,
simple "when this changes, do that" rules, and changes shared with
your team within seconds. No seat prices, no adverts.

Named for Matthew Boulton of the Soho Manufactory.

**Use it now: [boulton.toolsmithy.app](https://boulton.toolsmithy.app)**

## Your work stays with you

Boulton has no server holding your data. The whole app, database
included, runs inside your browser, and each team is saved to a
**Tool Smithy** folder in **your own Google Drive**. Sharing a team is
Google Drive sharing: you add a teammate's Google address, they open
a link once, and from then on each person's changes reach the others
through the team's files.

## What it does

- **Teams, folders, boards, groups, items** with typed columns
  (status, date, person, number, link, text), updates with pictures
  and files, favourites and search.
- **Rules**: when a status changes, move the item, set a date,
  archive it, or send it away and bring it back days later.
- **History** with undo and redo; nothing is ever deleted, only
  archived.
- **People**: owners, admins, members and guests, private boards and
  private folders.

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## Layout

- `server/src` is the engine: every rule, permission and query,
  written as an ordinary Node + Hono + Postgres server with tests.
- `app/` is the web app (Vite + React + TypeScript + Tailwind). In
  the Drive build (`--mode drive`) it bundles the engine and runs it
  in the page on [PGlite](https://pglite.dev); `app/src/local/` holds
  that glue and the Google Drive sync.
- `deploy/` has the publish script for the hosted version, and an
  older Docker Compose setup for running the engine as a real server
  on your own machine. Self-hosting is not the supported path today.

## Development

```
cd server && npm install
cd ../app && npm install
npm run dev                    # server mode, with development sign-in
npm run dev -- --mode drive    # the Drive build, no server
```

Server tests: `cd server && npm test`.

The Drive build needs your own Google Cloud project (a web OAuth
client, the Drive and Picker APIs, a browser API key). Put its values
in an untracked `app/.env.local` as `VITE_TS_GOOGLE_CLIENT_ID`,
`VITE_TS_GOOGLE_API_KEY` and `VITE_TS_GOOGLE_APP_ID`.

`app/src/toolsmithy/` is the shared Tool Smithy shell and is the same
in every app. Please don't edit it here.

## Part of Tool Smithy

Boulton is one of the [Tool Smithy](https://toolsmithy.app) apps. Tool
Smithy exists to share free, useful tools. It is a volunteer project:
there is no guarantee of support, fixes or updates.

Feedback and bug reports: open an
[issue](https://github.com/ToolSmithy/boulton/issues) or use the form
at [toolsmithy.app](https://toolsmithy.app).

MIT licensed.
