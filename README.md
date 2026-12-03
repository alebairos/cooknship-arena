# Cooknship Arena — Season 0

A live, zero-delay **Overcooked-style Human Signer Arena** for [Cooknship](https://github.com/alebairos/cooknship-machine) hosts.

- **Strictly read-only on your repos:** reads `origin/cooknship/book` (`README.md` + `intents/*.md`) via `git fetch` + `git show`. Only `cooknship` writes the ledger.
- **Zero-delay updates:** polls `origin/cooknship/book` every `5s` (configurable via `POLL_MS`) and streams updates over Server-Sent Events (`/api/events`), plus `POST /api/webhook` for sub-second GitHub push triggers.
- **Focused on Machine Output & Owner Approvals:** fast 5-second approval cards (`What you will see`, `Approach`, check pills, Book/Evidence links, 1-click `cooknship decide` CLI copy), **⚡ Approval Velocity Boost**, **Season 0 Elo**, and **Best-of-3 Kitchen Duel**.

## Quickstart

```bash
# Auto-discovers sibling *-host repos (e.g. ../wealth-pwa-host, ../xfutebol-host)
npm start

# Or specify hosts & poll interval explicitly
COOKNSHIP_HOSTS=../wealth-pwa-host,../xfutebol-host POLL_MS=3000 PORT=4173 npm start
```

Open `http://localhost:4173` in your browser.

## Tests

```bash
npm test
```

## Instant Webhook Trigger (Optional)

Point a GitHub repository webhook (`push` events on `cooknship/book`) to `POST /api/webhook` for immediate sub-second refresh whenever an operator or `cooknship land` updates the book.
