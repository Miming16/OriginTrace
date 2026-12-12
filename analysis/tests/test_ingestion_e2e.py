"""WBS 2.1 / 2.1.1.1 / 2.1.1.3 / 2.2 / 3.5 -- ingestion through the running app.

Drives the FastAPI application itself with fastapi.testclient, against a real
database, so the request/response contract, the auth and validation gates, the
self-check quota and the clone path are exercised end to end rather than at the
function level.

Docker was not available in the verification environment, so the app is mounted
in-process instead of being reached over http://localhost:8100. The
request-handling path is identical; what is not covered is the container, its
healthcheck and its published port. docs/verification/smoke.ps1 covers those
against a real `docker compose up` and is delivered unexecuted.

`raise_server_exceptions=False` is deliberate: two of the cases below make the
service raise an unhandled exception, and the point of the test is to record the
500 a real client would see.
"""

from __future__ import annotations

import inspect
import io
import os
import subprocess
import zipfile
from pathlib import Path

import jwt
import psycopg
import pytest
from fastapi.testclient import TestClient

from app import artifacts, pipeline
from app.config import DATABASE_URL, JWT_SECRET, SELF_CHECK_LIMIT
from app.main import app

pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="DATABASE_URL is not set")

INT64_MAX = 2 ** 63 - 1

# Two functions: small enough that every fingerprint fits in a signed BIGINT, so
# the happy-path tests are deterministic instead of hostage to defect D-02.
SMALL_SOURCE = "\n".join(f"def function_{index}(alpha, bravo):\n    return alpha + bravo\n" for index in range(2))

# Twelve branching functions: large enough that at least one fingerprint exceeds
# a signed BIGINT. Used only to demonstrate D-02.
LARGE_SOURCE = "\n".join(
    f"def function_{index}(alpha, bravo):\n"
    f"    charlie = alpha + bravo\n"
    f"    if charlie > {index}:\n"
    f"        return charlie\n"
    f"    return alpha\n"
    for index in range(12)
)


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


def make_user(role: str) -> str:
    with psycopg.connect(DATABASE_URL) as conn:
        return str(
            conn.execute(
                     """INSERT INTO users (id_number, email, password_hash, role, full_name)
                         VALUES (substr(md5(random()::text), 1, 20), gen_random_uuid() || '@e2e.origintrace.test', 'x', %s, 'E2E Probe')
                   RETURNING id""",
                (role,),
            ).fetchone()[0]
        )


def drop_user(user_id: str) -> None:
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("DELETE FROM users WHERE id = %s", (user_id,))


@pytest.fixture
def student():
    """A student with no submission history, so quota tests start from zero.
    Dropping the user cascades away everything the test created."""
    user_id = make_user("student")
    yield user_id
    drop_user(user_id)


@pytest.fixture
def self_check_subject(student):
    with psycopg.connect(DATABASE_URL) as conn:
        subject_id = str(
            conn.execute(
                """INSERT INTO subjects (instructor_id, subject_code, subject_title, is_published, is_open)
                   VALUES (%s, 'E2E-SC', 'E2E Self Check', true, true)
                   RETURNING id""",
                (student,),
            ).fetchone()[0]
        )
        conn.execute(
            "INSERT INTO enrollments (student_id, subject_id) VALUES (%s, %s)",
            (student, subject_id),
        )
    yield subject_id
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("DELETE FROM subjects WHERE id = %s", (subject_id,))


@pytest.fixture
def instructor():
    user_id = make_user("instructor")
    yield user_id
    drop_user(user_id)


@pytest.fixture
def other_instructor():
    user_id = make_user("instructor")
    yield user_id
    drop_user(user_id)


