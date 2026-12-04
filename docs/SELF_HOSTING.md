# Self-hosting Slidesmith

## Run it

```bash
cp .env.example .env            # set POSTGRES_PASSWORD and APP_ORIGIN
docker compose -f deploy/docker-compose.yml up -d --build
```

The compose file starts Postgres, the web process and one worker. Then open `APP_ORIGIN` in a browser: the setup page connects the AI provider. Migrations run when the app starts. Check it with `curl $APP_ORIGIN/api/health` and `docker compose -f deploy/docker-compose.yml logs app`.

Long work (outlines, slides, images, exports, the assistant) only runs when a job worker is alive; the System page shows its state, and the deck pages warn when it is missing. The compose file already runs one. If you run the server alone with `bun src/server.ts` it starts the worker inside the same process; set `SLIDESMITH_WORKER_IN_PROCESS=0` to keep it separate as before. The worker stops a job whose owner has not sent a heartbeat for 15 seconds, so a crashed container does not leave a deck stuck on "Assistant is working…".

## Checklist

| Item | Notes |
|---|---|
| Access | Slidesmith has no login: anyone who can open it can use it and spend your AI key. The app only listens on `127.0.0.1`. To reach it from elsewhere, use a VPN or put a proxy with a password in front (`deploy/Caddyfile.example` uses Caddy `basic_auth`), and set `TRUST_PROXY=true` and `APP_ORIGIN` to the public https address. |
| Secrets | Use a strong `POSTGRES_PASSWORD`. Never commit `.env`. |
| AI provider | OpenRouter, Google Gemini, Claude or Rayu, chosen on the setup page or in Settings. |
| Backup alerts (optional) | Set `RESEND_API_KEY`, `MAIL_FROM` and `BACKUP_ALERT_EMAILS` to get an email when a backup fails. |
| Fonts | Install the fonts your reference decks use, or previews and exports fall back to other fonts. |

## Backups

`src/ops/backup.ts` can run as its own container built from `deploy/Dockerfile.backup` (add it as a service in your compose file, with the same `DATABASE_URL`, the data volume mounted at `/data` and a volume for `/backups`). It runs once a day:

- `pg_dump` of the database and a `tar.gz` of `DATA_DIR` (decks, styles, uploads), with a manifest of sizes, sha256 sums and row counts.
- Keeps the newest backup of each of the last 7 days and 4 weeks, locally and off-site.
- Off-site copy when `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` are set (for example Cloudflare R2). Files are encrypted with AES-256-GCM using `BACKUP_ENCRYPTION_KEY` before upload. Keep a copy of that key somewhere else.
- Every Sunday it restores the newest dump into a scratch database and compares row counts.
- Failures email `BACKUP_ALERT_EMAILS`. Status is on the System page.

Manual commands:

```bash
docker exec <backup-container> bun src/ops/backup.ts --once
docker exec <backup-container> bun src/ops/backup.ts --restore-test
```

Restoring on a fresh server:

1. Start only Postgres: `docker compose up -d postgres`.
2. Copy the newest `pg-*.dump` and `data-*.tar.gz` into the backup container (decrypt off-site copies first with `bun src/ops/backup.ts --decrypt file.enc file`).
3. `pg_restore --clean --if-exists --no-owner --dbname=$DATABASE_URL pg-<stamp>.dump`
4. Extract the archive into the data volume: `tar -xzf data-<stamp>.tar.gz -C /data`.
5. `docker compose up -d`.
