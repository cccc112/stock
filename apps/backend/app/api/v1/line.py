"""LINE 帳號連結：把「網站登入帳號」和「LINE 使用者」對應起來，持股訊息只送給本人。

流程：登入後在網站取得一次性綁定碼 → 本人在 LINE 官方帳號一對一聊天室輸入 /bind <綁定碼>
→ 網站伺服器驗過 LINE 簽章後，用共用密鑰通知後端完成連結。
"""
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from app.api.v1.portfolio import holdings_for_user
from app.api.v1.simulator import portfolios_for_user
from app.core.auth import AuthUser, get_current_user
from app.core.config import get_settings
from app.core.deps import get_db

router = APIRouter()

BIND_CODE_TTL_SECONDS = 600
BIND_CODE_LENGTH = 8
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 去掉容易看錯的 I O 0 1


class LineBindRequest(BaseModel):
    code: str = Field(max_length=16)
    line_user_id: str = Field(max_length=64)


class LineHoldingsRequest(BaseModel):
    line_user_id: str = Field(max_length=64)


def _verify_link_secret(
    x_line_link_secret: Optional[str] = Header(default=None, alias="X-Line-Link-Secret"),
) -> None:
    expected = (get_settings().line_link_secret or "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="LINE 連結功能尚未設定")
    provided = (x_line_link_secret or "").strip()
    if not provided or not hmac.compare_digest(provided.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="未授權")


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ---------------- 登入者自己使用 ----------------
@router.get("/link")
async def get_link(user: AuthUser = Depends(get_current_user), db=Depends(get_db)) -> Dict[str, Any]:
    rows = db.table("line_links").select("*").eq("user_id", user.id).execute().data
    return {
        "linked": bool(rows),
        "line_user_id": rows[0]["line_user_id"] if rows else None,
        "linked_at": rows[0]["linked_at"] if rows else None,
    }


@router.post("/bind-code")
async def create_bind_code(user: AuthUser = Depends(get_current_user), db=Depends(get_db)) -> Dict[str, Any]:
    if not (get_settings().line_link_secret or "").strip():
        raise HTTPException(status_code=503, detail="LINE 連結功能尚未設定")
    code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(BIND_CODE_LENGTH))
    # 每個帳號同時只有一組有效的碼，重新產生會取代舊的
    db.table("line_bind_codes").upsert({
        "user_id": user.id,
        "code": code,
        "expires_at": (_now() + timedelta(seconds=BIND_CODE_TTL_SECONDS)).isoformat(),
    }).execute()
    return {"code": code, "expires_in": BIND_CODE_TTL_SECONDS}


@router.delete("/link")
async def delete_link(user: AuthUser = Depends(get_current_user), db=Depends(get_db)) -> Dict[str, Any]:
    db.table("line_bind_codes").delete().eq("user_id", user.id).execute()
    db.table("line_links").delete().eq("user_id", user.id).execute()
    return {"linked": False}


# ---------------- 網站伺服器使用（需共用密鑰） ----------------
@router.post("/internal/bind")
async def redeem_bind_code(
    body: LineBindRequest, _=Depends(_verify_link_secret), db=Depends(get_db)
) -> Dict[str, Any]:
    code = body.code.strip().upper()
    line_user_id = body.line_user_id.strip()
    if not code or not line_user_id:
        raise HTTPException(status_code=400, detail="缺少綁定碼或 LINE 使用者")

    # 先刪再用：同一組碼就算同時送來兩次，也只有一次拿得到
    rows = db.table("line_bind_codes").delete().eq("code", code).execute().data
    if not rows:
        return {"linked": False}
    expires_at = rows[0]["expires_at"]
    if isinstance(expires_at, str):
        expires_at = datetime.fromisoformat(expires_at)
    if expires_at <= _now():
        return {"linked": False}

    # 一個 LINE 只對應一個網站帳號：改綁時先解除舊的
    db.table("line_links").delete().eq("line_user_id", line_user_id).execute()
    db.table("line_links").upsert({
        "user_id": rows[0]["user_id"],
        "line_user_id": line_user_id,
        "linked_at": _now().isoformat(),
    }).execute()
    return {"linked": True}


@router.post("/internal/holdings")
async def holdings_by_line_user(
    body: LineHoldingsRequest, _=Depends(_verify_link_secret), db=Depends(get_db)
) -> Dict[str, Any]:
    rows = db.table("line_links").select("*").eq("line_user_id", body.line_user_id.strip()).execute().data
    if not rows:
        return {"linked": False, "holdings": []}
    user_id = rows[0]["user_id"]

    out: List[Dict[str, Any]] = []
    for h in await holdings_for_user(db, user_id):
        out.append({
            "symbol": h.symbol, "name": h.name, "shares": h.shares, "avg_price": h.avg_price,
            "current_price": h.current_price, "pnl_pct": h.pnl_pct, "source": "real",
        })
    for p in await portfolios_for_user(db, user_id):
        for h in p["holdings"]:
            out.append({
                "symbol": h["symbol"], "name": "", "shares": h["shares"], "avg_price": h["avg_price"],
                "current_price": h["current_price"], "source": "simulator",
            })
    return {"linked": True, "holdings": out}
