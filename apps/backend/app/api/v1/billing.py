"""
個人收款與會員權限管理 API（方案 A：Portaly 序號兌換 / 方案 C：銀行轉帳・街口・LINE Pay 回報審核）
所有訂單、序號、會員到期日均持久化於 Neon Postgres，徹底防範前端竄改與重複兌換。
"""
from datetime import datetime, timedelta, timezone
import hmac
import re
import secrets
from typing import Any, Dict, List, Literal, Optional
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

from app.core.auth import AuthUser, get_optional_user
from app.core.config import get_settings
from app.core.deps import get_db

router = APIRouter()

_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_PLAN_PRICE_TWD = {"standard": 99, "pro": 299}
_GUEST_KEY_RE = re.compile(r"^guest_[0-9a-f]{24,64}$")


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso_dt(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not value:
        return None
    try:
        s = str(value).strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _resolve_user_key(raw_key: Optional[str], user: Optional[AuthUser]) -> str:
    """
    嚴格身分解析（防範 IDOR 越權存取）：
    1. 已登入 Google（經 JWKS 驗簽 Token）：強制使用 google:{sub}，完全忽略前端傳入的 user_key。
    2. 訪客模式：僅接受高熵隨機識別碼（guest_<24~64 hex>），拒絕任何可猜測的 Email 或 6 位綁定碼。
    """
    if user is not None:
        return f"google:{user.sub}"
    clean = str(raw_key or "").strip().lower()
    if not _GUEST_KEY_RE.match(clean):
        raise HTTPException(
            status_code=401,
            detail="請先登入 Google 帳號或使用系統產生的安全裝置識別碼",
        )
    return clean


def _mask_last5(val: Any) -> str:
    s = str(val or "").strip()
    if len(s) > 3:
        return "**" + s[-3:]
    return "***"


def _sanitize_report_for_user(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row.get("id"),
        "plan": row.get("plan"),
        "amount": row.get("amount"),
        "payment_method": row.get("payment_method"),
        "account_last5": _mask_last5(row.get("account_last5")),
        "status": row.get("status"),
        "issued_code": row.get("issued_code"),
        "created_at": row.get("created_at"),
    }


def _generate_redeem_code(plan: Literal["standard", "pro"], prefix_override: Optional[str] = None) -> str:
    prefix = prefix_override or ("OT-PRO" if plan == "pro" else "OT-STD")
    seg1 = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(4))
    seg2 = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(4))
    return f"{prefix}-{seg1}-{seg2}"


def _verify_admin(x_admin_key: Optional[str] = Header(default=None, alias="X-Admin-Key")) -> None:
    expected = (get_settings().admin_api_key or "").strip()
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="後端尚未設定 ADMIN_API_KEY 環境變數，請先於 Render 後台配置後再使用管理功能",
        )
    provided = (x_admin_key or "").strip()
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="管理員金鑰錯誤或未提供")


def _extend_membership(
    db,
    user_key: str,
    plan: Literal["standard", "pro"],
    duration_days: int,
    order_ref: str,
) -> Dict[str, Any]:
    now = _now_utc()
    existing_rows = db.table("user_memberships").select("*").eq("user_key", user_key).execute().data
    base_time = now
    effective_plan: Literal["standard", "pro"] = plan

    if existing_rows:
        row = existing_rows[0]
        cur_exp = _parse_iso_dt(row.get("expires_at"))
        if cur_exp and cur_exp > now:
            base_time = cur_exp
            # 若原先為 pro 且仍在效期內，續標準版不降級；若升 pro 則立即升級
            if row.get("plan") == "pro" and plan == "standard":
                effective_plan = "pro"

    new_expires = base_time + timedelta(days=int(duration_days))
    payload = {
        "user_key": user_key,
        "plan": effective_plan,
        "status": "active",
        "expires_at": new_expires.isoformat(),
        "last_order_id": order_ref[:80],
        "updated_at": now.isoformat(),
    }
    res = db.table("user_memberships").upsert(payload, on_conflict="user_key").execute()
    saved = res.data[0] if res.data else payload
    days_left = max(0, (new_expires - now).days)
    return {
        "active": True,
        "user_key": user_key,
        "plan": saved.get("plan", effective_plan),
        "expires_at": saved.get("expires_at", new_expires.isoformat()),
        "days_left": days_left,
        "last_order_id": saved.get("last_order_id", order_ref),
    }


# ================= Request Schemas =================

class RedeemRequest(BaseModel):
    code: str = Field(..., min_length=6, max_length=40)
    user_key: Optional[str] = Field(default=None, max_length=160)


class ManualReportCreate(BaseModel):
    user_key: Optional[str] = Field(default=None, max_length=160)
    plan: Literal["standard", "pro"] = "pro"
    amount: Optional[int] = None
    payment_method: Literal["bank", "jkopay", "linepay", "portaly"] = "bank"
    account_last5: str = Field(..., min_length=3, max_length=30)
    contact_email: Optional[str] = Field(default=None, max_length=160)
    bind_code: Optional[str] = Field(default=None, max_length=40)
    note: Optional[str] = Field(default=None, max_length=300)