@pytest.fixture
def assignment_for_export(instructor, student):
    with psycopg.connect(DATABASE_URL) as conn:
        subject_id = str(
            conn.execute(
                """INSERT INTO subjects
                   (instructor_id, subject_code, subject_title, is_published, is_open)
                   VALUES (%s, 'E2E-EXPORT', 'Export Course', true, true)
                   RETURNING id""",
                (instructor,),
            ).fetchone()[0]
        )
        conn.execute(
            "INSERT INTO enrollments (student_id, subject_id) VALUES (%s, %s)",
            (student, subject_id),
        )
        assignment_id = str(
            conn.execute(
                """INSERT INTO assignments (subject_id, title)
                   VALUES (%s, 'Export Assignment')
                   RETURNING id""",
                (subject_id,),
            ).fetchone()[0]
        )
    yield assignment_id, subject_id
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("DELETE FROM subjects WHERE id = %s", (subject_id,))


@pytest.fixture
def administrator():
    user_id = make_user("admin")
    yield user_id
    drop_user(user_id)


def auth(user_id: str, role: str) -> dict:
    token = jwt.encode(
        {"sub": user_id, "role": role, "email": f"{role}@e2e.origintrace.test"},
        JWT_SECRET,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


def upload(name: str, content) -> dict:
    return {"upload": (name, content, "application/octet-stream")}


@pytest.fixture
def allow_local_git_clone(monkeypatch):
    monkeypatch.setattr(pipeline, "validate_clone_url", lambda _url: None)
    original_run = subprocess.run

    def run_with_local_git_protocol(*args, **kwargs):
        command = args[0] if args else kwargs.get("args", [])
        if command[:2] == ["git", "clone"]:
            kwargs["env"] = {
                **os.environ,
                **kwargs.get("env", {}),
                "GIT_ALLOW_PROTOCOL": "https:file",
            }
        return original_run(*args, **kwargs)

    monkeypatch.setattr(pipeline.subprocess, "run", run_with_local_git_protocol)


@pytest.fixture
def git_repository(tmp_path):
    """A real local git repository, cloned over file:// so the clone path is
    exercised without depending on the network."""
    repository = tmp_path / "repository"
    repository.mkdir()
    (repository / "solution.py").write_text(SMALL_SOURCE, encoding="utf-8")
    commands = [
        ["git", "init", "-q", "-b", "main"],
        ["git", "config", "user.email", "probe@origintrace.test"],
        ["git", "config", "user.name", "Ingestion Probe"],
        ["git", "add", "-A"],
        ["git", "commit", "-q", "-m", "Add the initial solution module"],
    ]
    for command in commands:
        subprocess.run(command, cwd=repository, check=True, capture_output=True)
    return f"file://{repository}"


@pytest.fixture
def java_git_repository(tmp_path):
    repository = tmp_path / "java-repository"
    repository.mkdir()
    (repository / "Probe.java").write_text(
        "class Probe { int add(int left, int right) { return left + right; } }\n",
        encoding="utf-8",
    )
    commands = [
        ["git", "init", "-q", "-b", "main"],
        ["git", "config", "user.email", "probe@origintrace.test"],
        ["git", "config", "user.name", "Ingestion Probe"],
        ["git", "add", "-A"],
        ["git", "commit", "-q", "-m", "Add the Java probe"],
    ]
    for command in commands:
        subprocess.run(command, cwd=repository, check=True, capture_output=True)
    return f"file://{repository}"


# --- health and the auth gate -------------------------------------------------

def test_health_endpoint_shape(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "origintrace-analysis"}


def test_analyze_requires_authentication(client):
    response = client.post("/api/analyze", data={"language": "python"}, files=upload("a.py", SMALL_SOURCE))
    assert response.status_code == 401


def test_analyze_forbids_the_admin_role(client, administrator):
    response = client.post(
        "/api/analyze",
        data={"language": "python"},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(administrator, "admin"),
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Instructor or student role required"


# --- 2.1 / 2.2 source selection and validation --------------------------------

def test_exactly_one_source_is_required(client, student, assignment_for_export):
    assignment_id, subject_id = assignment_for_export
    submission_data = {"language": "python", "subject_id": subject_id, "assignment_id": assignment_id}
    neither = client.post("/api/analyze", data=submission_data, headers=auth(student, "student"))
    assert neither.status_code == 400
    assert neither.json()["detail"] == "Provide exactly one repository URL or upload"

    both = client.post(
        "/api/analyze",
        data={**submission_data, "source_url": "https://example.test/repo.git"},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )
    assert both.status_code == 400
    assert both.json()["detail"] == "Provide exactly one repository URL or upload"


def test_an_unsupported_language_is_rejected_before_any_work(client, student, assignment_for_export):
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"language": "javascript", "subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("a.js", "const alpha = 1;"),
        headers=auth(student, "student"),
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Unsupported language: javascript"


def test_only_students_may_create_self_checks(client, instructor):
    response = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true"},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(instructor, "instructor"),
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Instructors cannot submit."


def test_non_allowlisted_repository_is_rejected(client, student, assignment_for_export):
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={
            "language": "python",
            "source_url": "https://example.invalid/does-not-exist.git",
            "subject_id": subject_id,
            "assignment_id": assignment_id,
        },
        headers=auth(student, "student"),
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Repository host is not allowed."


def test_an_upload_over_the_size_limit_is_rejected_with_413(client, student, assignment_for_export, monkeypatch):
    assignment_id, subject_id = assignment_for_export
    monkeypatch.setattr("app.main.MAX_UPLOAD_BYTES", 64)
    response = client.post(
        "/api/analyze",
        data={"language": "python", "subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("big.py", "x" * 5000),
        headers=auth(student, "student"),
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "Upload exceeds size limit"


# --- 2.1 the happy path -------------------------------------------------------

def test_student_git_analysis_returns_only_safe_summary(
    client, student, git_repository, assignment_for_export, allow_local_git_clone,
):
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={
            "language": "python",
            "source_url": git_repository,
            "subject_id": subject_id,
            "assignment_id": assignment_id,
        },
        headers=auth(student, "student"),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"submission_id", "risk_band", "guidance"}
    assert "matches" not in body
    assert "commit_signals" not in body
    assert body["risk_band"] in {"LOW", "MEDIUM", "HIGH"}

    with psycopg.connect(DATABASE_URL) as conn:
        row = conn.execute(
            "SELECT source_type, source_url, language, status FROM submissions WHERE id = %s",
            (body["submission_id"],),
        ).fetchone()
        fingerprints = conn.execute(
            "SELECT count(*) FROM fingerprints WHERE submission_id = %s", (body["submission_id"],)
        ).fetchone()[0]
    assert row == ("git", git_repository, "python", "complete")
    assert fingerprints > 0


def test_assignment_submission_is_stored_and_exported_for_its_instructor(
    client, student, instructor, other_instructor, assignment_for_export, tmp_path, monkeypatch,
):
    assignment_id, subject_id = assignment_for_export
    monkeypatch.setattr(artifacts, "SUBMISSION_STORAGE_DIR", str(tmp_path / "submission-snapshots"))
    response = client.post(
        "/api/analyze",
        data={
            "language": "python",
            "is_self_check": "false",
            "subject_id": subject_id,
            "assignment_id": assignment_id,
        },
        files=upload("../../solution.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )
    assert response.status_code == 200, response.text
    submission_id = response.json()["submission_id"]

    manifest_response = client.get(
        f"/api/instructor/assignments/{assignment_id}/submissions/export",
        headers=auth(instructor, "instructor"),
    )
    assert manifest_response.status_code == 200, manifest_response.text
    manifest = manifest_response.json()
    assert manifest["course_directory"] == "E2E-EXPORT - Export Course"
    assert manifest["assignment_directory"].startswith("Export Assignment - ")
    assert manifest["missing_submissions"] == 0
    assert len(manifest["available_submissions"]) == 1
    exported_submission = manifest["available_submissions"][0]
    assert exported_submission["id"] == submission_id
    assert exported_submission["files"][0]["path"] == "solution.py"

    unauthorized_manifest = client.get(
        f"/api/instructor/assignments/{assignment_id}/submissions/export",
        headers=auth(other_instructor, "instructor"),
    )
    assert unauthorized_manifest.status_code == 404

    file_response = client.get(
        f"/api/instructor/assignments/{assignment_id}/submissions/{submission_id}/file",
        params={"path": "solution.py"},
        headers=auth(instructor, "instructor"),
    )
    assert file_response.status_code == 200
    assert file_response.content.decode("utf-8") == SMALL_SOURCE

    unauthorized_file = client.get(
        f"/api/instructor/assignments/{assignment_id}/submissions/{submission_id}/file",
        params={"path": "solution.py"},
        headers=auth(other_instructor, "instructor"),
    )
    assert unauthorized_file.status_code == 404

    archive_response = client.get(
        f"/api/instructor/assignments/{assignment_id}/submissions/export.zip",
        headers=auth(instructor, "instructor"),
    )
    assert archive_response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(archive_response.content)) as archive:
        member = next(name for name in archive.namelist() if name.endswith("/solution.py"))
        assert archive.read(member).decode("utf-8") == SMALL_SOURCE


def test_java_git_self_check_without_assignment_is_saved_and_visible_in_history(
    client, student, self_check_subject, java_git_repository, allow_local_git_clone,
):
    response = client.post(
        "/api/analyze",
        data={
            "language": "java",
            "source_url": java_git_repository,
            "is_self_check": "true",
            "subject_id": self_check_subject,
        },
        headers=auth(student, "student"),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["risk_band"] in {"LOW", "MEDIUM", "HIGH"}

    with psycopg.connect(DATABASE_URL) as conn:
        submission = conn.execute(
            """SELECT source_type, source_url, language, is_self_check, status
               FROM submissions WHERE id = %s AND student_id = %s""",
            (body["submission_id"], student),
        ).fetchone()
        history_entry = conn.execute(
            """SELECT sub.id, sub.subject_id, risk.risk_band
               FROM submissions sub
               LEFT JOIN risk_scores risk ON risk.submission_id = sub.id
               WHERE sub.student_id = %s AND sub.is_self_check = true
                 AND sub.subject_id = %s
               ORDER BY sub.submitted_at DESC
               LIMIT 1""",
            (student, self_check_subject),
        ).fetchone()

    assert submission == ("git", java_git_repository, "java", True, "complete")
    assert history_entry is not None
    assert str(history_entry[0]) == body["submission_id"]
    assert str(history_entry[1]) == self_check_subject
    assert history_entry[2] == body["risk_band"].lower()


def test_instructor_git_analysis_is_forbidden(client, instructor, git_repository):
    response = client.post(
        "/api/analyze",
        data={"language": "python", "source_url": git_repository},
        headers=auth(instructor, "instructor"),
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Instructors cannot submit."


def test_the_same_repository_twice_is_clustered(
    client, student, git_repository, assignment_for_export, allow_local_git_clone,
):
    assignment_id, subject_id = assignment_for_export
    headers = auth(student, "student")
    submission_data = {
        "language": "python",
        "source_url": git_repository,
        "subject_id": subject_id,
        "assignment_id": assignment_id,
    }
    first = client.post("/api/analyze", data=submission_data, headers=headers)
    second = client.post("/api/analyze", data=submission_data, headers=headers)
    assert first.status_code == 200 and second.status_code == 200

    with psycopg.connect(DATABASE_URL) as conn:
        clustered = conn.execute(
            """SELECT 1
               FROM similarity_cluster_members current_member
               JOIN similarity_cluster_members previous_member
                 ON previous_member.cluster_id = current_member.cluster_id
               WHERE current_member.submission_id = %s
                 AND previous_member.submission_id = %s""",
            (second.json()["submission_id"], first.json()["submission_id"]),
        ).fetchone()
    assert clustered, "resubmitting the same repository did not create a persisted similarity cluster"


def test_an_instructor_sees_the_ingested_row_with_its_risk_band(
    client, student, instructor, git_repository, assignment_for_export, allow_local_git_clone,
):
    """The Express API's instructor list is this exact query. Running it here
    proves ingestion leaves a row the dashboard can render."""
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={
            "language": "python",
            "source_url": git_repository,
            "subject_id": subject_id,
            "assignment_id": assignment_id,
        },
        headers=auth(student, "student"),
    )
    assert response.status_code == 200

    with psycopg.connect(DATABASE_URL) as conn:
        rows = conn.execute(
            """SELECT s.id, u.full_name, s.language, s.status, r.risk_band
               FROM submissions s
               JOIN users u ON u.id = s.student_id
               LEFT JOIN risk_scores r ON r.submission_id = s.id
               WHERE s.student_id = %s
               ORDER BY s.submitted_at DESC""",
            (student,),
        ).fetchall()
    assert len(rows) == 1
    assert str(rows[0][0]) == response.json()["submission_id"]
    assert rows[0][2:] == ("python", "complete", response.json()["risk_band"].lower())
    assert rows[0][4] is not None, "the dashboard would show an empty risk band"


def test_the_self_check_quota_is_enforced_on_the_fourth_attempt(client, student, self_check_subject):
    headers = auth(student, "student")
    for attempt in range(1, SELF_CHECK_LIMIT + 1):
        response = client.post(
            "/api/analyze",
            data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
            files=upload("a.py", SMALL_SOURCE),
            headers=headers,
        )
        assert response.status_code == 200, f"self-check {attempt} failed: {response.text}"

    blocked = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
        files=upload("a.py", SMALL_SOURCE),
        headers=headers,
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "Daily self-check limit reached"


def test_subject_specific_self_check_limit_is_reported_and_enforced(client, student, self_check_subject):
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("UPDATE subjects SET self_check_limit = 1 WHERE id = %s", (self_check_subject,))

    headers = auth(student, "student")
    first = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
        files=upload("a.py", SMALL_SOURCE),
        headers=headers,
    )
    assert first.status_code == 200, first.text

    blocked = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
        files=upload("b.py", SMALL_SOURCE),
        headers=headers,
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "Daily self-check limit reached"


def test_closed_subject_rejects_self_check(client, student, self_check_subject):
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("UPDATE subjects SET is_open = false WHERE id = %s", (self_check_subject,))

    response = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "This subject is closed for submissions"


def test_unenrolled_student_rejects_self_check(client, student, instructor):
    with psycopg.connect(DATABASE_URL) as conn:
        subject_id = str(
            conn.execute(
                """INSERT INTO subjects (instructor_id, subject_code, subject_title, is_published, is_open)
                   VALUES (%s, 'E2E-UE', 'E2E Unenrolled', true, true)
                   RETURNING id""",
                (instructor,),
            ).fetchone()[0]
        )
    try:
        response = client.post(
            "/api/analyze",
            data={"language": "python", "is_self_check": "true", "subject_id": subject_id},
            files=upload("a.py", SMALL_SOURCE),
            headers=auth(student, "student"),
        )
        assert response.status_code == 403
        assert response.json()["detail"] == "You are not enrolled in this subject"
    finally:
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute("DELETE FROM subjects WHERE id = %s", (subject_id,))


# --- 2.1.1.1 / 2.1.1.3 file selection (in-process, no database needed) --------

def test_only_source_files_outside_vendor_directories_are_analysed(tmp_path):
    for relative in ("src/a.py", "node_modules/x.py", "vendor/y.py", "build/z.py", "dist/w.py", "__pycache__/v.py"):
        path = tmp_path / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(SMALL_SOURCE, encoding="utf-8")
    (tmp_path / "README.md").write_text("not source", encoding="utf-8")

    result = pipeline.analyze_directory(tmp_path, "python")
    assert result["files_included"] == 1
    assert {fingerprint["file_path"] for fingerprint in result["fingerprints"]} == {"src/a.py"}


def test_extension_filtering_is_per_language(tmp_path):
    (tmp_path / "a.py").write_text(SMALL_SOURCE, encoding="utf-8")
    (tmp_path / "b.c").write_text("int alpha(int bravo) { return bravo; }\n", encoding="utf-8")
    (tmp_path / "c.h").write_text("int alpha(int bravo);\n", encoding="utf-8")

    assert pipeline.analyze_directory(tmp_path, "python")["files_included"] == 1
    assert pipeline.analyze_directory(tmp_path, "c")["files_included"] == 2  # .c and .h
    assert pipeline.analyze_directory(tmp_path, "php")["files_included"] == 0


# --- Evidence for defects, not aspirations. -----------------------------------

def test_a_normal_sized_submission_is_stored_and_returns_200(client, student, assignment_for_export):
    """Regression guard for D-02. winnow() masks every hash to 63 bits, so a
    normal-sized file fits fingerprints.hash_value (signed BIGINT) and saves
    instead of rolling the whole transaction back with a 500."""
    fingerprints = pipeline.winnow(pipeline.normalized_ast(LARGE_SOURCE, "python"))
    assert fingerprints, "fixture produced no fingerprints"
    assert all(0 <= f["hash_value"] <= INT64_MAX for f in fingerprints), \
        "winnow emitted a value too large for the BIGINT column"

    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"language": "python", "subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("large.py", LARGE_SOURCE),
        headers=auth(student, "student"),
    )
    assert response.status_code == 200, response.text

    with psycopg.connect(DATABASE_URL) as conn:
        stored = conn.execute(
            """SELECT count(*) FROM fingerprints f
               JOIN submissions s ON s.id = f.submission_id
               WHERE s.student_id = %s""",
            (student,),
        ).fetchone()[0]
    assert stored > 0, "no fingerprints were stored -- the save rolled back"


def test_defect_d08_a_zip_upload_is_stored_with_zero_files(client, student, assignment_for_export):
    """WBS 2.2 asks for '.zip upload; extract, validate file types and size'.
    The upload path writes the single uploaded file into a temp directory and
    analyses that directory, so a .zip matches no source extension: the request
    succeeds, a submission row is created, and nothing was actually analysed."""
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("src/solution.py", SMALL_SOURCE)

    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"language": "python", "subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("submission.zip", archive.getvalue()),
        headers=auth(student, "student"),
    )
    assert response.status_code == 200
    assert set(response.json()) == {"submission_id", "risk_band", "guidance"}

    with psycopg.connect(DATABASE_URL) as conn:
        stored = conn.execute(
            "SELECT count(*) FROM submissions WHERE student_id = %s", (student,)
        ).fetchone()[0]
    assert stored == 1, "a submission with nothing in it was still recorded"


def test_defect_d01_a_java_submission_returns_500(client, student, assignment_for_export, tmp_path):
    """validate_language accepts 'java' but submissions.language does not, so the
    request dies on the CHECK constraint after the analysis has already run."""
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"language": "java", "subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("Alpha.java", "class Alpha { int bravo(int charlie) { return charlie; } }\n"),
        headers=auth(student, "student"),
    )
    assert response.status_code == 500, "java submissions now succeed -- D-01 can be closed"


def test_student_final_submission_requires_assignment(client, student, assignment_for_export):
    _, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"language": "python", "subject_id": subject_id},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "assignment_id is required for final submissions"


def test_self_check_without_assignment_succeeds(client, student, self_check_subject):
    response = client.post(
        "/api/analyze",
        data={"language": "python", "is_self_check": "true", "subject_id": self_check_subject},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )

    assert response.status_code == 200, response.text


def test_defect_d09_a_missing_language_field_is_422_not_the_documented_400(
    client, student, assignment_for_export,
):
    """docs/0.5_api_contract.yaml documents 400 for an invalid request body.
    FastAPI's own validation answers 422 before the handler runs."""
    assignment_id, subject_id = assignment_for_export
    response = client.post(
        "/api/analyze",
        data={"subject_id": subject_id, "assignment_id": assignment_id},
        files=upload("a.py", SMALL_SOURCE),
        headers=auth(student, "student"),
    )
    assert response.status_code == 422, "the handler now returns the documented 400 -- D-09 can be closed"


def test_git_ingestion_preserves_full_history_and_has_a_timeout():
    """Commit-history metrics require the complete reachable repository history."""
    source = inspect.getsource(pipeline.analyze_git_url)
    assert "timeout=60" in source, "the clone timeout is gone"
    assert "--depth" not in source
