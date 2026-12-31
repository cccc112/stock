-- 資料表定義：欄位與 API 程式碼 (app/api/v1/*) 實際使用的欄位一致。
-- 皆為 IF NOT EXISTS，後端啟動時會自動執行，可重複執行。

CREATE TABLE IF NOT EXISTS watchlist (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol      VARCHAR(20) NOT NULL UNIQUE,
  market      VARCHAR(10) NOT NULL CHECK (market IN ('TW', 'US')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portfolio_transactions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol      VARCHAR(20) NOT NULL,
  market      VARCHAR(10) NOT NULL CHECK (market IN ('TW', 'US')),
  type        VARCHAR(10) NOT NULL CHECK (type IN ('BUY', 'SELL')),
  price       NUMERIC(18,4) NOT NULL,
  shares      NUMERIC(18,4) NOT NULL,
  fee         NUMERIC(18,2) NOT NULL DEFAULT 0,
  tax         NUMERIC(18,2) NOT NULL DEFAULT 0,
  "timestamp" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portfolio_tx_symbol ON portfolio_transactions(symbol);
CREATE INDEX IF NOT EXISTS idx_portfolio_tx_ts ON portfolio_transactions("timestamp" DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol      VARCHAR(20) NOT NULL,
  condition   TEXT NOT NULL DEFAULT 'VOLUME_ANOMALY',
  value       TEXT,
  message     TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_alerts_symbol ON alerts(symbol);

CREATE TABLE IF NOT EXISTS sim_portfolios (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name             VARCHAR(100) NOT NULL,
  cash_balance     NUMERIC(18,2) NOT NULL,
  is_ai_auto_trade BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sim_transactions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  portfolio_id UUID NOT NULL REFERENCES sim_portfolios(id) ON DELETE CASCADE,
  symbol       VARCHAR(20) NOT NULL,
  type         VARCHAR(10) NOT NULL CHECK (type IN ('BUY', 'SELL')),
  price        NUMERIC(18,4) NOT NULL,
  shares       NUMERIC(18,4) NOT NULL,
  reason       TEXT,
  "timestamp"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sim_tx_portfolio ON sim_transactions(portfolio_id);

CREATE TABLE IF NOT EXISTS ai_cache (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type        VARCHAR(50) NOT NULL,
  content     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_cache_type ON ai_cache(type, created_at DESC);

CREATE TABLE IF NOT EXISTS market_symbols (
  symbol        VARCHAR(50) PRIMARY KEY,
  name          VARCHAR(255) NOT NULL,
  market        VARCHAR(10) NOT NULL,
  type          VARCHAR(20) NOT NULL,
  listing_date  DATE
);

-- 既有資料庫的升級（上面的 CREATE 對已存在的表不會生效；皆可重複執行）
ALTER TABLE portfolio_transactions ADD COLUMN IF NOT EXISTS fee NUMERIC(18,2) NOT NULL DEFAULT 0;
ALTER TABLE portfolio_transactions ADD COLUMN IF NOT EXISTS tax NUMERIC(18,2) NOT NULL DEFAULT 0;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS value TEXT;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS message TEXT;
ALTER TABLE alerts ALTER COLUMN condition TYPE TEXT;
ALTER TABLE sim_transactions ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE portfolio_transactions ADD COLUMN IF NOT EXISTS user_id VARCHAR(120) NOT NULL DEFAULT 'public';
CREATE INDEX IF NOT EXISTS idx_portfolio_tx_user ON portfolio_transactions(user_id);
ALTER TABLE sim_portfolios ADD COLUMN IF NOT EXISTS user_id VARCHAR(120) NOT NULL DEFAULT 'public';
CREATE INDEX IF NOT EXISTS idx_sim_portfolios_user ON sim_portfolios(user_id);

-- ================= LINE 帳號連結（一個網站帳號對應一個 LINE 帳號） =================
CREATE TABLE IF NOT EXISTS line_links (
  user_id       VARCHAR(120) PRIMARY KEY,
  line_user_id  VARCHAR(64) NOT NULL UNIQUE,
  linked_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS line_bind_codes (
  user_id     VARCHAR(120) PRIMARY KEY,
  code        VARCHAR(16) NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL
);

-- ================= 個人收款（方案 A Portaly 序號 / 方案 C 轉帳回報）與會員權限 =================
CREATE TABLE IF NOT EXISTS user_memberships (
  user_key      VARCHAR(160) PRIMARY KEY,
  plan          VARCHAR(20) NOT NULL CHECK (plan IN ('standard', 'pro')),
  status        VARCHAR(20) NOT NULL DEFAULT 'active',
  expires_at    TIMESTAMPTZ NOT NULL,
  last_order_id VARCHAR(80),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS redeem_codes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code          VARCHAR(40) NOT NULL UNIQUE,
  plan          VARCHAR(20) NOT NULL CHECK (plan IN ('standard', 'pro')),
  duration_days INTEGER NOT NULL DEFAULT 30 CHECK (duration_days > 0),
  status        VARCHAR(20) NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'redeemed', 'revoked')),
  note          TEXT,
  redeemed_by   VARCHAR(160),
  redeemed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_redeem_codes_status ON redeem_codes(status, created_at DESC);

CREATE TABLE IF NOT EXISTS manual_payment_reports (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key       VARCHAR(160) NOT NULL,
  plan           VARCHAR(20) NOT NULL CHECK (plan IN ('standard', 'pro')),
  amount         INTEGER NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(30) NOT NULL DEFAULT 'bank',
  account_last5  VARCHAR(30) NOT NULL,
  contact_email  VARCHAR(160),
  bind_code      VARCHAR(40),
  note           TEXT,
  status         VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  issued_code    VARCHAR(40),
  reviewed_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_manual_reports_status ON manual_payment_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_manual_reports_user ON manual_payment_reports(user_key, created_at DESC);

CREATE TABLE IF NOT EXISTS iap_webhook_events (
  event_id     VARCHAR(120) PRIMARY KEY,
  app_user_id  VARCHAR(160) NOT NULL,
  event_type   VARCHAR(60) NOT NULL,
  store        VARCHAR(30),
  product_id   VARCHAR(120),
  expires_at   TIMESTAMPTZ,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