class AdminGenerateCodesRequest(BaseModel):
    plan: Literal["standard", "pro"] = "pro"
    duration_days: int = Field(default=30, ge=1, le=3650)
    count: int = Field(default=10, ge=1, le=50)
    note: Optional[str] = Field(default="Portaly / 轉帳發放", max_length=200)


class AdminApproveReportRequest(BaseModel):
    duration_days: int = Field(default=30, ge=1, le=3650)


# ================= Public / User Endpoints =================

@router.get("/status")
async def get_membership_status(
    user_key: Optional[str] = Query(default=None, max_length=160),
    user: Optional[AuthUser] = Depends(get_optional_user),
    db=Depends(get_db),
):
    clean_key = _resolve_user_key(user_key, user)
    rows = db.table("user_memberships").select("*").eq("user_key", clean_key).execute().data
    if not rows:
        return {
            "active": False,
            "user_key": clean_key,
            "plan": None,
            "expires_at": None,
            "days_left": 0,
            "last_order_id": None,
        }

    row = rows[0]
    exp = _parse_iso_dt(row.get("expires_at"))
    now = _now_utc()
    active = bool(exp and exp > now and row.get("status") == "active")
    days_left = max(0, (exp - now).days + (1 if exp and exp > now and (exp - now).seconds > 0 else 0)) if exp else 0
    return {
        "active": active,
        "user_key": clean_key,
        "plan": row.get("plan") if active else None,
        "expires_at": row.get("expires_at"),
        "days_left": days_left if active else 0,
        "last_order_id": row.get("last_order_id"),
    }


@router.post("/redeem")
async def redeem_code(
    body: RedeemRequest,
    user: Optional[AuthUser] = Depends(get_optional_user),
    db=Depends(get_db),
):
    clean_key = _resolve_user_key(body.user_key, user)
    clean_code = body.code.strip().upper().replace(" ", "")
    now = _now_utc()

    # 原子級更新：僅在 status='unused' 時才能標記為 redeemed，杜絕併發重複兌換
    updated = (
        db.table("redeem_codes")
        .update(
            {
                "status": "redeemed",
                "redeemed_by": clean_key,
                "redeemed_at": now.isoformat(),
            }
        )
        .eq("code", clean_code)
        .eq("status", "unused")
        .execute()
    )

    if not updated.data:
        existing = db.table("redeem_codes").select("status,redeemed_at").eq("code", clean_code).execute().data
        if not existing:
            raise HTTPException(status_code=404, detail="查無此序號，請確認輸入是否正確")
        st = existing[0].get("status")
        if st == "redeemed":
            raise HTTPException(status_code=409, detail="此序號已被兌換使用過")
        raise HTTPException(status_code=410, detail="此序號已作廢停用")

    code_row = updated.data[0]
    plan: Literal["standard", "pro"] = "pro" if code_row.get("plan") == "pro" else "standard"
    duration_days = int(code_row.get("duration_days") or 30)

    membership = _extend_membership(
        db=db,
        user_key=clean_key,
        plan=plan,
        duration_days=duration_days,
        order_ref=clean_code,
    )
    return {
        "success": True,
        "code": clean_code,
        "duration_days": duration_days,
        "membership": membership,
    }


@router.post("/report")
async def submit_manual_payment_report(
    body: ManualReportCreate,
    user: Optional[AuthUser] = Depends(get_optional_user),
    db=Depends(get_db),
):
    clean_key = _resolve_user_key(body.user_key, user)
    pending_rows = (
        db.table("manual_payment_reports")
        .select("id")
        .eq("user_key", clean_key)
        .eq("status", "pending")
        .limit(4)
        .execute()
        .data
    )
    if len(pending_rows) >= 3:
        raise HTTPException(
            status_code=429,
            detail="您已有 3 筆待審核回報，請待站長審核後再提交",
        )

    expected_amount = _PLAN_PRICE_TWD[body.plan]
    amt = int(body.amount) if body.amount and body.amount > 0 else expected_amount
    last5 = body.account_last5.strip()
    if len(last5) < 3:
        raise HTTPException(status_code=400, detail="請填寫帳號末五碼或交易序號")

    payload = {
        "id": str(uuid.uuid4()),
        "user_key": clean_key,
        "plan": body.plan,
        "amount": amt,
        "payment_method": body.payment_method,
        "account_last5": last5,
        "contact_email": (body.contact_email or "").strip() or None,
        "bind_code": (body.bind_code or "").strip() or None,
        "note": (body.note or "").strip() or None,
        "status": "pending",
        "created_at": _now_utc().isoformat(),
    }
    res = db.table("manual_payment_reports").insert(payload).execute()
    row = res.data[0] if res.data else payload
    return {
        "success": True,
        "report": _sanitize_report_for_user(row),
        "message": "已收到您的付款回報！站長核對入帳後將立即為您開通權限。",
    }


