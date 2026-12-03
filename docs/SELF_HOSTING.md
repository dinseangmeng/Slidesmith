# Self-hosting Slidesmith

## Run it

```bash
cp .env.example .env            # set POSTGRES_PASSWORD, APP_ORIGIN and, for a public server, SETUP_TOKEN
docker compose -f deploy/docker-compose.yml up -d --build
```

The compose file starts Postgres, the web process and one worker. Then open `APP_ORIGIN` in a browser: the setup page creates the administrator account and connects the AI provider. Migrations run when the app starts. Check it with `curl $APP_ORIGIN/api/health` and `docker compose -f deploy/docker-compose.yml logs app`.

## Checklist

| Item | Notes |
|---|---|
| HTTPS | Put Caddy or another proxy in front (`deploy/Caddyfile.example`). Set `COOKIE_SECURE=true`, `TRUST_PROXY=true` and `APP_ORIGIN` to the public https address. |
| Secrets | Use a strong `POSTGRES_PASSWORD`. Never commit `.env`. |
| Setup | The account created on the setup page is the administrator. Set `SETUP_TOKEN` so nobody else can finish setup before you. More administrators: `ADMIN_EMAILS` (the address must be confirmed). |
| AI provider | OpenRouter, Google Gemini, Claude or Rayu, chosen on the setup page or in Settings. Every user on the server spends from that key, so only open sign-ups to people you trust. |
| Email (optional) | Set `RESEND_API_KEY` and `MAIL_FROM` to turn on email confirmation and password reset emails. Without them reset links are printed in the server log. |
| Fonts | Install the fonts your reference decks use, or previews and exports fall back to other fonts. |

## Backups

`src/ops/backup.ts` can run as its own container built from `deploy/Dockerfile.backup` (add it as a service in your compose file, with the same `DATABASE_URL`, the data volume mounted at `/data` and a volume for `/backups`). It runs once a day:

- `pg_dump` of the database and a `tar.gz` of `DATA_DIR` (decks, styles, uploads), with a manifest of sizes, sha256 sums and row counts.
- Keeps the newest backup of each of the last 7 days and 4 weeks, locally and off-site.
- Off-site copy when `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` are set (for example Cloudflare R2). Files are encrypted with AES-256-GCM using `BACKUP_ENCRYPTION_KEY` before upload. Keep a copy of that key somewhere else.
- Every Sunday it restores the newest dump into a scratch database and compares row counts.
- Failures email `ADMIN_EMAILS`. Status is on the Admin page.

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
