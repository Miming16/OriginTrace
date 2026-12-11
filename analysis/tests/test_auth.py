import jwt
from fastapi.testclient import TestClient

from app.config import JWT_SECRET, SESSION_COOKIE_NAME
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
