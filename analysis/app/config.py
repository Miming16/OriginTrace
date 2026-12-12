import os


_REJECTED_JWT_SECRETS = {
    "development-only-secret",
    "replace-this-development-secret",
    "replace-with-a-development-secret",
    "secret",
    "changeme",
}
JWT_SECRET = os.getenv("JWT_SECRET", "").strip()
if len(JWT_SECRET) < 16 or JWT_SECRET in _REJECTED_JWT_SECRETS:
    raise RuntimeError(
        "JWT_SECRET must be set to a non-default value at least 16 characters long."
    )

DATABASE_URL = os.getenv("DATABASE_URL", "")
SESSION_COOKIE_NAME = "origintrace_session"
FRONTEND_ORIGIN = os.getenv("FRONTEND_ORIGIN", "http://localhost:5173")
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", str(25 * 1024 * 1024)))
MAX_SUBMISSION_SNAPSHOT_BYTES = int(os.getenv("MAX_SUBMISSION_SNAPSHOT_BYTES", str(250 * 1024 * 1024)))
MAX_EXPORT_BYTES = int(os.getenv("MAX_EXPORT_BYTES", str(1024 * 1024 * 1024)))
SUBMISSION_STORAGE_DIR = os.getenv("SUBMISSION_STORAGE_DIR", "/var/lib/origintrace/submissions")
SELF_CHECK_LIMIT = int(os.getenv("SELF_CHECK_LIMIT", "3"))
GIT_ALLOWED_HOSTS = tuple(
    host.strip().lower()
    for host in os.getenv("GIT_ALLOWED_HOSTS", "github.com,gitlab.com,bitbucket.org").split(",")
    if host.strip()
)
SUPPORTED_LANGUAGES = {"c", "java", "python", "php"}
LOG_DIR = os.getenv("LOG_DIR", "logs")
DEMO_MODE = os.getenv("DEMO_MODE", "0") == "1"
VISUALIZER_DIR = os.getenv("VISUALIZER_DIR", "visualizer")
