import base64
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from html import escape
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:
    psycopg = None
    dict_row = None

ROOT = Path(__file__).parent
STATIC_DIR = ROOT / "static"
DB_PATH = ROOT / "dashboard.db"
ALLOWED_DOMAIN = "9milelegacy.com"
ALLOWED_EMAILS = {"znarthur@gmail.com"}
SESSION_COOKIE = "lgcy_session"
STATE_COOKIE = "lgcy_oauth_state"
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))
USE_POSTGRES = bool(DATABASE_URL)
INSERT_TASK_LINK_SQL = (
    "INSERT INTO task_links (task_id, linked_task_id) VALUES (%s, %s) ON CONFLICT DO NOTHING"
    if USE_POSTGRES
    else "INSERT OR IGNORE INTO task_links (task_id, linked_task_id) VALUES (?, ?)"
)
ICAL_CACHE = {}
ICAL_CACHE_TTL_SECONDS = 300
ICAL_LOOKBACK_DAYS = 30
ICAL_LOOKAHEAD_DAYS = 120
DEFAULT_KANBAN_COLUMNS = [
    {"name": "TODO", "done": False},
    {"name": "IN PROGRESS", "done": False},
    {"name": "REPORTING", "done": False},
    {"name": "DONE", "done": True},
]


def translate_query(query):
    if not USE_POSTGRES:
        return query
    return query.replace("?", "%s")


class DatabaseConnection:
    def __init__(self, conn):
        self._conn = conn

    def execute(self, query, params=None):
        translated = translate_query(query)
        if params is None:
            return self._conn.execute(translated)
        return self._conn.execute(translated, params)

    def executescript(self, script):
        if USE_POSTGRES:
            for statement in script.split(";"):
                statement = statement.strip()
                if statement:
                    self.execute(statement)
            return
        return self._conn.executescript(script)

    def commit(self):
        return self._conn.commit()

    def close(self):
        return self._conn.close()


def load_dotenv(path):
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue

        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key or key in os.environ:
            continue

        if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
            value = value[1:-1]

        os.environ[key] = value


load_dotenv(ROOT / ".env")
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "")
BASE_URL = os.environ.get("BASE_URL", "http://127.0.0.1:8000").rstrip("/")
SESSION_SECRET = os.environ.get("SESSION_SECRET", "dev-session-secret-change-me")


