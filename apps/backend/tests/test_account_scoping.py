"""每個帳號只能讀寫自己的持股與 LINE 連結。執行: python -m unittest discover -s tests"""
import asyncio
import importlib
import importlib.util
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from tests.test_security import _install_stubs_if_missing

_install_stubs_if_missing()


def _install_extra_stubs() -> None:
    """補上 simulator / line 模組在測試中會 import、但不需要真的執行的部分"""
    if importlib.util.find_spec("httpx") is None and "httpx" not in sys.modules:
        sys.modules["httpx"] = types.ModuleType("httpx")
    schemas = sys.modules["app.models.schemas"]
    for name in ("SimPortfolio", "SimPortfolioCreate", "SimTradeRequest", "SimTransaction"):
        if not hasattr(schemas, name):
            setattr(schemas, name, type(name, (), {}))
    # simulator 只在 AI 覆盤時用到 gemini：載入時暫時替代，載入後還原，不影響其他測試
    gemini = types.ModuleType("app.services.gemini")
    gemini.gemini_service = types.SimpleNamespace()
    with mock.patch.dict(sys.modules, {"app.services.gemini": gemini}):
        simulator = importlib.import_module("app.api.v1.simulator")
    sys.modules["app.api.v1.simulator"] = simulator


_install_extra_stubs()


class FakeDb:
    """以記憶體模擬 app.core.db 的鏈式介面"""

    _PK = {"line_links": "user_id", "line_bind_codes": "user_id"}

    def __init__(self):
        self.tables = {}

    def table(self, name):
        return _Query(self.tables.setdefault(name, []), self._PK.get(name, "id"))


class _Query:
    def __init__(self, rows, pk):
        self.rows, self.pk, self.op, self.payload, self.filters, self.sort = rows, pk, "select", None, [], None

    def select(self, *_):
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def upsert(self, payload, on_conflict=None):
        self.op, self.payload = "upsert", payload
        return self

    def delete(self):
        self.op = "delete"
        return self

    def eq(self, col, val):
        self.filters.append((col, val))
        return self

    def order(self, col, desc=False):
        self.sort = (col, desc)
        return self

    def execute(self):
        hit = [r for r in self.rows if all(r.get(c) == v for c, v in self.filters)]
        if self.op == "insert":
            self.rows.append(dict(self.payload))
            hit = [self.rows[-1]]
        elif self.op == "upsert":
            self.rows[:] = [r for r in self.rows if r[self.pk] != self.payload[self.pk]]
            self.rows.append(dict(self.payload))
            hit = [self.rows[-1]]
        elif self.op == "update":
            for r in hit:
                r.update(self.payload)
        elif self.op == "delete":
            self.rows[:] = [r for r in self.rows if r not in hit]
        if self.sort:
            hit = sorted(hit, key=lambda r: r[self.sort[0]], reverse=self.sort[1])
        return types.SimpleNamespace(data=[dict(r) for r in hit])


def run(coro):
    return asyncio.run(coro)


