from __future__ import annotations

import shutil
import tempfile
import uuid
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from .auth import current_user, require_submission_role
from .artifacts import (
    SnapshotTooLargeError,
    get_submission_file,
    list_submission_files,
    remove_submission_snapshot,
    safe_path_segment,
    safe_upload_filename,
    store_uploaded_snapshot,
)
from .config import FRONTEND_ORIGIN, MAX_EXPORT_BYTES, MAX_UPLOAD_BYTES
from .db import connection, save_analysis, student_check_limit, student_checks_used, validate_assignment, validate_student_subject
from .pipeline import analyze_directory, analyze_git_url, validate_language

app = FastAPI(title="OriginTrace Analysis Service", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_ORIGIN],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "service": "origintrace-analysis"}


def assignment_export_manifest(assignment_id: str, instructor_id: str) -> dict:
    try:
        normalized_assignment_id = str(uuid.UUID(assignment_id))
    except ValueError as error:
        raise HTTPException(status_code=404, detail="Assignment not found") from error

    with connection() as conn:
        assignment = conn.execute(
            """SELECT a.id::text, a.title, s.subject_code, s.subject_title
               FROM assignments a
               JOIN subjects s ON s.id = a.subject_id
               WHERE a.id = %s AND s.instructor_id = %s""",
            (normalized_assignment_id, instructor_id),
        ).fetchone()
        if not assignment:
            raise HTTPException(status_code=404, detail="Assignment not found")
        submissions = conn.execute(
            """SELECT sub.id::text, u.full_name, sub.submitted_at
               FROM submissions sub
               JOIN users u ON u.id = sub.student_id
               WHERE sub.assignment_id = %s AND sub.is_self_check = false
               ORDER BY sub.submitted_at, sub.id""",
            (normalized_assignment_id,),
        ).fetchall()

    assignment_id, assignment_title, course_code, course_title = assignment
    result_submissions = []
    missing_count = 0
    total_bytes = 0
    for submission_id, student_name, submitted_at in submissions:
        files = list_submission_files(submission_id)
        if not files:
            missing_count += 1
            continue
        total_bytes += sum(file["size"] for file in files)
        timestamp = submitted_at.strftime("%Y-%m-%d_%H-%M-%S")
        result_submissions.append({
            "id": submission_id,
            "student_directory": safe_path_segment(student_name),
            "submission_directory": safe_path_segment(f"Submission {timestamp} - {submission_id[:8]}"),
            "files": files,
        })

    if total_bytes > MAX_EXPORT_BYTES:
        raise HTTPException(status_code=413, detail="Assignment export exceeds the configured size limit")

    return {
        "course_directory": safe_path_segment(f"{course_code} - {course_title}"),
        "assignment_directory": safe_path_segment(f"{assignment_title} - {assignment_id[:8]}"),
        "available_submissions": result_submissions,
        "missing_submissions": missing_count,
        "total_bytes": total_bytes,
    }


def verify_submission_export_access(assignment_id: str, submission_id: str, instructor_id: str) -> None:
    try:
        normalized_assignment_id = str(uuid.UUID(assignment_id))
        normalized_submission_id = str(uuid.UUID(submission_id))
    except ValueError as error:
        raise HTTPException(status_code=404, detail="Submission not found") from error

    with connection() as conn:
        row = conn.execute(
            """SELECT 1
               FROM submissions sub
               JOIN assignments a ON a.id = sub.assignment_id
               JOIN subjects s ON s.id = a.subject_id
               WHERE sub.id = %s AND a.id = %s
                 AND s.instructor_id = %s AND sub.is_self_check = false""",
            (normalized_submission_id, normalized_assignment_id, instructor_id),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")


@app.get("/api/instructor/assignments/{assignment_id}/submissions/export")
def get_assignment_export_manifest(
    assignment_id: str,
    user: dict = Depends(current_user),
) -> dict:
    if user.get("role") != "instructor":
        raise HTTPException(status_code=403, detail="Instructor role required")
    return assignment_export_manifest(assignment_id, user["sub"])


@app.get("/api/instructor/assignments/{assignment_id}/submissions/{submission_id}/file")
def get_assignment_submission_file(
    assignment_id: str,
    submission_id: str,
    path: str = Query(...),
    user: dict = Depends(current_user),
) -> FileResponse:
    if user.get("role") != "instructor":
        raise HTTPException(status_code=403, detail="Instructor role required")
    verify_submission_export_access(assignment_id, submission_id, user["sub"])
    file_path = get_submission_file(submission_id, path)
    if not file_path:
        raise HTTPException(status_code=404, detail="Submission file not found")
    return FileResponse(file_path, media_type="application/octet-stream", filename=file_path.name)


@app.get("/api/instructor/assignments/{assignment_id}/submissions/export.zip")
def download_assignment_export(
    assignment_id: str,
    user: dict = Depends(current_user),
) -> FileResponse:
    if user.get("role") != "instructor":
        raise HTTPException(status_code=403, detail="Instructor role required")
    manifest = assignment_export_manifest(assignment_id, user["sub"])
    if not manifest["available_submissions"]:
        raise HTTPException(status_code=404, detail="No stored submission files are available for this assignment")

    archive_path = None
    archive_complete = False
    try:
        with tempfile.NamedTemporaryFile(prefix="origintrace-export-", suffix=".zip", delete=False) as archive:
            archive_path = Path(archive.name)
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for submission in manifest["available_submissions"]:
                for file in submission["files"]:
                    source = get_submission_file(submission["id"], file["path"])
                    if not source:
                        raise HTTPException(status_code=409, detail="A stored submission file is no longer available")
                    archive_name = PurePosixPath(
                        manifest["course_directory"],
                        manifest["assignment_directory"],
                        submission["student_directory"],
                        submission["submission_directory"],
                        file["export_path"],
                    )
                    archive.write(source, str(archive_name))
        archive_complete = True
    finally:
        if not archive_complete and archive_path:
            archive_path.unlink(missing_ok=True)

    filename = f"{manifest['assignment_directory']}.zip"
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=filename,
        background=BackgroundTask(archive_path.unlink, missing_ok=True),
    )


