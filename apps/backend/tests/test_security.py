import ast
import asyncio
import importlib
from pathlib import Path
import sys
import types
import unittest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _install_stubs_if_missing() -> None:
    """若本機全域 Python 未安裝 fastapi/pydantic 等套件，注入輕量 Stub 以實測真實商業邏輯函式。"""
    if "pydantic_settings" not in sys.modules:
        ps = types.ModuleType("pydantic_settings")

        class _BaseSettings:
            def __init__(self, **kwargs):
                for cls in reversed(type(self).__mro__):
                    for k, v in cls.__dict__.items():
                        if not k.startswith("_") and not callable(v) and k != "model_config":
                            setattr(self, k, v)
                for k, v in kwargs.items():
                    setattr(self, k, v)

        ps.BaseSettings = _BaseSettings
        sys.modules["pydantic_settings"] = ps

    if "pydantic" not in sys.modules:
        pyd = types.ModuleType("pydantic")

        class _BaseModel:
            def __init__(self, **kwargs):
                for k, v in kwargs.items():
                    setattr(self, k, v)

        def _field(default=None, **kwargs):
            return default

        pyd.BaseModel = _BaseModel
        pyd.Field = _field
        sys.modules["pydantic"] = pyd

    if "fastapi" not in sys.modules:
        fa = types.ModuleType("fastapi")
        fa_sec = types.ModuleType("fastapi.security")

        class _HTTPException(Exception):
            def __init__(self, status_code: int, detail: str = "", headers=None):
                super().__init__(detail)
                self.status_code = status_code
                self.detail = detail
                self.headers = headers or {}

        class _APIRouter:
            def _dec(self, *args, **kwargs):
                return lambda fn: fn

            get = post = put = patch = delete = _dec

        class _Request:
            def __init__(self, headers=None, host="127.0.0.1"):
                self.headers = {k.lower(): v for k, v in (headers or {}).items()}
                self.client = types.SimpleNamespace(host=host)

        fa.APIRouter = _APIRouter
        fa.Depends = lambda x=None: x
        fa.Header = lambda default=None, **kwargs: default
        fa.HTTPException = _HTTPException
        fa.Query = lambda default=None, **kwargs: default
        fa.Request = _Request
        fa.Security = lambda x=None: x
        fa.status = types.SimpleNamespace(HTTP_401_UNAUTHORIZED=401)
        fa_sec.HTTPBearer = lambda auto_error=False: None
        fa_sec.HTTPAuthorizationCredentials = object
        sys.modules["fastapi"] = fa
        sys.modules["fastapi.security"] = fa_sec

    if "starlette.middleware.base" not in sys.modules:
        st = types.ModuleType("starlette")
        st_mw = types.ModuleType("starlette.middleware")
        st_mwb = types.ModuleType("starlette.middleware.base")
        st_resp = types.ModuleType("starlette.responses")

        class _BaseHTTPMiddleware:
            pass

        class _JSONResponse:
            def __init__(self, status_code=200, content=None, headers=None):
                self.status_code = status_code
                self.content = content
                self.headers = headers or {}

        st_mwb.BaseHTTPMiddleware = _BaseHTTPMiddleware
        st_resp.JSONResponse = _JSONResponse
        sys.modules["starlette"] = st
        sys.modules["starlette.middleware"] = st_mw
        sys.modules["starlette.middleware.base"] = st_mwb
        sys.modules["starlette.responses"] = st_resp

    if "google.oauth2" not in sys.modules:
        g = types.ModuleType("google")
        g_auth = types.ModuleType("google.auth")
        g_trans = types.ModuleType("google.auth.transport")
        g_req = types.ModuleType("google.auth.transport.requests")
        g_oauth = types.ModuleType("google.oauth2")
        g_id = types.ModuleType("google.oauth2.id_token")
        g_req.Request = lambda: None
        g_id.verify_oauth2_token = lambda *a, **kw: {}
        g_oauth.id_token = g_id
        sys.modules["google"] = g
        sys.modules["google.auth"] = g_auth
        sys.modules["google.auth.transport"] = g_trans
        sys.modules["google.auth.transport.requests"] = g_req
        sys.modules["google.oauth2"] = g_oauth
        sys.modules["google.oauth2.id_token"] = g_id

    for db_mod in ("psycopg", "psycopg.rows", "psycopg_pool"):
        if db_mod not in sys.modules:
            m = types.ModuleType(db_mod)
            if db_mod == "psycopg.rows":
                m.dict_row = None
            elif db_mod == "psycopg_pool":
                m.ConnectionPool = type("ConnectionPool", (), {"check_connection": None})
            sys.modules[db_mod] = m

    for app_stub in ("app.api.v1.stocks", "app.services.market_data", "app.models.schemas"):
        if app_stub not in sys.modules:
            m = types.ModuleType(app_stub)
            if app_stub == "app.api.v1.stocks":
                m.get_quote = lambda sym: None
            elif app_stub == "app.models.schemas":
                for sym in (
                    "PnLSummary",
                    "PortfolioHolding",
                    "PortfolioTransaction",
                    "PortfolioTxCreate",
                ):
                    setattr(m, sym, type(sym, (), {}))
                m.TransactionType = types.SimpleNamespace(
                    BUY=types.SimpleNamespace(value="BUY"),
                    SELL=types.SimpleNamespace(value="SELL"),
                )
            sys.modules[app_stub] = m