class AccountScopingTest(unittest.TestCase):
    def setUp(self):
        self.portfolio = importlib.import_module("app.api.v1.portfolio")
        self.simulator = importlib.import_module("app.api.v1.simulator")
        self.line = importlib.import_module("app.api.v1.line")
        auth = importlib.import_module("app.core.auth")
        self.http_exc = sys.modules["fastapi"].HTTPException
        self.alice = auth.AuthUser(id="usr_a", sub="a", email="a@example.com")
        self.bob = auth.AuthUser(id="usr_b", sub="b", email="b@example.com")
        self.db = FakeDb()

        async def names():
            return {}

        async def no_quote(_symbol):
            return None

        async def failing_quote(_symbol):
            raise RuntimeError("no quote in tests")

        md = types.SimpleNamespace(
            tw_name_map=names, get_quote=no_quote, split_symbol=lambda s: (s, "TW" if s[:1].isdigit() else "US")
        )
        holding = lambda **kw: types.SimpleNamespace(**kw)  # noqa: E731
        for target, attr, value in (
            (self.portfolio, "market_data", md),
            (self.portfolio, "get_quote", failing_quote),
            (self.portfolio, "PortfolioHolding", holding),
            (self.portfolio, "PortfolioTransaction", holding),
            (self.simulator, "market_data", md),
            (self.simulator, "SimTransaction", holding),
            (self.line, "get_settings", lambda: types.SimpleNamespace(line_link_secret="s3cret")),
        ):
            patcher = mock.patch.object(target, attr, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _buy(self, user, symbol, shares=1000):
        tx = types.SimpleNamespace(
            symbol=symbol, market=types.SimpleNamespace(value="TW"), type=types.SimpleNamespace(value="BUY"),
            price=10.0, shares=shares, fee=0, tax=0, date="2026-01-02",
        )
        return run(self.portfolio.record_transaction(tx, user=user, db=self.db))

    def _symbols(self, user):
        return [h.symbol for h in run(self.portfolio.get_holdings(user=user, db=self.db))]

    def test_portfolio_is_private_to_each_account(self):
        self._buy(self.alice, "1111")
        self._buy(self.bob, "2222")
        self.assertEqual(self._symbols(self.alice), ["1111"])
        self.assertEqual(self._symbols(self.bob), ["2222"])
        self.assertEqual([t.symbol for t in run(self.portfolio.get_transactions(user=self.bob, db=self.db))], ["2222"])

        # 刪別人的標的不會動到別人的資料
        run(self.portfolio.delete_holding("1111", user=self.bob, db=self.db))
        self.assertEqual(self._symbols(self.alice), ["1111"])

    def test_unowned_rows_are_visible_to_nobody(self):
        self._buy(self.alice, "1111")
        self.db.tables["portfolio_transactions"][0]["user_id"] = "public"
        admin = self.alice.model_copy(update={"role": "admin"}) if hasattr(self.alice, "model_copy") else self.alice
        self.assertEqual(self._symbols(admin), [])

    def _sim(self, user, name):
        body = types.SimpleNamespace(name=name, initial_cash=1_000_000.0)
        return run(self.simulator.create_portfolio(body, user=user, db=self.db))["id"]

    def _trade(self, user, pid, symbol="1111"):
        req = types.SimpleNamespace(
            type=types.SimpleNamespace(value="BUY"), action=None, shares=100, price=10.0, symbol=symbol,
            reason=None, portfolio_id=pid,
        )
        return run(self.simulator.execute_trade_body(req, user=user, db=self.db))

    def test_simulator_is_private_to_each_account(self):
        pid = self._sim(self.alice, "A")
        self._trade(self.alice, pid)
        self.assertEqual(len(run(self.simulator.get_portfolios(user=self.alice, db=self.db))), 1)
        self.assertEqual(run(self.simulator.get_portfolios(user=self.bob, db=self.db)), [])

        for attempt in (
            lambda: self._trade(self.bob, pid),
            lambda: run(self.simulator.get_transactions(pid, user=self.bob, db=self.db)),
            lambda: run(self.simulator.get_performance(pid, user=self.bob, db=self.db)),
            lambda: run(self.simulator.request_review(pid, user=self.bob, db=self.db, x_gemini_key=None)),
            lambda: run(self.simulator.toggle_ai_auto_trade(pid, user=self.bob, db=self.db)),
        ):
            with self.assertRaises(self.http_exc) as ctx:
                attempt()
            self.assertEqual(ctx.exception.status_code, 404)
        self.assertEqual(len(self.db.tables["sim_transactions"]), 1)

    def _bind(self, code, line_id):
        body = types.SimpleNamespace(code=code, line_user_id=line_id)
        return run(self.line.redeem_bind_code(body, db=self.db))["linked"]

    def _line_holdings(self, line_id):
        return run(self.line.holdings_by_line_user(types.SimpleNamespace(line_user_id=line_id), db=self.db))

    def test_line_link_reaches_only_the_owner(self):
        self._buy(self.alice, "1111")
        self._buy(self.bob, "2222")
        self._trade(self.alice, self._sim(self.alice, "A"), symbol="3333")
        code = run(self.line.create_bind_code(user=self.alice, db=self.db))["code"]
        self.assertFalse(self._bind("WRONG234", "U_alice"))
        self.assertTrue(self._bind(code.lower(), "U_alice"))
        self.assertFalse(self._bind(code, "U_stranger"), "a code works only once")

        got = self._line_holdings("U_alice")
        self.assertTrue(got["linked"])
        self.assertEqual({h["symbol"] for h in got["holdings"]}, {"1111", "3333"})
        self.assertEqual(self._line_holdings("U_stranger"), {"linked": False, "holdings": []})
        self.assertTrue(run(self.line.get_link(user=self.alice, db=self.db))["linked"])
        self.assertFalse(run(self.line.get_link(user=self.bob, db=self.db))["linked"])

        run(self.line.delete_link(user=self.alice, db=self.db))
        self.assertFalse(self._line_holdings("U_alice")["linked"])

    def test_expired_code_and_relink(self):
        code = run(self.line.create_bind_code(user=self.alice, db=self.db))["code"]
        self.db.tables["line_bind_codes"][0]["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)
        self.assertFalse(self._bind(code, "U_1"))

        for user in (self.alice, self.bob):
            code = run(self.line.create_bind_code(user=user, db=self.db))["code"]
            self.assertTrue(self._bind(code, "U_1"))
        links = self.db.tables["line_links"]
        self.assertEqual([(r["user_id"], r["line_user_id"]) for r in links], [("usr_b", "U_1")])

    def test_internal_endpoints_need_the_shared_secret(self):
        for given in (None, "", "wrong"):
            with self.assertRaises(self.http_exc) as ctx:
                self.line._verify_link_secret(given)
            self.assertEqual(ctx.exception.status_code, 401)
        self.line._verify_link_secret("s3cret")
        with mock.patch.object(self.line, "get_settings", lambda: types.SimpleNamespace(line_link_secret="")):
            with self.assertRaises(self.http_exc) as ctx:
                self.line._verify_link_secret("")
            self.assertEqual(ctx.exception.status_code, 503)


class TokenAudienceTest(unittest.TestCase):
    def setUp(self):
        self.auth = importlib.import_module("app.core.auth")
        self.auth._ACCESS_TOKEN_CACHE.clear()

    def _verify(self, info, client_id="site-client"):
        resp = types.SimpleNamespace(status_code=200, json=lambda: info)
        fake_httpx = types.SimpleNamespace(post=lambda *a, **k: resp)
        settings = types.SimpleNamespace(google_client_id=client_id, admin_email="")
        with mock.patch.object(self.auth, "httpx", fake_httpx), mock.patch.object(
            self.auth, "get_settings", lambda: settings
        ):
            return self.auth.verify_google_id_token("opaque-access-token")

    def test_access_token_must_be_issued_to_this_site(self):
        info = {"aud": "site-client", "sub": "1", "email": "a@example.com", "email_verified": "true", "expires_in": "3000"}
        self.assertIsNone(self._verify({**info, "aud": "another-app"}))
        self.assertIsNone(self._verify({**info, "email_verified": "false"}))
        self.assertIsNone(self._verify(info, client_id=""))
        self.assertEqual(self._verify(info).sub, "1")


if __name__ == "__main__":
    unittest.main()
