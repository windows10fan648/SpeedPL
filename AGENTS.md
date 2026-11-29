# SpeedPL

Honest, Polish-first internet speed test built with Node.js + Express. Multi-stream HTTP download/upload, real RTT ping/jitter, bufferbloat measurement, Chart.js telemetry, Groq AI analysis, optional PostgreSQL/MySQL history, and a theme store with AI-generated themes.

## File structure

- `server.js` — Express app, routes, DB init, theme store API, AI endpoints.
- `lib/` — shared modules:
  - `groq.js` — Groq client helpers, payload parsing, prompt building, error mapping.
  - `diagnostics.js` — speed calculations, ping stats, bufferbloat grading, use-case evaluation.
  - `i18n.js` — translations (pl/en/fr).
- `views/` — EJS templates (`index.ejs`, `history.ejs`, `theme-store.ejs`).
- `public/` — static assets:
  - `css/style.css` — styling and themes.
  - `js/speedtest.js`, `js/history.js` — frontend logic.
- `test/` — Node test runner tests.

## Run

- `npm install`
- `npm start` (or `npm run dev`)
- `npm test`, `npm run build`, `npm run lint`