from fastapi import Cookie, Header, HTTPException
import jwt

from .config import JWT_SECRET, SESSION_COOKIE_NAME


def current_user(
    authorization: str | None = Header(default=None),
    session_token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> dict:
    if authorization is not None:
        if not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Authentication required")
        token = authorization[7:]
    else:
        token = session_token

    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError as error:
        raise HTTPException(status_code=401, detail="Invalid or expired token") from error


def require_submission_role(user: dict) -> dict:
    if user.get("role") not in {"instructor", "student"}:
        raise HTTPException(status_code=403, detail="Instructor or student role required")
    return user