import time
from typing import Dict, Optional, Tuple
from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from app.core.auth import verify_google_id_token

# 頻率階梯 (60 秒內允許的最大請求次數)
TIER_LIMITS = {
    "visitor": 30,        # 未登入訪客 (依 IP 限流)
    "authenticated": 120, # 已登入 Google 使用者 (依 Google sub 限流)
    "pro": 600,           # Pro 會員 / 高頻交易者
}

WINDOW_SECONDS = 60
REDEEM_LIMIT_MAX = 5
REDEEM_WINDOW_SECONDS = 60
REPORT_LIMIT_MAX = 3
REPORT_WINDOW_SECONDS = 600
ADMIN_FAIL_MAX = 5
ADMIN_LOCKOUT_SECONDS = 900

# 記憶體存儲結構: key -> (count, reset_timestamp)
_rate_limit_store: Dict[str, Tuple[int, float]] = {}
_strict_limit_store: Dict[str, Tuple[int, float]] = {}
_admin_fail_store: Dict[str, Tuple[int, float]] = {}
_last_cleanup = time.time()


def reset_rate_limit_stores() -> None:
    """供自動化單元測試重置記憶體限流計數器。"""
    _rate_limit_store.clear()
    _strict_limit_store.clear()
    _admin_fail_store.clear()


def _cleanup_stale(now: float) -> None:
    global _last_cleanup, _rate_limit_store, _strict_limit_store, _admin_fail_store
    if now - _last_cleanup < 180:  # 每 3 分鐘清理過期 Key
        return
    _last_cleanup = now
    _rate_limit_store = {
        k: (cnt, exp) for k, (cnt, exp) in _rate_limit_store.items() if exp > now
    }
    _strict_limit_store = {
        k: (cnt, exp) for k, (cnt, exp) in _strict_limit_store.items() if exp > now
    }
    _admin_fail_store = {
        k: (cnt, exp) for k, (cnt, exp) in _admin_fail_store.items() if exp > now
    }


def get_client_ip(request: Request) -> str:
    """
    取得真實來源 IP：優先信任邊緣代理標頭，取 X-Forwarded-For 最末端（由最鄰近反向代理附加，防客戶端偽造首個 IP）。
    """
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    if cf_ip:
        return cf_ip
    real_ip = (request.headers.get("x-real-ip") or "").strip()
    if real_ip:
        return real_ip
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            return parts[-1]
    client = request.client
    return client.host if client else "127.0.0.1"


def check_strict_limit(
    bucket: str,
    ip: str,
    max_requests: int,
    window_seconds: int,
    now: Optional[float] = None,
) -> Tuple[bool, int]:
    """檢查高風險端點的嚴格限流，回傳 (是否允許, 剩餘秒數)。"""
    ts = now if now is not None else time.time()
    key = f"{bucket}:{ip}"
    rec = _strict_limit_store.get(key)
    if not rec or rec[1] <= ts:
        _strict_limit_store[key] = (1, ts + window_seconds)
        return True, 0
    cnt, exp = rec
    cnt += 1
    _strict_limit_store[key] = (cnt, exp)
    if cnt > max_requests:
        return False, max(1, int(exp - ts))
    return True, 0


def is_admin_locked_out(ip: str, now: Optional[float] = None) -> Tuple[bool, int]:
    """檢查該 IP 是否因管理員驗證失敗過多而處於鎖定期。"""
    ts = now if now is not None else time.time()
    rec = _admin_fail_store.get(ip)
    if not rec:
        return False, 0
    fails, exp = rec
    if exp <= ts:
        _admin_fail_store.pop(ip, None)
        return False, 0
    if fails >= ADMIN_FAIL_MAX:
        return True, max(1, int(exp - ts))
    return False, 0


