import jwt
from fastapi.testclient import TestClient

from app.config import JWT_SECRET, SESSION_COOKIE_NAME
from app import main as analysis_main
from app.main import app


def test_analysis_auth_accepts_the_shared_session_cookie():
    token = jwt.encode(
        {"sub": "00000000-0000-4000-8000-000000000000", "role": "admin"},
        JWT_SECRET,
        algorithm="HS256",
    )
    response = TestClient(app).post(
        "/api/analyze",
        data={"language": "python"},
        headers={"Cookie": f"{SESSION_COOKIE_NAME}={token}"},
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Instructor or student role required"


def test_assignment_export_rejects_student_role_before_database_access():
    token = jwt.encode(
        {"sub": "00000000-0000-4000-8000-000000000000", "role": "student"},
        JWT_SECRET,
        algorithm="HS256",
    )
    response = TestClient(app).get(
        "/api/instructor/assignments/not-a-uuid/submissions/export",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Instructor role required"


def test_student_analysis_requires_subject_for_final_submission():
    user_id = "00000000-0000-4000-8000-000000000000"
    token = jwt.encode({"sub": user_id, "role": "student"}, JWT_SECRET, algorithm="HS256")
    response = TestClient(app).post(
        "/api/analyze",
        data={"source_url": "https://example.com/repo.git", "language": "python"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "subject_id is required for student submissions"


def test_student_final_submission_validates_subject_and_maps_permission_error(monkeypatch):
    user_id = "00000000-0000-4000-8000-000000000000"
    subject_id = "00000000-0000-4000-8000-000000000001"
    token = jwt.encode({"sub": user_id, "role": "student"}, JWT_SECRET, algorithm="HS256")
    calls = []

    def reject_unenrolled_student(received_user_id, received_subject_id):
        calls.append((received_user_id, received_subject_id))
        raise PermissionError("You are not enrolled in this subject")

    monkeypatch.setattr(analysis_main, "validate_student_subject", reject_unenrolled_student)
    response = TestClient(app).post(
        "/api/analyze",
        data={
            "source_url": "https://example.com/repo.git",
            "language": "python",
            "subject_id": subject_id,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "You are not enrolled in this subject"
    assert calls == [(user_id, subject_id)]