def guidance_for(risk_band: str, provenance_flags: list[dict], matches: list[dict]) -> str:
    if risk_band == "high":
        return "Review the matched fragments and commit history with your instructor before submitting."
    if provenance_flags:
        return "Review the provenance flags and keep a clear record of your development history."
    if matches:
        return "Review the matched fragments and revise any code that is not your own."
    return "No significant structural or provenance concerns were detected."


def public_provenance_flags(flags: list[dict]) -> list[dict]:
    return [
        {
            "flag_type": flag["flag_type"],
            "flag_level": "HARD" if flag.get("severity") == "high" else "SOFT",
            "description": flag["description"],
        }
        for flag in flags
    ]


@app.post("/api/analyze")
async def analyze(
    source_url: str | None = Form(default=None),
    language: str = Form(...),
    is_self_check: bool = Form(default=False),
    subject_id: str | None = Form(default=None),
    assignment_id: str | None = Form(default=None),
    upload: UploadFile | None = File(default=None),
    user: dict = Depends(current_user),
) -> dict:
    user = require_submission_role(user)
    if bool(source_url) == bool(upload):
        raise HTTPException(status_code=400, detail="Provide exactly one repository URL or upload")
    try:
        validate_language(language)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if is_self_check and user["role"] != "student":
        raise HTTPException(status_code=400, detail="Only students may create self-checks")
    if is_self_check and not subject_id:
        raise HTTPException(status_code=400, detail="subject_id is required for self-checks")
    if is_self_check:
        try:
            validate_student_subject(user["sub"], subject_id)
        except PermissionError as error:
            raise HTTPException(status_code=403, detail=str(error)) from error
        except LookupError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except RuntimeError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
    if is_self_check and student_checks_used(user["sub"], subject_id) >= student_check_limit(subject_id):
        raise HTTPException(status_code=429, detail="Daily self-check limit reached")

    if assignment_id:
        if not subject_id:
            raise HTTPException(status_code=400, detail="subject_id is required with assignment_id")
        try:
            validate_assignment(assignment_id, subject_id)
            if not is_self_check and user["role"] == "student":
                validate_student_subject(user["sub"], subject_id)
        except PermissionError as error:
            raise HTTPException(status_code=403, detail=str(error)) from error
        except LookupError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except RuntimeError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        
    artifact_submission_id = (
        str(uuid.uuid4())
        if user["role"] == "student" and not is_self_check and assignment_id
        else None
    )
    analysis_saved = False
    try:
        if source_url:
            result = analyze_git_url(
                source_url,
                language,
                enrolled_email=user.get("email"),
                submission_id=artifact_submission_id,
            )
            source_type = "git"
            source_value = source_url
        else:
            with tempfile.TemporaryDirectory() as directory:
                source_name = safe_upload_filename(upload.filename)
                target = Path(directory) / source_name
                target.parent.mkdir(parents=True, exist_ok=True)
                size = 0
                with target.open("wb") as output:
                    while chunk := await upload.read(1024 * 1024):
                        size += len(chunk)
                        if size > MAX_UPLOAD_BYTES:
                            raise HTTPException(status_code=413, detail="Upload exceeds size limit")
                        output.write(chunk)
                result = analyze_directory(target.parent, language, enrolled_email=user.get("email"))
                if artifact_submission_id:
                    store_uploaded_snapshot(target, artifact_submission_id)
            source_type = "upload"
            source_value = source_name
        submission_id, saved_band, overlap, cluster_members = save_analysis(
            user["sub"],
            source_type,
            source_value,
            is_self_check,
            result,
            subject_id,
            assignment_id,
            artifact_submission_id,
        )
        analysis_saved = True
    except HTTPException:
        raise
    except SnapshotTooLargeError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except (OSError, RuntimeError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    finally:
        if artifact_submission_id and not analysis_saved:
            remove_submission_snapshot(artifact_submission_id)
    public_flags = public_provenance_flags(result["provenance_flags"])
    legacy_cluster_members = [match["peer_submission_id"] for match in cluster_members]
    response = {
        "submission_id": submission_id,
        "risk_band": saved_band.upper(),
        "structural_score": round(overlap * 100, 2),
        "matches": cluster_members,
        "commit_signals": result["commit_metrics"],
        "provenance_flags": public_flags,
        "guidance": guidance_for(saved_band, public_flags, cluster_members),
        "files_included": result["files_included"],
        "boilerplate_lines_excluded": result["boilerplate_lines_excluded"],
        "similarity_score": overlap,
        "commit_metrics": result["commit_metrics"],
        "similarity_cluster_members": legacy_cluster_members,
    }
    if user["role"] == "student":
        return {
            "submission_id": response["submission_id"],
            "risk_band": response["risk_band"],
            "guidance": response["guidance"],
        }
    return response