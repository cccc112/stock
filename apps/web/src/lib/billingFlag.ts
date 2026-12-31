/**
 * 收費總開關。預設關閉：全站功能免費開放，網站不顯示方案與付款，也不受理新付款。
 *
 * 恢復收費：
 * 1. Vercel 設定環境變數 NEXT_PUBLIC_BILLING_ENABLED=true，重新部署（此值在建置時寫入前端）。
 * 2. Render 後端設定 BILLING_ENABLED=true（序號兌換與轉帳回報 API）。
 */
export const BILLING_ENABLED = process.env.NEXT_PUBLIC_BILLING_ENABLED === "true";

export const BILLING_DISABLED_MESSAGE = "目前全站功能免費開放，不需要付款或訂閱。";
