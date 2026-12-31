import logging
import time
from typing import Dict, Optional, Tuple
import httpx
from fastapi import HTTPException, Security, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from google.auth.transport import requests
from google.oauth2 import id_token
from pydantic import BaseModel

from app.core.config import get_settings

logger = logging.getLogger("auth")

security_bearer = HTTPBearer(auto_error=False)


class AuthUser(BaseModel):
    id: str
    sub: str
    email: str
    name: Optional[str] = None
    picture: Optional[str] = None
    role: str = "free"  # free | pro | admin


_ACCESS_TOKEN_CACHE: Dict[str, Tuple[AuthUser, float]] = {}


def _build_auth_user(sub: str, email: str, name: Optional[str], picture: Optional[str]) -> AuthUser:
    settings = get_settings()
    role = "free"
    admin_email = getattr(settings, "admin_email", "")
    if admin_email and email.lower() == admin_email.lower():
        role = "admin"
    return AuthUser(
        id=f"usr_{sub[:16]}",
        sub=sub,
        email=email,
        name=name,
        picture=picture,
        role=role,
    )


def _expected_client_id() -> str:
    """本站的 Google OAuth Client ID；未設定時一律不接受登入（fail-closed）"""
    client_id = (getattr(get_settings(), "google_client_id", "") or "").strip()
    if not client_id:
        logger.error("尚未設定 GOOGLE_CLIENT_ID，無法驗證 Google 登入")
    return client_id


def _is_verified(value) -> bool:
    return value is True or str(value).lower() == "true"


def _verify_google_access_token(token: str) -> Optional[AuthUser]:
    client_id = _expected_client_id()
    if not client_id:
        return None

    now = time.time()
    cached = _ACCESS_TOKEN_CACHE.get(token)
    if cached and cached[1] > now:
        return cached[0]

    try:
        # tokeninfo 會回傳 aud：只接受由本站登入流程核發的 Token
        resp = httpx.post(
            "https://oauth2.googleapis.com/tokeninfo",
            data={"access_token": token},
            timeout=4.0,
        )
        if resp.status_code != 200:
            return None
        info = resp.json()
        sub = info.get("sub")
        email = info.get("email")
        if str(info.get("aud") or "") != client_id:
            return None
        if not sub or not email or not _is_verified(info.get("email_verified")):
            return None
        user = _build_auth_user(str(sub), str(email), info.get("name"), info.get("picture"))
        try:
            remaining = max(0, int(info.get("expires_in") or 0))
        except (TypeError, ValueError):
            remaining = 0
        _ACCESS_TOKEN_CACHE[token] = (user, now + min(300, remaining))
        return user
    except Exception as e:
        logger.debug("Google Access Token 驗證未通過: %s", e)
        return None


def verify_google_id_token(token: str) -> Optional[AuthUser]:
    """
    同時支援驗證：
    1. Google ID Token (JWT, 以 Google JWKS 非對稱簽章驗證)
    2. Google OAuth2 Access Token (向 Google tokeninfo 端點核實)
    兩者都必須是核發給本站 Client ID 的 Token。
    """
    if not token or not token.strip():
        return None

    clean = token.strip()
    if not clean.startswith("eyJ") or clean.count(".") != 2:
        return _verify_google_access_token(clean)

    audience = _expected_client_id()
    if not audience:
        return None

    try:
        # verify_oauth2_token 自動由 Google JWKS 獲取公鑰並校驗
        idinfo = id_token.verify_oauth2_token(
            clean,
            requests.Request(),
            audience=audience,
            clock_skew_in_seconds=10,
        )

        sub = idinfo.get("sub")
        email = idinfo.get("email")
        if not sub or not email or not _is_verified(idinfo.get("email_verified")):
            return None

        return _build_auth_user(str(sub), str(email), idinfo.get("name"), idinfo.get("picture"))
    except Exception as e:
        logger.debug("Google ID Token 驗證未通過: %s", e)
        return None


async def get_optional_user(
    auth: Optional[HTTPAuthorizationCredentials] = Security(security_bearer),
) -> Optional[AuthUser]:
    """
    可選使用者依賴項：未帶 Token 或 Token 無效時回傳 None（用於計算訪客 Rate Limit）
    """
    if not auth or not auth.credentials:
        return None
    return verify_google_id_token(auth.credentials)


async def get_current_user(
    auth: Optional[HTTPAuthorizationCredentials] = Security(security_bearer),
) -> AuthUser:
    """
    強制驗證依賴項：無效 Token 時直接拋出 401 Unauthorized
    """
    if not auth or not auth.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="缺少身分驗證 Token，請登入 Google 帳號後重試",
            headers={"WWW-Authenticate": "Bearer"},
        )
    user = verify_google_id_token(auth.credentials)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google ID Token 無效或已過期，請重新登入",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user