def record_admin_auth_result(ip: str, status_code: int, now: Optional[float] = None) -> None:
    """根據管理員端點回應碼累積 401 失敗次數，或於 200 成功時清除鎖定。"""
    ts = now if now is not None else time.time()
    if status_code == 200:
        _admin_fail_store.pop(ip, None)
        return
    if status_code == 401:
        rec = _admin_fail_store.get(ip)
        if not rec or rec[1] <= ts:
            _admin_fail_store[ip] = (1, ts + ADMIN_LOCKOUT_SECONDS)
        else:
            fails, exp = rec
            _admin_fail_store[ip] = (fails + 1, exp)


def _too_many_requests(message: str, retry_after: int, limit: int) -> JSONResponse:
    return JSONResponse(
        status_code=429,
        content={
            "error": "rate_limit_exceeded",
            "message": message,
            "detail": message,
            "retry_after": retry_after,
        },
        headers={
            "X-RateLimit-Limit": str(limit),
            "X-RateLimit-Remaining": "0",
            "Retry-After": str(retry_after),
        },
    )


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        method = request.method.upper()

        # 忽略健康檢查、文件與 WebSocket 端點
        if (
            path == "/health"
            or path.startswith("/docs")
            or path.startswith("/openapi")
            or path.startswith("/ws")
            or not path.startswith("/api/")
        ):
            return await call_next(request)

        now = time.time()
        _cleanup_stale(now)
        ip = get_client_ip(request)

        # 1. 高風險端點嚴格防暴力破解 / 防洗單限流（優先於一般階梯限流）
        is_admin_path = path.startswith("/api/v1/billing/admin/")
        if is_admin_path and method != "OPTIONS":
            locked, retry_sec = is_admin_locked_out(ip, now)
            if locked:
                return _too_many_requests(
                    "管理員驗證失敗次數過多，請 15 分鐘後再試",
                    retry_sec,
                    ADMIN_FAIL_MAX,
                )

        if path == "/api/v1/billing/redeem" and method == "POST":
            ok, retry_sec = check_strict_limit("redeem", ip, REDEEM_LIMIT_MAX, REDEEM_WINDOW_SECONDS, now)
            if not ok:
                return _too_many_requests(
                    f"序號兌換嘗試過於頻繁，請等待 {retry_sec} 秒後再試",
                    retry_sec,
                    REDEEM_LIMIT_MAX,
                )

        if path == "/api/v1/billing/report" and method == "POST":
            ok, retry_sec = check_strict_limit("report", ip, REPORT_LIMIT_MAX, REPORT_WINDOW_SECONDS, now)
            if not ok:
                return _too_many_requests(
                    f"付款回報送出過於頻繁，請等待 {retry_sec} 秒後再試",
                    retry_sec,
                    REPORT_LIMIT_MAX,
                )

        # 2. 一般 API 請求階梯限流 (Bearer JWT -> sub, 否則 -> IP)
        auth_header = request.headers.get("authorization") or ""
        token = ""
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()

        user = verify_google_id_token(token) if token else None

        if user:
            limit = TIER_LIMITS.get(user.role, TIER_LIMITS["authenticated"])
            key = f"usr_{user.sub}"
        else:
            limit = TIER_LIMITS["visitor"]
            key = f"ip_{ip}"

        record = _rate_limit_store.get(key)
        if not record or record[1] <= now:
            reset_at = now + WINDOW_SECONDS
            _rate_limit_store[key] = (1, reset_at)
            remaining = limit - 1
            reset_sec = int(reset_at)
        else:
            count, reset_at = record
            count += 1
            _rate_limit_store[key] = (count, reset_at)
            remaining = max(0, limit - count)
            reset_sec = int(reset_at)

            if count > limit:
                retry_after = max(1, int(reset_at - now))
                return _too_many_requests(
                    f"API 請求頻率超過上限（上限 {limit} 次/分鐘），請等待 {retry_after} 秒後重試。登入帳號可獲取更高額度。",
                    retry_after,
                    limit,
                )

        response = await call_next(request)
        if is_admin_path and method != "OPTIONS":
            record_admin_auth_result(ip, response.status_code, now)
        response.headers["X-RateLimit-Limit"] = str(limit)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(reset_sec)
        return response