@router.get("/reports/my")
async def get_my_reports(
    user_key: Optional[str] = Query(default=None, max_length=160),
    user: Optional[AuthUser] = Depends(get_optional_user),
    db=Depends(get_db),
):
    clean_key = _resolve_user_key(user_key, user)
    rows = (
        db.table("manual_payment_reports")
        .select("*")
        .eq("user_key", clean_key)
        .order("created_at", desc=True)
        .limit(10)
        .execute()
        .data
    )
    return {"items": [_sanitize_report_for_user(r) for r in rows]}


# ================= Admin Endpoints (需 X-Admin-Key) =================

@router.post("/admin/codes/generate")
async def admin_generate_codes(
    body: AdminGenerateCodesRequest,
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    created: List[Dict[str, Any]] = []
    now_iso = _now_utc().isoformat()
    for _i in range(body.count):
        # 偶發撞碼時重試最多 5 次
        for _retry in range(5):
            code = _generate_redeem_code(body.plan)
            try:
                res = db.table("redeem_codes").insert(
                    {
                        "id": str(uuid.uuid4()),
                        "code": code,
                        "plan": body.plan,
                        "duration_days": body.duration_days,
                        "status": "unused",
                        "note": (body.note or "").strip() or None,
                        "created_at": now_iso,
                    }
                ).execute()
                if res.data:
                    created.append(res.data[0])
                break
            except Exception:
                continue

    return {
        "success": True,
        "count": len(created),
        "codes": [c["code"] for c in created],
        "items": created,
    }


@router.get("/admin/codes")
async def admin_list_codes(
    status: Optional[Literal["unused", "redeemed", "revoked"]] = None,
    limit: int = Query(default=100, ge=1, le=300),
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    q = db.table("redeem_codes").select("*")
    if status:
        q = q.eq("status", status)
    rows = q.order("created_at", desc=True).limit(limit).execute().data
    return {"items": rows}


@router.post("/admin/codes/{code}/revoke")
async def admin_revoke_code(
    code: str,
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    clean_code = code.strip().upper()
    res = (
        db.table("redeem_codes")
        .update({"status": "revoked"})
        .eq("code", clean_code)
        .eq("status", "unused")
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="找不到可作廢的未使用序號")
    return {"success": True, "item": res.data[0]}


@router.get("/admin/reports")
async def admin_list_reports(
    status: Optional[Literal["pending", "approved", "rejected"]] = None,
    limit: int = Query(default=100, ge=1, le=300),
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    q = db.table("manual_payment_reports").select("*")
    if status:
        q = q.eq("status", status)
    rows = q.order("created_at", desc=True).limit(limit).execute().data
    return {"items": rows}


@router.post("/admin/reports/{report_id}/approve")
async def admin_approve_report(
    report_id: str,
    body: AdminApproveReportRequest,
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    rows = db.table("manual_payment_reports").select("*").eq("id", report_id).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="找不到該筆付款回報")
    report = rows[0]
    if report.get("status") != "pending":
        raise HTTPException(status_code=409, detail=f"此回報已處理（狀態：{report.get('status')}）")

    now = _now_utc()
    plan: Literal["standard", "pro"] = "pro" if report.get("plan") == "pro" else "standard"
    user_key = str(report.get("user_key") or "").strip().lower()
    issued_code = _generate_redeem_code(plan, prefix_override="OT-TRF")

    # 1. 原子更新回報狀態為 approved，避免重複核准加天數
    updated_rep = (
        db.table("manual_payment_reports")
        .update(
            {
                "status": "approved",
                "issued_code": issued_code,
                "reviewed_at": now.isoformat(),
            }
        )
        .eq("id", report_id)
        .eq("status", "pending")
        .execute()
    )
    if not updated_rep.data:
        raise HTTPException(status_code=409, detail="此回報已被其他操作處理")

    # 2. 寫入一筆已核銷紀錄至 redeem_codes 留存稽核軌跡
    try:
        db.table("redeem_codes").insert(
            {
                "id": str(uuid.uuid4()),
                "code": issued_code,
                "plan": plan,
                "duration_days": body.duration_days,
                "status": "redeemed",
                "note": f"轉帳核准自動開通 ({report.get('payment_method')}:{report.get('account_last5')})",
                "redeemed_by": user_key,
                "redeemed_at": now.isoformat(),
                "created_at": now.isoformat(),
            }
        ).execute()
    except Exception:
        pass

    # 3. 立即幫使用者延長會員效期
    membership = _extend_membership(
        db=db,
        user_key=user_key,
        plan=plan,
        duration_days=body.duration_days,
        order_ref=issued_code,
    )

    return {
        "success": True,
        "issued_code": issued_code,
        "report": updated_rep.data[0],
        "membership": membership,
    }


@router.post("/admin/reports/{report_id}/reject")
async def admin_reject_report(
    report_id: str,
    _=Depends(_verify_admin),
    db=Depends(get_db),
):
    updated = (
        db.table("manual_payment_reports")
        .update(
            {
                "status": "rejected",
                "reviewed_at": _now_utc().isoformat(),
            }
        )
        .eq("id", report_id)
        .eq("status", "pending")
        .execute()
    )
    if not updated.data:
        raise HTTPException(status_code=404, detail="找不到待審核的付款回報")
    return {"success": True, "report": updated.data[0]}