SQLITE_SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    start_date TEXT,
    due_date TEXT,
    status TEXT DEFAULT 'Active',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS task_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'TODO',
    task_type_id INTEGER,
    scheduled_start TEXT,
    scheduled_end TEXT,
    recurrence_frequency TEXT DEFAULT '',
    recurrence_until TEXT,
    notes TEXT DEFAULT '',
    visible_on_calendar INTEGER NOT NULL DEFAULT 1,
    parent_task_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (task_type_id) REFERENCES task_types(id) ON DELETE SET NULL,
    FOREIGN KEY (parent_task_id) REFERENCES tasks(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS task_links (
    task_id INTEGER NOT NULL,
    linked_task_id INTEGER NOT NULL,
    PRIMARY KEY (task_id, linked_task_id),
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (linked_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    CHECK (task_id <> linked_task_id)
);

CREATE TABLE IF NOT EXISTS task_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    author TEXT DEFAULT 'Team',
    body TEXT NOT NULL,
    image_name TEXT DEFAULT '',
    image_data TEXT DEFAULT '',
    liked_by TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY,
    ical_url TEXT NOT NULL DEFAULT '',
    kanban_columns TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""

POSTGRES_SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    start_date TEXT,
    due_date TEXT,
    status TEXT DEFAULT 'Active',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_documents (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    url TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_types (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tasks (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'TODO',
    task_type_id INTEGER REFERENCES task_types(id) ON DELETE SET NULL,
    scheduled_start TEXT,
    scheduled_end TEXT,
    recurrence_frequency TEXT DEFAULT '',
    recurrence_until TEXT,
    notes TEXT DEFAULT '',
    visible_on_calendar BOOLEAN NOT NULL DEFAULT TRUE,
    parent_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS task_links (
    task_id INTEGER NOT NULL,
    linked_task_id INTEGER NOT NULL,
    PRIMARY KEY (task_id, linked_task_id),
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (linked_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    CHECK (task_id <> linked_task_id)
);

CREATE TABLE IF NOT EXISTS task_comments (
    id SERIAL PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    author TEXT DEFAULT 'Team',
    body TEXT NOT NULL,
    image_name TEXT DEFAULT '',
    image_data TEXT DEFAULT '',
    liked_by TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY,
    ical_url TEXT NOT NULL DEFAULT '',
    kanban_columns TEXT NOT NULL DEFAULT '[]',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""


SEED_PROJECTS = [
    {
        "name": "Client Reporting Hub",
        "description": "Centralize weekly reporting workflows, deliverables, and sign-off visibility.",
        "notes": "Focus on reducing manual status chasing during the pilot.",
        "start_date": "2026-06-16",
        "due_date": "2026-07-12",
        "status": "Active",
        "documents": [
            {"label": "Brief", "url": "https://example.com/reporting-brief"},
            {"label": "Spec", "url": "https://example.com/reporting-spec"},
        ],
        "tasks": [
            {
                "title": "Map reporting workflow",
                "task_type": {"name": "Discovery", "color": "#6a8f6b"},
                "description": "Capture current-state inputs, owners, and blockers.",
                "status": "DONE",
                "scheduled_start": "2026-06-16T09:00",
                "scheduled_end": "2026-06-18T17:00",
                "notes": "Validated with operations lead.",
                "comments": ["Workflow approved for pilot scope."],
            },
            {
                "title": "Build client update template",
                "task_type": {"name": "Content", "color": "#4b6a52"},
                "description": "Create a reusable weekly update format for stakeholders.",
                "status": "IN PROGRESS",
                "scheduled_start": "2026-06-20T10:00",
                "scheduled_end": "2026-06-24T15:00",
                "notes": "Need legal review before final wording.",
                "comments": ["First draft shared with PM.", "Awaiting brand copy edits."],
            },
            {
                "title": "Publish executive summary",
                "task_type": {"name": "Reporting", "color": "#2d5a40"},
                "description": "Package reporting metrics into a concise executive view.",
                "status": "TODO",
                "scheduled_start": "2026-06-25T11:00",
                "scheduled_end": "2026-06-28T16:00",
                "notes": "Dependent on template approval.",
                "comments": [],
            },
        ],
    },
    {
        "name": "Operations Migration",
        "description": "Track the phased migration of internal ops tasks into the new dashboard.",
        "notes": "Use the first phase to prove cross-team coordination.",
        "start_date": "2026-06-18",
        "due_date": "2026-07-30",
        "status": "Active",
        "documents": [
            {"label": "Migration Plan", "url": "https://example.com/migration-plan"},
        ],
        "tasks": [
            {
                "title": "Audit legacy tasks",
                "task_type": {"name": "Audit", "color": "#7f9a6d"},
                "description": "Inventory recurring work and identify owners.",
                "status": "REPORTING",
                "scheduled_start": "2026-06-19T08:30",
                "scheduled_end": "2026-06-23T12:00",
                "notes": "Reporting summary due Friday.",
                "comments": ["Ops team submitted 80% of entries."],
            },
            {
                "title": "Train project leads",
                "task_type": {"name": "Training", "color": "#567f5d"},
                "description": "Run onboarding sessions for dashboard adoption.",
                "status": "TODO",
                "scheduled_start": "2026-06-27T09:00",
                "scheduled_end": "2026-06-27T12:00",
                "notes": "Book conference room and prep training guide.",
                "comments": [],
            },
        ],
    },
]

LOGIN_PAGE = """<!DOCTYPE html>
<html lang=\"en\">
  <head>
    <meta charset=\"UTF-8\" />
    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />
    <title>LGCY Project Dashboard Login</title>
    <link rel=\"stylesheet\" href=\"/styles.css\" />
  </head>
  <body>
    <main class=\"login-shell\">
      <section class=\"login-card\">
        <p class=\"eyebrow\">9Mile</p>
        <h1>LGCY Project Dashboard</h1>
        <p class=\"muted\">Sign in with Google to access the dashboard.</p>
        {message}
        <a class=\"button login-button\" href=\"/auth/google\">Continue with Google</a>
        {config_note}
      </section>
    </main>
  </body>
</html>
"""


def get_schema():
    return POSTGRES_SCHEMA if USE_POSTGRES else SQLITE_SCHEMA


def insert_task_link(conn, task_id, linked_id):
    conn.execute(INSERT_TASK_LINK_SQL, (task_id, linked_id))


def row_value(row, key=None):
    if row is None:
        return None

    if key is not None:
        try:
            return row[key]
        except (KeyError, IndexError, TypeError):
            pass

    try:
        return row[0]
    except (KeyError, IndexError, TypeError):
        pass

    if isinstance(row, dict):
        return next(iter(row.values()))

    if hasattr(row, "keys"):
        keys = list(row.keys())
        if keys:
            return row[keys[0]]

    raise KeyError(key if key is not None else 0)


def insert_row(conn, sql, params):
    if USE_POSTGRES:
        cursor = conn.execute(sql + " RETURNING id", params)
        return row_value(cursor.fetchone(), "id")
    cursor = conn.execute(sql, params)
    return cursor.lastrowid


def get_connection():
    if USE_POSTGRES:
        if psycopg is None:
            raise RuntimeError("psycopg is required for PostgreSQL support. Install it or remove DATABASE_URL.")
        conn = psycopg.connect(DATABASE_URL, row_factory=dict_row)
        conn.execute("SET session characteristics AS TRANSACTION ISOLATION LEVEL READ COMMITTED")
        return DatabaseConnection(conn)

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return DatabaseConnection(conn)


def now_iso():
    return datetime.utcnow().replace(microsecond=0).isoformat()


def json_default(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def default_settings():
    return {
        "ical_urls": [],
        "kanban_columns": [dict(column) for column in DEFAULT_KANBAN_COLUMNS],
    }


def oauth_enabled():
    return bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)


def callback_url():
    return f"{BASE_URL}/auth/callback"


def sign_value(value):
    return hmac.new(SESSION_SECRET.encode("utf-8"), value.encode("utf-8"), hashlib.sha256).hexdigest()


def encode_token(payload):
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(raw).decode("utf-8")
    signature = sign_value(encoded)
    return f"{encoded}.{signature}"


def decode_token(token):
    if not token or "." not in token:
        return None
    encoded, provided_signature = token.rsplit(".", 1)
    expected_signature = sign_value(encoded)
    if not hmac.compare_digest(provided_signature, expected_signature):
        return None
    try:
        raw = base64.urlsafe_b64decode(encoded.encode("utf-8"))
        return json.loads(raw.decode("utf-8"))
    except (ValueError, json.JSONDecodeError):
        return None


def fetch_json(url, data=None, headers=None):
    body = None
    request_headers = headers.copy() if headers else {}
    if data is not None:
        body = urlencode(data).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    request = Request(url, data=body, headers=request_headers)
    with urlopen(request, timeout=15) as response:
        return json.loads(response.read().decode("utf-8"))


def fetch_text(url, headers=None):
    request_headers = {"User-Agent": "LGCY Dashboard/1.0"}
    if headers:
        request_headers.update(headers)
    request = Request(url, headers=request_headers)
    with urlopen(request, timeout=15) as response:
        raw = response.read()
        charset = response.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def is_allowed_email(email):
    normalized = (email or "").strip().lower()
    return normalized in ALLOWED_EMAILS or normalized.endswith(f"@{ALLOWED_DOMAIN}")


def normalize_hex_color(value):
    color = (value or "").strip()
    if (
        len(color) == 7
        and color.startswith("#")
        and all(character in "0123456789abcdefABCDEF" for character in color[1:])
    ):
        return color.upper()
    raise ValueError("Task type color must be a hex value like #29543C.")


def normalize_ical_url(value):
    candidate = (value or "").strip()
    if not candidate:
        return ""

    parsed = urlparse(candidate)
    if parsed.scheme == "webcal":
        parsed = parsed._replace(scheme="https")
        candidate = parsed.geturl()
    elif parsed.scheme not in {"http", "https"}:
        raise ValueError("iCal URL must start with https://, http://, or webcal://")

    parsed = urlparse(candidate)
    if not parsed.netloc:
        raise ValueError("iCal URL must include a valid host.")
    return candidate


def normalize_ical_urls(values):
    if values is None:
        return []
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list):
        raise ValueError("iCal feeds must be a list.")

    normalized = []
    seen = set()
    for value in values:
        url = normalize_ical_url(value)
        if not url:
            continue
        key = url.casefold()
        if key in seen:
            continue
        seen.add(key)
        normalized.append(url)
    return normalized


def normalize_comment_liked_by(values):
    if values is None:
        return []
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list):
        raise ValueError("Comment likes must be a list.")

    normalized = []
    seen = set()
    for value in values:
        liker = str(value or "").strip().lower()
        if not liker or liker in seen:
            continue
        seen.add(liker)
        normalized.append(liker)
    return normalized


def normalize_comment_image_data(value):
    image_data = str(value or "").strip()
    if not image_data:
        return ""

    allowed_prefixes = (
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/jpg;base64,",
        "data:image/gif;base64,",
        "data:image/webp;base64,",
    )
    if not image_data.startswith(allowed_prefixes):
        raise ValueError("Comment images must be PNG, JPG, GIF, or WebP files.")
    if len(image_data) > 14_000_000:
        raise ValueError("Comment images must be smaller than 10 MiB.")
    return image_data


def normalize_task_comment_payload(comment, fallback_author="Team"):
    if not isinstance(comment, dict):
        raise ValueError("Each comment must be an object.")

    body = str(comment.get("body", "")).strip()
    image_data = normalize_comment_image_data(comment.get("image_data"))
    if not body and not image_data:
        return None

    author = str(comment.get("author", fallback_author)).strip() or fallback_author
    image_name = str(comment.get("image_name", "")).strip()[:255]
    liked_by = normalize_comment_liked_by(comment.get("liked_by", []))
    created_at = str(comment.get("created_at", "")).strip() or now_iso()
    try:
        datetime.fromisoformat(created_at)
    except ValueError:
        created_at = now_iso()

    return {
        "author": author,
        "body": body,
        "image_name": image_name,
        "image_data": image_data,
        "liked_by": liked_by,
        "created_at": created_at,
    }


def serialize_task_comment(row):
    comment = row_to_dict(row)
    if not comment:
        return None

    try:
        comment["liked_by"] = normalize_comment_liked_by(json.loads(comment.get("liked_by") or "[]"))
    except (TypeError, ValueError, json.JSONDecodeError):
        comment["liked_by"] = []
    comment["like_count"] = len(comment["liked_by"])
    comment["image_name"] = comment.get("image_name") or ""
    comment["image_data"] = comment.get("image_data") or ""
    return comment


def normalize_kanban_columns(raw_columns):
    if not isinstance(raw_columns, list):
        raise ValueError("Kanban columns must be a list.")

    cleaned = []
    seen = set()
    for index, item in enumerate(raw_columns):
        if not isinstance(item, dict):
            raise ValueError("Each Kanban column must be an object.")

        name = str(item.get("name", "")).strip()
        original_name = str(item.get("original_name", "")).strip()
        if not name:
            continue

        key = name.casefold()
        if key in seen:
            raise ValueError("Kanban column names must be unique.")
        seen.add(key)
        cleaned.append(
            {
                "name": name,
                "done": bool(item.get("done")),
                "original_name": original_name,
                "position": index,
            }
        )

    if not cleaned:
        raise ValueError("Add at least one Kanban column.")
    return cleaned


def serialize_kanban_columns(columns):
    return [{"name": column["name"], "done": bool(column.get("done"))} for column in columns]


def ensure_app_settings(conn):
    settings = default_settings()
    columns_json = json.dumps(settings["kanban_columns"])
    urls_json = json.dumps(settings["ical_urls"])
    if USE_POSTGRES:
        conn.execute(
            """
            INSERT INTO app_settings (id, ical_url, kanban_columns, updated_at)
            VALUES (1, ?, ?, ?)
            ON CONFLICT (id) DO NOTHING
            """,
            (urls_json, columns_json, now_iso()),
        )
        return

    conn.execute(
        "INSERT OR IGNORE INTO app_settings (id, ical_url, kanban_columns, updated_at) VALUES (1, ?, ?, ?)",
        (urls_json, columns_json, now_iso()),
    )


def fetch_settings(conn):
    ensure_app_settings(conn)
    row = conn.execute("SELECT ical_url, kanban_columns FROM app_settings WHERE id = 1").fetchone()
    settings = default_settings()
    if not row:
        return settings

    raw_ical = (row["ical_url"] or "").strip()
    if raw_ical:
        try:
            parsed_ical = json.loads(raw_ical)
            settings["ical_urls"] = normalize_ical_urls(parsed_ical)
        except (ValueError, TypeError, json.JSONDecodeError):
            settings["ical_urls"] = normalize_ical_urls([raw_ical])

    try:
        parsed_columns = json.loads(row["kanban_columns"] or "[]")
        settings["kanban_columns"] = serialize_kanban_columns(normalize_kanban_columns(parsed_columns))
    except (ValueError, TypeError, json.JSONDecodeError):
        settings["kanban_columns"] = default_settings()["kanban_columns"]
    return settings


def rename_task_statuses(conn, rename_pairs):
    temporary_pairs = []
    for index, (original_name, new_name) in enumerate(rename_pairs):
        temporary_name = f"__LGCY_STATUS_TMP_{index}_{int(datetime.utcnow().timestamp())}__"
        conn.execute("UPDATE tasks SET status = ? WHERE status = ?", (temporary_name, original_name))
        temporary_pairs.append((temporary_name, new_name))

    for temporary_name, new_name in temporary_pairs:
        conn.execute("UPDATE tasks SET status = ? WHERE status = ?", (new_name, temporary_name))


def upsert_settings(conn, payload):
    cleaned_columns = normalize_kanban_columns(payload.get("kanban_columns", []))
    settings = {
        "ical_urls": normalize_ical_urls(payload.get("ical_urls", [])),
        "kanban_columns": serialize_kanban_columns(cleaned_columns),
    }

    rename_pairs = []
    for column in cleaned_columns:
        original_name = column.get("original_name")
        new_name = column["name"]
        if original_name and original_name != new_name:
            rename_pairs.append((original_name, new_name))

    if rename_pairs:
        rename_task_statuses(conn, rename_pairs)

    ensure_app_settings(conn)
    conn.execute(
        "UPDATE app_settings SET ical_url = ?, kanban_columns = ?, updated_at = ? WHERE id = 1",
        (json.dumps(settings["ical_urls"]), json.dumps(settings["kanban_columns"]), now_iso()),
    )
    return settings


def unfold_ical_lines(raw_text):
    unfolded = []
    for line in raw_text.replace("\r\n", "\n").split("\n"):
        if not line:
            continue
        if line.startswith((" ", "\t")) and unfolded:
            unfolded[-1] += line[1:]
            continue
        unfolded.append(line)
    return unfolded


def parse_ical_property(line):
    if ":" not in line:
        return None, {}, ""
    name_part, value = line.split(":", 1)
    parts = name_part.split(";")
    name = parts[0].upper()
    params = {}
    for param in parts[1:]:
        if "=" in param:
            key, param_value = param.split("=", 1)
            params[key.upper()] = param_value
    return name, params, value.strip()


def parse_ical_datetime(value, params):
    if not value:
        return None, False

    if params.get("VALUE") == "DATE" or ("T" not in value and len(value) == 8):
        return datetime.strptime(value[:8], "%Y%m%d").date().isoformat(), True

    formats = []
    if value.endswith("Z"):
        formats.append(("%Y%m%dT%H%M%SZ", timezone.utc))
    elif len(value) > 15 and value[15] in "+-":
        formats.append(("%Y%m%dT%H%M%S%z", None))
        formats.append(("%Y%m%dT%H%M%z", None))
    else:
        formats.append(("%Y%m%dT%H%M%S", None))
        formats.append(("%Y%m%dT%H%M", None))

    for pattern, forced_tz in formats:
        try:
            parsed = datetime.strptime(value, pattern)
            if forced_tz is not None:
                parsed = parsed.replace(tzinfo=forced_tz)
            return parsed.isoformat(), False
        except ValueError:
            continue
    return None, False


def calendar_value_to_date(value):
    if not value:
        return None
    return date.fromisoformat(str(value)[:10])


def parse_ical_events(raw_text):
    events = []
    current = None

    for line in unfold_ical_lines(raw_text):
        if line == "BEGIN:VEVENT":
            current = {}
            continue
        if line == "END:VEVENT":
            if current and current.get("dtstart"):
                start_value, start_all_day = parse_ical_datetime(*current["dtstart"])
                end_value = None
                end_all_day = False
                if current.get("dtend"):
                    end_value, end_all_day = parse_ical_datetime(*current["dtend"])

                if start_value:
                    all_day = start_all_day or end_all_day
                    if all_day:
                        start_day = calendar_value_to_date(start_value)
                        end_day = calendar_value_to_date(end_value) if end_value else start_day
                        if end_value and end_day:
                            end_day -= timedelta(days=1)
                        if end_day is None or end_day < start_day:
                            end_day = start_day
                        scheduled_start = start_day.isoformat()
                        scheduled_end = end_day.isoformat()
                    else:
                        scheduled_start = start_value
                        scheduled_end = end_value or start_value

                    events.append(
                        {
                            "id": current.get("uid") or f"event-{len(events) + 1}",
                            "title": current.get("summary") or "Calendar Event",
                            "scheduled_start": scheduled_start,
                            "scheduled_end": scheduled_end,
                            "all_day": all_day,
                            "location": current.get("location", ""),
                            "source": "External calendar",
                        }
                    )
            current = None
            continue

        if current is None:
            continue

        name, params, value = parse_ical_property(line)
        if name == "SUMMARY":
            current["summary"] = value
        elif name == "UID":
            current["uid"] = value
        elif name == "LOCATION":
            current["location"] = value
        elif name == "DTSTART":
            current["dtstart"] = (value, params)
        elif name == "DTEND":
            current["dtend"] = (value, params)

    events.sort(key=lambda event: (event["scheduled_start"], event["title"].lower()))
    return events


def event_overlaps_date_range(event, start_day, end_day):
    event_start = calendar_value_to_date(event.get("scheduled_start"))
    event_end = calendar_value_to_date(event.get("scheduled_end") or event.get("scheduled_start"))
    if not event_start:
        return False
    if not event_end:
        event_end = event_start
    return event_end >= start_day and event_start <= end_day


def fetch_external_calendar_events(settings):
    ical_urls = normalize_ical_urls(settings.get("ical_urls", []))
    if not ical_urls:
        return [], ""

    current_time = datetime.utcnow()
    range_start = date.today() - timedelta(days=ICAL_LOOKBACK_DAYS)
    range_end = date.today() + timedelta(days=ICAL_LOOKAHEAD_DAYS)
    all_events = []
    errors = []

    for ical_url in ical_urls:
        cache_entry = ICAL_CACHE.get(ical_url)
        source_label = urlparse(ical_url).netloc or "External calendar"

        if cache_entry and (current_time - cache_entry["fetched_at"]).total_seconds() < ICAL_CACHE_TTL_SECONDS:
            all_events.extend(
                event
                for event in cache_entry["events"]
                if event_overlaps_date_range(event, range_start, range_end)
            )
            if cache_entry.get("error"):
                errors.append(cache_entry["error"])
            continue

        try:
            raw_text = fetch_text(ical_url)
            events = parse_ical_events(raw_text)
            for event in events:
                event["id"] = f"{source_label}::{event['id']}"
                event["source"] = source_label
            ICAL_CACHE[ical_url] = {"events": events, "fetched_at": current_time, "error": ""}
            all_events.extend(
                event
                for event in events
                if event_overlaps_date_range(event, range_start, range_end)
            )
        except Exception as error:
            error_message = f"Could not sync {source_label}: {error}"
            fallback_events = []
            if cache_entry:
                fallback_events = [
                    event
                    for event in cache_entry["events"]
                    if event_overlaps_date_range(event, range_start, range_end)
                ]
            ICAL_CACHE[ical_url] = {
                "events": cache_entry["events"] if cache_entry else [],
                "fetched_at": current_time,
                "error": error_message,
            }
            all_events.extend(fallback_events)
            errors.append(error_message)

    all_events.sort(key=lambda event: (event["scheduled_start"], event["title"].lower()))
    return all_events, " | ".join(errors)


def initialize_database():
    with closing(get_connection()) as conn:
        conn.executescript(get_schema())
        migrate_database(conn)
        ensure_app_settings(conn)
        count = row_value(
            conn.execute("SELECT COUNT(*) AS project_count FROM projects").fetchone(),
            "project_count",
        )
        if count:
            conn.commit()
            return

        for project in SEED_PROJECTS:
            project_id = insert_row(
                conn,
                "INSERT INTO projects (name, description, notes, start_date, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    project["name"],
                    project["description"],
                    project["notes"],
                    project["start_date"],
                    project["due_date"],
                    project["status"],
                    now_iso(),
                    now_iso(),
                ),
            )

            for document in project["documents"]:
                conn.execute(
                    "INSERT INTO project_documents (project_id, label, url) VALUES (?, ?, ?)",
                    (project_id, document["label"], document["url"]),
                )

            task_ids = []
            for task in project["tasks"]:
                task_type_id = get_or_create_task_type(conn, task.get("task_type"))
                task_id = insert_row(
                    conn,
                    "INSERT INTO tasks (project_id, title, description, status, task_type_id, scheduled_start, scheduled_end, recurrence_frequency, recurrence_until, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        project_id,
                        task["title"],
                        task["description"],
                        task["status"],
                        task_type_id,
                        task["scheduled_start"],
                        task["scheduled_end"],
                        task.get("recurrence_frequency", ""),
                        task.get("recurrence_until"),
                        task["notes"],
                        now_iso(),
                        now_iso(),
                    ),
                )
                task_ids.append(task_id)
                for comment in task["comments"]:
                    conn.execute(
                        "INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?, ?, ?, ?)",
                        (task_id, "Team", comment, now_iso()),
                    )

            if len(task_ids) >= 2:
                for left, right in zip(task_ids, task_ids[1:]):
                    insert_task_link(conn, left, right)
                    insert_task_link(conn, right, left)

        conn.commit()


def row_to_dict(row):
    return dict(row) if row else None


def rebuild_sqlite_tasks_table(conn):
    task_rows = [row_to_dict(row) for row in conn.execute("SELECT * FROM tasks ORDER BY id").fetchall()]
    link_rows = [row_to_dict(row) for row in conn.execute("SELECT * FROM task_links ORDER BY task_id, linked_task_id").fetchall()]
    comment_rows = [row_to_dict(row) for row in conn.execute("SELECT * FROM task_comments ORDER BY id").fetchall()]

    conn.execute("PRAGMA foreign_keys = OFF")
    conn.execute("DROP TABLE task_links")
    conn.execute("DROP TABLE task_comments")
    conn.execute("ALTER TABLE tasks RENAME TO tasks_old")
    conn.execute(
        """
        CREATE TABLE tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'TODO',
            task_type_id INTEGER,
            scheduled_start TEXT,
            scheduled_end TEXT,
            recurrence_frequency TEXT DEFAULT '',
            recurrence_until TEXT,
            notes TEXT DEFAULT '',
            visible_on_calendar INTEGER NOT NULL DEFAULT 1,
            parent_task_id INTEGER,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
            FOREIGN KEY (task_type_id) REFERENCES task_types(id) ON DELETE SET NULL,
            FOREIGN KEY (parent_task_id) REFERENCES tasks(id) ON DELETE SET NULL
        )
        """
    )
    for task in task_rows:
        conn.execute(
            """
            INSERT INTO tasks (id, project_id, title, description, status, task_type_id, scheduled_start, scheduled_end, recurrence_frequency, recurrence_until, notes, visible_on_calendar, parent_task_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                task["id"],
                task["project_id"],
                task["title"],
                task.get("description", ""),
                task["status"],
                task.get("task_type_id"),
                task.get("scheduled_start"),
                task.get("scheduled_end"),
                task.get("recurrence_frequency", ""),
                task.get("recurrence_until"),
                task.get("notes", ""),
                1 if task.get("visible_on_calendar", 1) else 0,
                task.get("parent_task_id"),
                task["created_at"],
                task["updated_at"],
            ),
        )
    conn.execute("DROP TABLE tasks_old")
    conn.execute(
        """
        CREATE TABLE task_links (
            task_id INTEGER NOT NULL,
            linked_task_id INTEGER NOT NULL,
            PRIMARY KEY (task_id, linked_task_id),
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            FOREIGN KEY (linked_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
            CHECK (task_id <> linked_task_id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE task_comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            author TEXT DEFAULT 'Team',
            body TEXT NOT NULL,
            image_name TEXT DEFAULT '',
            image_data TEXT DEFAULT '',
            liked_by TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        )
        """
    )
    for link in link_rows:
        conn.execute(
            "INSERT INTO task_links (task_id, linked_task_id) VALUES (?, ?)",
            (link["task_id"], link["linked_task_id"]),
        )
    for comment in comment_rows:
        conn.execute(
            "INSERT INTO task_comments (id, task_id, author, body, image_name, image_data, liked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                comment["id"],
                comment["task_id"],
                comment.get("author", "Team"),
                comment.get("body", ""),
                comment.get("image_name", ""),
                comment.get("image_data", ""),
                comment.get("liked_by", "[]"),
                comment["created_at"],
            ),
        )
    conn.execute("PRAGMA foreign_keys = ON")


def migrate_postgres_task_status_constraint(conn):
    rows = conn.execute(
        """
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'tasks'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%'
        """
    ).fetchall()
    for row in rows:
        conn.execute(f'ALTER TABLE tasks DROP CONSTRAINT IF EXISTS "{row["conname"]}"')


def migrate_database(conn):
    if USE_POSTGRES:
        migrate_postgres_task_status_constraint(conn)
        conn.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS recurrence_frequency TEXT DEFAULT ''")
        conn.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS recurrence_until TEXT")
        conn.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS visible_on_calendar BOOLEAN NOT NULL DEFAULT TRUE")
        conn.execute("ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS image_name TEXT DEFAULT ''")
        conn.execute("ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS image_data TEXT DEFAULT ''")
        conn.execute("ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS liked_by TEXT NOT NULL DEFAULT '[]'")
        return

    task_columns = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()}
    if "task_type_id" not in task_columns:
        conn.execute("ALTER TABLE tasks ADD COLUMN task_type_id INTEGER REFERENCES task_types(id) ON DELETE SET NULL")
    if "recurrence_frequency" not in task_columns:
        conn.execute("ALTER TABLE tasks ADD COLUMN recurrence_frequency TEXT DEFAULT ''")
    if "recurrence_until" not in task_columns:
        conn.execute("ALTER TABLE tasks ADD COLUMN recurrence_until TEXT")
    if "visible_on_calendar" not in task_columns:
        conn.execute("ALTER TABLE tasks ADD COLUMN visible_on_calendar INTEGER NOT NULL DEFAULT 1")

    comment_columns = {row["name"] for row in conn.execute("PRAGMA table_info(task_comments)").fetchall()}
    if "image_name" not in comment_columns:
        conn.execute("ALTER TABLE task_comments ADD COLUMN image_name TEXT DEFAULT ''")
    if "image_data" not in comment_columns:
        conn.execute("ALTER TABLE task_comments ADD COLUMN image_data TEXT DEFAULT ''")
    if "liked_by" not in comment_columns:
        conn.execute("ALTER TABLE task_comments ADD COLUMN liked_by TEXT NOT NULL DEFAULT '[]'")

    task_sql_row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'"
    ).fetchone()
    task_sql = task_sql_row["sql"] if task_sql_row else ""
    if "CHECK (status IN (" in task_sql:
        rebuild_sqlite_tasks_table(conn)


def get_or_create_task_type(conn, task_type_payload):
    if not task_type_payload:
        return None

    type_id = task_type_payload.get("id")
    color = normalize_hex_color(task_type_payload.get("color", "#29543C"))
    if type_id:
        row = conn.execute("SELECT id FROM task_types WHERE id = ?", (type_id,)).fetchone()
        if row:
            conn.execute("UPDATE task_types SET color = ? WHERE id = ?", (color, row["id"]))
            return row["id"]

    name = task_type_payload.get("name", "").strip()
    if not name:
        return None

    row = conn.execute("SELECT id FROM task_types WHERE lower(name) = lower(?)", (name,)).fetchone()
    if row:
        conn.execute("UPDATE task_types SET color = ? WHERE id = ?", (color, row["id"]))
        return row["id"]

    return insert_row(
        conn,
        "INSERT INTO task_types (name, color, created_at) VALUES (?, ?, ?)",
        (name, color, now_iso()),
    )


def fetch_all_projects(conn):
    project_rows = conn.execute(
        "SELECT * FROM projects ORDER BY COALESCE(due_date, '9999-12-31'), name"
    ).fetchall()
    task_type_rows = conn.execute(
        "SELECT * FROM task_types ORDER BY lower(name), id"
    ).fetchall()
    task_rows = conn.execute(
        """
        SELECT tasks.*, projects.name AS project_name, task_types.name AS task_type_name, task_types.color AS task_type_color
        FROM tasks
        JOIN projects ON projects.id = tasks.project_id
        LEFT JOIN task_types ON task_types.id = tasks.task_type_id
        ORDER BY COALESCE(tasks.scheduled_start, '9999-12-31T23:59'), tasks.id
        """
    ).fetchall()
    comments = conn.execute(
        "SELECT * FROM task_comments ORDER BY created_at ASC, id ASC"
    ).fetchall()
    documents = conn.execute(
        "SELECT * FROM project_documents ORDER BY project_id, id"
    ).fetchall()
    links = conn.execute(
        "SELECT * FROM task_links ORDER BY task_id, linked_task_id"
    ).fetchall()

    comments_by_task = {}
    for row in comments:
        comments_by_task.setdefault(row["task_id"], []).append(serialize_task_comment(row))

    links_by_task = {}
    for row in links:
        links_by_task.setdefault(row["task_id"], []).append(row["linked_task_id"])

    tasks_by_project = {}
    for row in task_rows:
        task = row_to_dict(row)
        task["task_type"] = (
            {
                "id": row["task_type_id"],
                "name": row["task_type_name"],
                "color": row["task_type_color"],
            }
            if row["task_type_id"]
            else None
        )
        task["comments"] = comments_by_task.get(row["id"], [])
        task["linked_task_ids"] = links_by_task.get(row["id"], [])
        task["visible_on_calendar"] = bool(row_value(row, "visible_on_calendar"))
        tasks_by_project.setdefault(row["project_id"], []).append(task)

    documents_by_project = {}
    for row in documents:
        documents_by_project.setdefault(row["project_id"], []).append(row_to_dict(row))

    projects = []
    for row in project_rows:
        project = row_to_dict(row)
        project["documents"] = documents_by_project.get(row["id"], [])
        project["tasks"] = tasks_by_project.get(row["id"], [])
        projects.append(project)

    settings = fetch_settings(conn)
    calendar_events, calendar_feed_error = fetch_external_calendar_events(settings)
    return {
        "projects": projects,
        "task_types": [row_to_dict(row) for row in task_type_rows],
        "settings": settings,
        "calendar_events": calendar_events,
        "calendar_feed_error": calendar_feed_error,
    }


def upsert_project(conn, payload, project_id=None):
    fields = (
        payload.get("name", "").strip(),
        payload.get("description", "").strip(),
        payload.get("notes", "").strip(),
        payload.get("start_date") or None,
        payload.get("due_date") or None,
        payload.get("status", "Active").strip() or "Active",
        now_iso(),
    )
    if not fields[0]:
        raise ValueError("Project name is required.")

    if project_id is None:
        project_id = insert_row(
            conn,
            "INSERT INTO projects (name, description, notes, start_date, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            fields + (now_iso(),),
        )
    else:
        conn.execute(
            """
            UPDATE projects
            SET name = ?, description = ?, notes = ?, start_date = ?, due_date = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            fields + (project_id,),
        )
        conn.execute("DELETE FROM project_documents WHERE project_id = ?", (project_id,))

    for document in payload.get("documents", []):
        label = document.get("label", "").strip()
        url = document.get("url", "").strip()
        if label and url:
            conn.execute(
                "INSERT INTO project_documents (project_id, label, url) VALUES (?, ?, ?)",
                (project_id, label, url),
            )
    return project_id


def upsert_task(conn, payload, task_id=None):
    title = payload.get("title", "").strip()
    if not title:
        raise ValueError("Task title is required.")

    project_id = payload.get("project_id")
    if not project_id:
        raise ValueError("Task project is required.")

    status = str(payload.get("status", "")).strip() or fetch_settings(conn)["kanban_columns"][0]["name"]
    if len(status) > 80:
        raise ValueError("Task status must be 80 characters or fewer.")

    parent_task_id = payload.get("parent_task_id") or None
    if parent_task_id is not None and parent_task_id == task_id:
        raise ValueError("A task cannot be its own parent.")

    scheduled_start = payload.get("scheduled_start") or None
    scheduled_end = payload.get("scheduled_end") or None
    recurrence_frequency = str(payload.get("recurrence_frequency", "")).strip().upper()
    if recurrence_frequency not in {"", "DAILY", "WEEKLY", "MONTHLY"}:
        raise ValueError("Recurrence must be Daily, Weekly, Monthly, or empty.")

    recurrence_until = payload.get("recurrence_until") or None
    if recurrence_frequency:
        if not scheduled_start:
            raise ValueError("Recurring tasks require a scheduled start.")
        if not recurrence_until:
            raise ValueError("Recurring tasks require a repeat-until value.")
        start_value = datetime.fromisoformat(scheduled_start)
        until_value = datetime.fromisoformat(recurrence_until)
        if until_value < start_value:
            raise ValueError("Repeat-until must be after the scheduled start.")

    task_type_id = get_or_create_task_type(conn, payload.get("task_type"))
    visible_on_calendar = bool(payload.get("visible_on_calendar", True))

    fields = (
        project_id,
        title,
        payload.get("description", "").strip(),
        status,
        task_type_id,
        scheduled_start,
        scheduled_end,
        recurrence_frequency,
        recurrence_until,
        payload.get("notes", "").strip(),
        visible_on_calendar,
        parent_task_id,
        now_iso(),
    )

    if task_id is None:
        task_id = insert_row(
            conn,
            "INSERT INTO tasks (project_id, title, description, status, task_type_id, scheduled_start, scheduled_end, recurrence_frequency, recurrence_until, notes, visible_on_calendar, parent_task_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            fields + (now_iso(),),
        )
    else:
        conn.execute(
            """
            UPDATE tasks
            SET project_id = ?, title = ?, description = ?, status = ?, task_type_id = ?, scheduled_start = ?, scheduled_end = ?,
                recurrence_frequency = ?, recurrence_until = ?, notes = ?, visible_on_calendar = ?, parent_task_id = ?, updated_at = ?
            WHERE id = ?
            """,
            fields + (task_id,),
        )
        conn.execute("DELETE FROM task_links WHERE task_id = ? OR linked_task_id = ?", (task_id, task_id))
        conn.execute("DELETE FROM task_comments WHERE task_id = ?", (task_id,))

    for linked_id in payload.get("linked_task_ids", []):
        if linked_id and linked_id != task_id:
            insert_task_link(conn, task_id, linked_id)
            insert_task_link(conn, linked_id, task_id)

    for comment in payload.get("comments", []):
        comment_payload = normalize_task_comment_payload(comment)
        if comment_payload:
            conn.execute(
                "INSERT INTO task_comments (task_id, author, body, image_name, image_data, liked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    task_id,
                    comment_payload["author"],
                    comment_payload["body"],
                    comment_payload["image_name"],
                    comment_payload["image_data"],
                    json.dumps(comment_payload["liked_by"]),
                    comment_payload["created_at"],
                ),
            )
    return task_id


def ensure_task_exists(conn, task_id):
    row = conn.execute("SELECT id FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        raise ValueError("Task not found.")
    return row["id"]


def update_task_activity(conn, task_id, payload):
    ensure_task_exists(conn, task_id)
    row = conn.execute("SELECT status, notes FROM tasks WHERE id = ?", (task_id,)).fetchone()
    status = str(payload.get("status", row["status"])).strip() or fetch_settings(conn)["kanban_columns"][0]["name"]
    if len(status) > 80:
        raise ValueError("Task status must be 80 characters or fewer.")
    notes = str(payload.get("notes", row["notes"] or "")).strip()
    conn.execute(
        "UPDATE tasks SET status = ?, notes = ?, updated_at = ? WHERE id = ?",
        (status, notes, now_iso(), task_id),
    )
    return task_id


def add_task_comment(conn, task_id, payload, current_user):
    ensure_task_exists(conn, task_id)
    author = current_user.get("name") or current_user.get("email") or "Team"
    comment = normalize_task_comment_payload(payload, author)
    if not comment:
        raise ValueError("Add a comment message or an image before posting.")
    comment_id = insert_row(
        conn,
        "INSERT INTO task_comments (task_id, author, body, image_name, image_data, liked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            task_id,
            comment["author"],
            comment["body"],
            comment["image_name"],
            comment["image_data"],
            json.dumps(comment["liked_by"]),
            comment["created_at"],
        ),
    )
    return comment_id


def delete_task_comment(conn, comment_id):
    row = conn.execute("SELECT task_id FROM task_comments WHERE id = ?", (comment_id,)).fetchone()
    if not row:
        raise ValueError("Comment not found.")
    conn.execute("DELETE FROM task_comments WHERE id = ?", (comment_id,))
    return row["task_id"]


def toggle_task_comment_like(conn, comment_id, current_user):
    row = conn.execute("SELECT task_id, liked_by FROM task_comments WHERE id = ?", (comment_id,)).fetchone()
    if not row:
        raise ValueError("Comment not found.")

    liker = (current_user.get("email") or "").strip().lower()
    if not liker:
        raise ValueError("A valid user email is required to like comments.")

    try:
        liked_by = normalize_comment_liked_by(json.loads(row["liked_by"] or "[]"))
    except (TypeError, ValueError, json.JSONDecodeError):
        liked_by = []

    if liker in liked_by:
        liked_by = [value for value in liked_by if value != liker]
        liked = False
    else:
        liked_by.append(liker)
        liked_by = normalize_comment_liked_by(liked_by)
        liked = True

    conn.execute("UPDATE task_comments SET liked_by = ? WHERE id = ?", (json.dumps(liked_by), comment_id))
    return {"task_id": row["task_id"], "liked": liked, "like_count": len(liked_by)}


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        self.extra_headers = []
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/login":
            self.serve_login_page()
            return

        if parsed.path == "/auth/google":
            self.start_google_oauth()
            return

        if parsed.path == "/auth/callback":
            self.handle_google_callback(parsed)
            return

        if parsed.path == "/logout":
            self.clear_cookie(SESSION_COOKIE)
            self.redirect("/login")
            return

        if parsed.path == "/api/me":
            user = self.require_user(api=True)
            if not user:
                return
            self.send_json({"user": user})
            return

        if parsed.path == "/api/dashboard":
            if not self.require_user(api=True):
                return
            with closing(get_connection()) as conn:
                self.send_json(fetch_all_projects(conn))
            return

        if parsed.path == "/api/settings":
            if not self.require_user(api=True):
                return
            with closing(get_connection()) as conn:
                settings = fetch_settings(conn)
                _, calendar_feed_error = fetch_external_calendar_events(settings)
                self.send_json({"settings": settings, "calendar_feed_error": calendar_feed_error})
            return

        if parsed.path == "/api/project":
            if not self.require_user(api=True):
                return
            params = parse_qs(parsed.query)
            project_id = params.get("id", [None])[0]
            if not project_id:
                self.send_error(HTTPStatus.BAD_REQUEST, "Missing project id")
                return
            with closing(get_connection()) as conn:
                row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
                if not row:
                    self.send_error(HTTPStatus.NOT_FOUND, "Project not found")
                    return
                self.send_json(row_to_dict(row))
            return

        if parsed.path in {"/", "/index.html"}:
            if not self.require_user():
                return
            self.path = "/index.html"
        elif parsed.path in {"/styles.css", "/app.js"}:
            pass
        elif parsed.path.startswith("/api/"):
            if not self.require_user(api=True):
                return
        else:
            if not self.require_user():
                return
        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/projects":
            if not self.require_user(api=True):
                return
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    project_id = upsert_project(conn, payload)
                    conn.commit()
                    self.send_json({"ok": True, "project_id": project_id}, HTTPStatus.CREATED)
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/api/tasks":
            if not self.require_user(api=True):
                return
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    task_id = upsert_task(conn, payload)
                    conn.commit()
                    self.send_json({"ok": True, "task_id": task_id}, HTTPStatus.CREATED)
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/tasks/") and parsed.path.endswith("/comments"):
            user = self.require_user(api=True)
            if not user:
                return
            task_id = parsed.path.split("/")[3]
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    comment_id = add_task_comment(conn, int(task_id), payload, user)
                    conn.commit()
                    self.send_json({"ok": True, "comment_id": comment_id}, HTTPStatus.CREATED)
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/comments/") and parsed.path.endswith("/like"):
            user = self.require_user(api=True)
            if not user:
                return
            comment_id = parsed.path.split("/")[3]
            try:
                with closing(get_connection()) as conn:
                    result = toggle_task_comment_like(conn, int(comment_id), user)
                    conn.commit()
                    self.send_json({"ok": True, **result})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_PUT(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/settings":
            if not self.require_user(api=True):
                return
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    settings = upsert_settings(conn, payload)
                    conn.commit()
                    self.send_json({"ok": True, "settings": settings})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/projects/"):
            if not self.require_user(api=True):
                return
            project_id = parsed.path.rsplit("/", 1)[-1]
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    upsert_project(conn, payload, int(project_id))
                    conn.commit()
                    self.send_json({"ok": True, "project_id": int(project_id)})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/tasks/") and parsed.path.endswith("/activity"):
            if not self.require_user(api=True):
                return
            task_id = parsed.path.split("/")[3]
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    update_task_activity(conn, int(task_id), payload)
                    conn.commit()
                    self.send_json({"ok": True, "task_id": int(task_id)})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/tasks/"):
            if not self.require_user(api=True):
                return
            task_id = parsed.path.rsplit("/", 1)[-1]
            payload = self.read_json()
            try:
                with closing(get_connection()) as conn:
                    upsert_task(conn, payload, int(task_id))
                    conn.commit()
                    self.send_json({"ok": True, "task_id": int(task_id)})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/projects/"):
            if not self.require_user(api=True):
                return
            project_id = parsed.path.rsplit("/", 1)[-1]
            with closing(get_connection()) as conn:
                conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
                conn.commit()
            self.send_json({"ok": True})
            return

        if parsed.path.startswith("/api/comments/"):
            if not self.require_user(api=True):
                return
            comment_id = parsed.path.rsplit("/", 1)[-1]
            try:
                with closing(get_connection()) as conn:
                    task_id = delete_task_comment(conn, int(comment_id))
                    conn.commit()
                self.send_json({"ok": True, "task_id": task_id})
            except ValueError as error:
                self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
            return

        if parsed.path.startswith("/api/tasks/"):
            if not self.require_user(api=True):
                return
            task_id = parsed.path.rsplit("/", 1)[-1]
            with closing(get_connection()) as conn:
                conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
                conn.commit()
            self.send_json({"ok": True})
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def read_json(self):
        content_length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(content_length) if content_length else b"{}"
        return json.loads(raw.decode("utf-8"))

    def send_json(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, default=json_default).encode("utf-8")
        self.send_response(status)
        for key, value in self.extra_headers:
            self.send_header(key, value)
        self.extra_headers.clear()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_html(self, html, status=HTTPStatus.OK):
        body = html.encode("utf-8")
        self.send_response(status)
        for key, value in self.extra_headers:
            self.send_header(key, value)
        self.extra_headers.clear()
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, location):
        self.send_response(HTTPStatus.FOUND)
        for key, value in self.extra_headers:
            self.send_header(key, value)
        self.extra_headers.clear()
        self.send_header("Location", location)
        self.end_headers()

    def get_cookie(self, name):
        cookie_header = self.headers.get("Cookie", "")
        for part in cookie_header.split(";"):
            if "=" not in part:
                continue
            key, value = part.strip().split("=", 1)
            if key == name:
                return value
        return None

    def set_cookie(self, name, value, *, max_age=None):
        cookie = f"{name}={value}; Path=/; HttpOnly; SameSite=Lax"
        if BASE_URL.startswith("https://"):
            cookie += "; Secure"
        if max_age is not None:
            cookie += f"; Max-Age={max_age}"
        self.extra_headers.append(("Set-Cookie", cookie))

    def clear_cookie(self, name):
        self.set_cookie(name, "deleted", max_age=0)

    def current_user(self):
        payload = decode_token(self.get_cookie(SESSION_COOKIE))
        if not payload:
            return None
        email = (payload.get("email") or "").lower()
        if not is_allowed_email(email):
            return None
        return {
            "email": email,
            "name": payload.get("name") or email,
            "picture": payload.get("picture", ""),
        }

    def require_user(self, api=False):
        user = self.current_user()
        if user:
            return user
        if api:
            self.send_json({"error": "Authentication required."}, HTTPStatus.UNAUTHORIZED)
        else:
            self.redirect("/login")
        return None

    def serve_login_page(self, message="", status=HTTPStatus.OK):
        user = self.current_user()
        if user:
            self.redirect("/")
            return
        message_block = f'<p class="auth-message">{escape(message)}</p>' if message else ""
        config_note = ""
        if not oauth_enabled():
            config_note = (
                '<p class="muted">Google OAuth is not configured yet. Set '
                '<code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, '
                '<code>BASE_URL</code>, and <code>SESSION_SECRET</code>.</p>'
            )
        self.send_html(LOGIN_PAGE.format(message=message_block, config_note=config_note), status=status)

    def start_google_oauth(self):
        if not oauth_enabled():
            self.serve_login_page("Google OAuth is not configured on this server.", HTTPStatus.SERVICE_UNAVAILABLE)
            return
        state = secrets.token_urlsafe(24)
        self.set_cookie(STATE_COOKIE, encode_token({"state": state}), max_age=600)
        query = urlencode(
            {
                "client_id": GOOGLE_CLIENT_ID,
                "redirect_uri": callback_url(),
                "response_type": "code",
                "scope": "openid email profile",
                "access_type": "offline",
                "prompt": "select_account",
                "state": state,
            }
        )
        self.redirect(f"{GOOGLE_AUTH_URL}?{query}")

    def handle_google_callback(self, parsed):
        if not oauth_enabled():
            self.serve_login_page("Google OAuth is not configured on this server.", HTTPStatus.SERVICE_UNAVAILABLE)
            return

        params = parse_qs(parsed.query)
        if params.get("error"):
            self.serve_login_page(f"Google sign-in failed: {params['error'][0]}", HTTPStatus.UNAUTHORIZED)
            return

        code = params.get("code", [None])[0]
        state = params.get("state", [None])[0]
        state_cookie = decode_token(self.get_cookie(STATE_COOKIE))
        self.clear_cookie(STATE_COOKIE)
        if not code or not state or not state_cookie or state_cookie.get("state") != state:
            self.serve_login_page("Invalid OAuth state. Please try signing in again.", HTTPStatus.UNAUTHORIZED)
            return

        try:
            token_payload = fetch_json(
                GOOGLE_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": GOOGLE_CLIENT_ID,
                    "client_secret": GOOGLE_CLIENT_SECRET,
                    "redirect_uri": callback_url(),
                    "grant_type": "authorization_code",
                },
            )
            userinfo = fetch_json(
                GOOGLE_USERINFO_URL,
                headers={"Authorization": f"Bearer {token_payload['access_token']}"},
            )
        except (HTTPError, URLError, KeyError, TimeoutError) as error:
            self.serve_login_page(f"Google sign-in could not be completed: {error}", HTTPStatus.BAD_GATEWAY)
            return

        email = (userinfo.get("email") or "").lower()
        if not is_allowed_email(email):
            self.serve_login_page("This Google account is not authorized for this dashboard.", HTTPStatus.FORBIDDEN)
            return

        self.set_cookie(
            SESSION_COOKIE,
            encode_token(
                {
                    "email": email,
                    "name": userinfo.get("name") or email,
                    "picture": userinfo.get("picture", ""),
                }
            ),
            max_age=60 * 60 * 12,
        )
        self.redirect("/")

    def log_message(self, format, *args):
        return


def run():
    initialize_database()
    server = ThreadingHTTPServer((HOST, PORT), DashboardHandler)
    print(f"Project Dashboard running at http://{HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    run()
