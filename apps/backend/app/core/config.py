from pydantic_settings import BaseSettings
from functools import lru_cache


class Settings(BaseSettings):
    # Postgres (Neon) 連線字串，例如 postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require
    database_url: str = ""

    # Gemini AI
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"  # 失敗時依序退回 gemini-3.5-flash-lite / gemini-flash-latest
    # Billing / Admin / IAP
    # 收費總開關：關閉時不受理序號兌換與轉帳回報（前端對應 NEXT_PUBLIC_BILLING_ENABLED）
    billing_enabled: bool = False
    allow_public_shared_key: bool = True
    admin_api_key: str = ""
    revenuecat_webhook_auth: str = ""

    # Auth
    google_client_id: str = ""
    admin_email: str = ""

    # LINE 帳號連結：網站伺服器與後端共用的密鑰（兩邊需相同；未設定時連結功能停用）
    line_link_secret: str = ""

    # FinMind
    finmind_api_key: str = ""

    # Redis
    redis_url: str = "redis://localhost:6379"

    # TWSE
    twse_base_url: str = "https://mis.twse.com.tw"

    # App
    app_name: str = "AI Stock Monitor"
    debug: bool = False
    cors_origins: str = "https://stock-green-ten.vercel.app,http://localhost:3000,http://127.0.0.1:3000,capacitor://localhost,http://localhost"

    model_config = {"env_file": "../../.env", "env_file_encoding": "utf-8", "extra": "ignore"}


@lru_cache()
def get_settings() -> Settings:
    return Settings()
