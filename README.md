# LGCY Projct Dashboard

SQLite-backed project dashboard with:

- Scheduled task calendar landing page
- Project completion timeline
- Task kanban board with `TODO`, `IN PROGRESS`, `REPORTING`, `DONE`
- Editable project and task dialogs
- Task comments, linked tasks, scheduled activity, notes, and project document links
- Google OAuth login restricted to `@9milelegacy.com` plus `znarthur@gmail.com`

## Run

```bash
export GOOGLE_CLIENT_ID="ClientID"
export GOOGLE_CLIENT_SECRET="Secret"
export BASE_URL="http://127.0.0.1:8000"
export SESSION_SECRET="replace-this-with-a-long-random-string"
python3 server.py
```

Open `http://127.0.0.1:8000`.

You can also place those values in a local `.env` file in the project root. If both are present, exported environment variables take precedence.

```env
GOOGLE_CLIENT_ID=ClientID
GOOGLE_CLIENT_SECRET=Secret
BASE_URL=http://127.0.0.1:8000
SESSION_SECRET=replace-this-with-a-long-random-string
```

## Docker deployment

This project now supports PostgreSQL and Docker deployment.

### Build and run locally with Docker Compose

From the project root:

```bash
docker compose -f docker-compose.yml up --build
```

If your Docker installation still uses the legacy `docker-compose` binary, run:

```bash
docker-compose -f docker-compose.yml up --build
```

The dashboard will be available at `http://localhost:8000`.

### Configurable environment

The Docker Compose stack provides a PostgreSQL database and the web service. You can override these values in `deploy/docker-compose.yml` or by using environment variables:

- `DATABASE_URL` — e.g. `postgres://lgcy_user:changeme@db:5432/lgcy_dashboard`
- `HOST` — default `0.0.0.0`
- `PORT` — default `8000`
- `BASE_URL` — public URL for OAuth callbacks
- `SESSION_SECRET` — must be set to a long random string
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — required for Google OAuth

### Notes

- If `DATABASE_URL` is not set, the app will fall back to SQLite using `dashboard.db`.
- For production, set `SESSION_SECRET` and secure the PostgreSQL credentials.
