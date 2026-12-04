# Slidesmith

![Slidesmith editor](docs/screenshots/app-editor.png)

Open-source, self-hosted AI slide generator. It learns a visual style from your reference decks or PDFs, writes slides in that style from your documents, makes pictures and icons, and exports editable PowerPoint and PDF. Khmer and English content is supported.

## Features

- **Brand styles**: upload a PowerPoint or PDF and get a style profile (colors, fonts, layouts, logo), or start from the built-in library.
- **Decks from your documents**: txt, md, pdf, docx and pptx sources, with an assistant that writes and edits the slides.
- **Comments**: ask for changes on one slide or the whole deck in plain language.
- **Free editing**: move, resize and add text, images and shapes like a normal slide app.
- **Pictures and icons**: from an image model (PNG) or drawn by the writer model as SVG.
- **Export**: editable `.pptx` and PDF that match the editor.

## Quick start (Docker)

```bash
cp .env.example .env    # set POSTGRES_PASSWORD and APP_ORIGIN
docker compose -f deploy/docker-compose.yml up -d --build
```

Open `APP_ORIGIN` in a browser. The first visit shows the setup page: pick an AI provider, paste its key and choose how pictures are made.

The compose file runs the web process and one worker side by side. Without a worker, outlines, slides, images, exports and the assistant wait in the queue; the app says so on the Decks and System pages instead of spinning forever. Running the server on its own (`bun run start`, or `bun src/server.ts`) starts the worker inside that process, so a single command is enough; set `SLIDESMITH_WORKER_IN_PROCESS=0` to keep the worker separate.

Slidesmith has no login. Anyone who can open it can use it and spend your AI key, so it listens on `127.0.0.1` only. To use it from other machines, put it behind a VPN or a proxy with a password (see `deploy/Caddyfile.example`).

See [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) for access, HTTPS and backups.

## AI providers

| Provider | Key | Pictures |
|---|---|---|
| OpenRouter | `sk-or-…` | Image models or SVG |
| Google Gemini | Google AI Studio key | Imagen or SVG |
| Claude (Anthropic) | `sk-ant-…` | SVG |
| Rayu | `rayu_sk_…` | SVG (or an image model if your gateway has one) |

Change the provider, key and models any time on the Settings page. In **SVG mode** one model does everything: the writer model draws each picture and icon as SVG, which is cleaned of scripts and external links, stays vector in PowerPoint and PDF, and gets a PNG fallback for viewers without SVG support. You can also upload your own SVG files.

Slidesmith has no plans or payments: every AI call is paid by the provider key you configure, and each job records its AI cost on the Jobs page.

## Local development

Requirements: Bun 1.2+, Docker (for Postgres), Poppler, and LibreOffice for PowerPoint references and the export test. PDF export needs Chromium (`bunx playwright install chromium`) or Google Chrome. Install the fonts your references use so previews and exports match.

```bash
docker compose up -d     # Postgres on localhost:5433
cp .env.example .env
docker compose exec postgres psql -U slidesmith -c "create database slidesmith_test"
bun install
bun run dev              # API, worker and Vite on http://localhost:5173
```

```bash
bun test                 # database tests need TEST_DATABASE_URL
bun run typecheck
```

## Configuration

Settings live in `.env` (see `.env.example`); keys and models saved on the Settings page go to `data/settings.json` and take priority.

| Variable | Purpose |
|---|---|
| `APP_ORIGIN` | Public address of the app |
| `HOST` | Address the server listens on (default `127.0.0.1`) |
| `DATABASE_URL` | Postgres connection |
| `AI_PROVIDER`, `OPENROUTER_API_KEY`, `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, `RAYU_API_KEY` | AI provider and keys, as an alternative to the setup page |
| `VISUAL_MODE` | `image` or `svg` |
| `RESEND_API_KEY`, `MAIL_FROM`, `BACKUP_ALERT_EMAILS` | Email when a backup fails (optional) |
| `MAX_SLIDES_PER_DECK` | Deck length limit (default 60) |
| `TRUST_PROXY` | Set to `true` behind a proxy |

## Command line

```bash
bun run ingest --name "Riverside formal" refs/deck.pptx refs/report.pdf
bun run styles
bun src/cli.ts deck new --style <style-id> --title "Quarterly review" --slides 10 source.pdf
bun src/cli.ts deck write <deck-id>
bun src/cli.ts deck images <deck-id>
bun src/cli.ts deck export <deck-id> --pptx
```

Try it with the samples in `fixtures/`.

## Contributing

Issues and pull requests are welcome. Run `bun run typecheck` and `bun test` before opening a pull request, and keep changes focused.

## License

[MIT](LICENSE)