_install_stubs_if_missing()


class SecurityHardeningTests(unittest.TestCase):
    def test_config_defaults_are_production_safe(self):
        cfg_mod = importlib.import_module("app.core.config")
        settings = cfg_mod.Settings()
        self.assertFalse(settings.debug, "Production config must default debug=False")
        origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
        self.assertNotIn("*", origins)
        self.assertIn("https://stock-green-ten.vercel.app", origins)

    def test_main_cors_docs_and_security_headers(self):
        src = (BACKEND_ROOT / "app" / "main.py").read_text(encoding="utf-8")
        self.assertNotIn('allow_origins=["*"]', src)
        self.assertIn('docs_url="/docs" if _settings.debug else None', src)
        self.assertIn('redoc_url="/redoc" if _settings.debug else None', src)
        self.assertIn('openapi_url="/openapi.json" if _settings.debug else None', src)
        for header in ("X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Cache-Control"):
            self.assertIn(header, src)

    def test_rate_limit_ip_parsing_and_brute_force_guards(self):
        rl = importlib.import_module("app.core.rate_limit")
        rl.reset_rate_limit_stores()

        # X-Forwarded-For spoofing defense: last hop wins when cf-connecting-ip/x-real-ip absent
        req = sys.modules["fastapi"].Request(
            headers={"x-forwarded-for": "1.2.3.4, 203.0.113.9"},
            host="10.0.0.1",
        )
        self.assertEqual(rl.get_client_ip(req), "203.0.113.9")

        req_cf = sys.modules["fastapi"].Request(
            headers={"cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "1.2.3.4"},
        )
        self.assertEqual(rl.get_client_ip(req_cf), "198.51.100.7")

        # Redeem limit: 5 allowed, 6th blocked
        ip = "203.0.113.50"
        for i in range(5):
            ok, _ = rl.check_strict_limit("redeem", ip, rl.REDEEM_LIMIT_MAX, rl.REDEEM_WINDOW_SECONDS, now=1000.0)
            self.assertTrue(ok, f"Attempt {i+1} should be allowed")
        ok, retry = rl.check_strict_limit("redeem", ip, rl.REDEEM_LIMIT_MAX, rl.REDEEM_WINDOW_SECONDS, now=1001.0)
        self.assertFalse(ok)
        self.assertGreater(retry, 0)

        # Report limit: 3 allowed, 4th blocked
        for i in range(3):
            ok, _ = rl.check_strict_limit("report", ip, rl.REPORT_LIMIT_MAX, rl.REPORT_WINDOW_SECONDS, now=1000.0)
            self.assertTrue(ok)
        ok, _ = rl.check_strict_limit("report", ip, rl.REPORT_LIMIT_MAX, rl.REPORT_WINDOW_SECONDS, now=1001.0)
        self.assertFalse(ok)

        # Admin 401 brute-force lockout on 5 failures
        admin_ip = "203.0.113.88"
        for _ in range(5):
            rl.record_admin_auth_result(admin_ip, 401, now=2000.0)
        locked, _ = rl.is_admin_locked_out(admin_ip, now=2005.0)
        self.assertTrue(locked)
        rl.record_admin_auth_result(admin_ip, 200, now=2010.0)
        locked_after_ok, _ = rl.is_admin_locked_out(admin_ip, now=2011.0)
        self.assertFalse(locked_after_ok)

    def test_billing_idor_and_sanitization(self):
        billing = importlib.import_module("app.api.v1.billing")
        auth_mod = importlib.import_module("app.core.auth")
        http_exc = sys.modules["fastapi"].HTTPException

        # Reject enumerable or spoofed keys for unauthenticated requests
        for bad_key in ("", "V123456", "victim@gmail.com", "usr_1234", "guest_short"):
            with self.assertRaises(http_exc) as ctx:
                billing._resolve_user_key(bad_key, None)
            self.assertEqual(ctx.exception.status_code, 401)

        # Accept high-entropy guest key
        valid_guest = "guest_0123456789abcdef01234567"
        self.assertEqual(billing._resolve_user_key(valid_guest.upper(), None), valid_guest)

        # Authenticated Google user overrides any client-supplied user_key
        fake_user = auth_mod.AuthUser(id="usr_abc", sub="google_sub_999", email="u@example.com", role="free")
        resolved = billing._resolve_user_key("guest_0123456789abcdef01234567", fake_user)
        self.assertEqual(resolved, "google:google_sub_999")

        # Sanitization strips contact_email and masks account_last5
        sanitized = billing._sanitize_report_for_user(
            {
                "id": "rep-1",
                "plan": "pro",
                "amount": 299,
                "payment_method": "bank",
                "account_last5": "12345",
                "contact_email": "secret@example.com",
                "status": "pending",
                "issued_code": None,
                "created_at": "2026-12-05T12:00:00Z",
            }
        )
        self.assertNotIn("contact_email", sanitized)
        self.assertEqual(sanitized["account_last5"], "**345")

    def test_billing_switch_blocks_new_payments_by_default(self):
        billing = importlib.import_module("app.api.v1.billing")
        cfg_mod = importlib.import_module("app.core.config")
        http_exc = sys.modules["fastapi"].HTTPException

        orig_get_settings = billing.get_settings
        try:
            billing.get_settings = lambda: cfg_mod.Settings(billing_enabled=False)
            for endpoint in (billing.redeem_code, billing.submit_manual_payment_report):
                with self.assertRaises(http_exc) as ctx:
                    asyncio.run(endpoint(body=None, user=None, db=None))
                self.assertEqual(ctx.exception.status_code, 403)

            billing.get_settings = lambda: cfg_mod.Settings(billing_enabled=True)
            billing._require_billing_enabled()
        finally:
            billing.get_settings = orig_get_settings

    def test_portfolio_auth_and_tenant_scoping(self):
        portfolio_src = (BACKEND_ROOT / "app" / "api" / "v1" / "portfolio.py").read_text(encoding="utf-8")
        tree = ast.parse(portfolio_src)
        fn_map = {node.name: node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}

        # record_transaction & delete_holding must depend on get_current_user
        for mut_fn in ("record_transaction", "delete_holding"):
            fn_src = ast.get_source_segment(portfolio_src, fn_map[mut_fn])
            self.assertIn("get_current_user", fn_src, f"{mut_fn} must require get_current_user")

        del_src = ast.get_source_segment(portfolio_src, fn_map["delete_holding"])
        self.assertIn('.eq("user_id", user.id)', del_src, "delete_holding must scope delete by user_id")

        port_mod = importlib.import_module("app.api.v1.portfolio")
        self.assertIsNone(port_mod._fetch_scoped_transactions(None, None, None))
        self.assertFalse(port_mod._is_valid_admin_key("wrong"))

    def test_revenuecat_iap_webhook_auth_idempotency_and_refund(self):
        billing = importlib.import_module("app.api.v1.billing")
        cfg_mod = importlib.import_module("app.core.config")
        http_exc = sys.modules["fastapi"].HTTPException

        # Stub get_settings on billing module
        orig_get_settings = billing.get_settings
        try:
            billing.get_settings = lambda: cfg_mod.Settings(revenuecat_webhook_auth="")
            with self.assertRaises(http_exc) as ctx:
                billing._verify_revenuecat_webhook("Bearer anything")
            self.assertEqual(ctx.exception.status_code, 503)

            billing.get_settings = lambda: cfg_mod.Settings(revenuecat_webhook_auth="rc_secret_xyz")
            with self.assertRaises(http_exc) as ctx:
                billing._verify_revenuecat_webhook("Bearer wrong_secret")
            self.assertEqual(ctx.exception.status_code, 401)

            billing._verify_revenuecat_webhook("Bearer rc_secret_xyz")
            billing._verify_revenuecat_webhook("rc_secret_xyz")
        finally:
            billing.get_settings = orig_get_settings

        # Plan mapping check
        self.assertEqual(billing._map_iap_plan("omnitick_pro_monthly", []), "pro")
        self.assertEqual(billing._map_iap_plan("omnitick_standard_monthly", []), "standard")
        self.assertEqual(billing._map_iap_plan("tier_m", ["pro_access"]), "pro")

        # In-memory fake DB matching chainable db.table(...).select/insert/update/upsert/eq/execute
        tables = {"iap_webhook_events": [], "user_memberships": []}

        class _FakeResult:
            def __init__(self, data):
                self.data = data

        class _FakeQuery:
            def __init__(self, name):
                self.name = name
                self.op = "select"
                self.payload = None
                self.filters = []
                self.conflict = None

            def select(self, *_):
                self.op = "select"
                return self

            def insert(self, payload):
                self.op = "insert"
                self.payload = payload
                return self

            def update(self, payload):
                self.op = "update"
                self.payload = payload
                return self

            def upsert(self, payload, on_conflict=None):
                self.op = "upsert"
                self.payload = payload
                self.conflict = on_conflict
                return self

            def eq(self, col, val):
                self.filters.append((col, val))
                return self

            def _matches(self, row):
                return all(row.get(c) == v for c, v in self.filters)

            def execute(self):
                rows = tables[self.name]
                if self.op == "select":
                    return _FakeResult([r for r in rows if self._matches(r)])
                if self.op == "insert":
                    rows.append(dict(self.payload))
                    return _FakeResult([self.payload])
                if self.op == "upsert":
                    key_col = self.conflict or "id"
                    for i, r in enumerate(rows):
                        if r.get(key_col) == self.payload.get(key_col):
                            rows[i] = dict(self.payload)
                            return _FakeResult([rows[i]])
                    rows.append(dict(self.payload))
                    return _FakeResult([self.payload])
                if self.op == "update":
                    updated = []
                    for r in rows:
                        if self._matches(r):
                            r.update(self.payload)
                            updated.append(r)
                    return _FakeResult(updated)
                return _FakeResult([])

        class _FakeDb:
            def table(self, name):
                return _FakeQuery(name)

        fake_db = _FakeDb()
        future_ms = 4102444800000  # 2100-01-01T00:00:00Z
        ev = {
            "id": "evt-1001",
            "type": "INITIAL_PURCHASE",
            "app_user_id": "google:1234567890",
            "product_id": "omnitick_pro_monthly",
            "store": "APP_STORE",
            "transaction_id": "tx-apple-1",
            "expiration_at_ms": future_ms,
        }
        r1 = billing.process_revenuecat_event(ev, fake_db)
        self.assertTrue(r1["handled"])
        self.assertEqual(len(tables["user_memberships"]), 1)
        self.assertEqual(tables["user_memberships"][0]["plan"], "pro")
        self.assertEqual(tables["user_memberships"][0]["status"], "active")

        # Duplicate event_id must be ignored idempotently
        r2 = billing.process_revenuecat_event(ev, fake_db)
        self.assertTrue(r2["duplicate"])
        self.assertEqual(len(tables["iap_webhook_events"]), 1)

        # Refund event revokes access immediately
        refund_ev = {
            "id": "evt-1002",
            "type": "REFUND",
            "app_user_id": "google:1234567890",
            "product_id": "omnitick_pro_monthly",
            "store": "APP_STORE",
        }
        billing.process_revenuecat_event(refund_ev, fake_db)
        self.assertEqual(tables["user_memberships"][0]["status"], "revoked")


if __name__ == "__main__":
    unittest.main()
