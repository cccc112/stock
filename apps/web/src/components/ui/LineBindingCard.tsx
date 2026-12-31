"use client";

import { useState, useEffect, useCallback } from "react";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import {
  MessageSquare,
  Sparkles,
  ExternalLink,
  Crown,
  CheckCircle2,
  Copy,
  Check,
  Zap,
  CreditCard,
  BellRing,
  Send,
  Loader2,
  Radio,
  ShieldCheck,
  X,
  KeyRound,
  Landmark,
} from "lucide-react";
import { getCurrentUserNamespace, isAuthenticatedUser, requestLoginModal } from "@/hooks/useAuth";
import { refreshSyncedHoldingsFromApi } from "@/lib/holdingsSync";
import { apiBilling, apiErrorMessage, apiLine } from "@/lib/api";
import { BILLING_ENABLED } from "@/lib/billingFlag";

interface LineBindingCardProps {
  compact?: boolean;
}

interface BotInfo {
  displayName?: string;
  basicId?: string;
  pictureUrl?: string;
  addFriendUrl?: string;
}

interface AutoPushLog {
  symbol: string;
  name: string;
  title: string;
  price: number;
  changePct: number;
  time: string;
}

interface VipStatus {
  plan: "standard" | "pro";
  orderId: string;
  activatedAt: string;
  expiresAt?: string;
  daysLeft?: number;
}

interface CardGatewayStatus {
  provider: string;
  mode: "production" | "sandbox";
  label: string;
  portalyLinks?: { standard?: string | null; pro?: string | null };
  manualPayment?: {
    configured: boolean;
    bankCode: string;
    bankName: string;
    bankAccount: string;
    accountName: string;
    jkopayUrl: string;
    linepayUrl: string;
    qrImageUrl: string;
  };
}

interface MyPaymentReport {
  id: string;
  plan: "standard" | "pro";
  amount: number;
  payment_method: string;
  account_last5: string;
  status: "pending" | "approved" | "rejected";
  issued_code?: string | null;
  created_at: string;
}

function getOrCreateGuestBillingKey(): string {
  if (typeof window === "undefined") return "";
  const STORAGE_KEY = "omnitick_guest_billing_key";
  try {
    const existing = (localStorage.getItem(STORAGE_KEY) || "").trim().toLowerCase();
    if (/^guest_[0-9a-f]{24,64}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const generated = `guest_${hex}`;
    localStorage.setItem(STORAGE_KEY, generated);
    return generated;
  } catch {
    return "";
  }
}

export default function LineBindingCard({ compact = false }: LineBindingCardProps) {
  // LINE 連結：null = 還不知道（未登入或讀取中）
  const [lineLinked, setLineLinked] = useState<boolean | null>(null);
  const [bindCode, setBindCode] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkMessage, setLinkMessage] = useState("");
  const [userKey, setUserKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedBank, setCopiedBank] = useState(false);
  const [trialDaysLeft] = useState(14);
  const [subscribingPlan, setSubscribingPlan] = useState<"standard" | "pro" | null>(null);
  const [botInfo, setBotInfo] = useState<BotInfo | null>(null);

  // 收銀台與序號 / 轉帳回報狀態
  const [checkoutPlan, setCheckoutPlan] = useState<"standard" | "pro" | null>(null);
  const [checkoutTab, setCheckoutTab] = useState<"portaly" | "transfer" | "redeem">("portaly");
  const [cardError, setCardError] = useState("");
  const [gatewayStatus, setGatewayStatus] = useState<CardGatewayStatus | null>(null);
  const [vipStatus, setVipStatus] = useState<VipStatus | null>(null);
  const [paymentSuccessNotice, setPaymentSuccessNotice] = useState("");

  // 序號兌換表單
  const [redeemInput, setRedeemInput] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // 轉帳回報表單
  const [transferMethod, setTransferMethod] = useState<"bank" | "jkopay" | "linepay">("bank");
  const [accountLast5, setAccountLast5] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [transferNote, setTransferNote] = useState("");
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportFeedback, setReportFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [myReports, setMyReports] = useState<MyPaymentReport[]>([]);

  // LINE 主動通報狀態
  const [autoPushEnabled, setAutoPushEnabled] = useState(true);
  const [isTriggeringNotify, setIsTriggeringNotify] = useState(false);
  const [lastPushLog, setLastPushLog] = useState<AutoPushLog | null>(null);
  const [notifyFeedback, setNotifyFeedback] = useState<string>("");

  const syncServerMembership = useCallback(async (key: string) => {
    if (!BILLING_ENABLED || !key) return;
    try {
      const [statusRes, reportsRes] = await Promise.allSettled([
        apiBilling.getStatus(key),
        apiBilling.getMyReports(key),
      ]);
      if (statusRes.status === "fulfilled") {
        const m = statusRes.value?.data;
        if (m?.active) {
          const verifiedVip: VipStatus = {
            plan: m.plan === "standard" ? "standard" : "pro",
            orderId: m.last_order_id || "VERIFIED",
            activatedAt: new Date().toISOString(),
            expiresAt: m.expires_at,
            daysLeft: m.days_left,
          };
          setVipStatus(verifiedVip);
          try {
            localStorage.setItem("omnitick_vip_status", JSON.stringify(verifiedVip));
          } catch {}
        } else {
          // 伺服器明確回傳未開通：清除任何殘留或偽造的本地 VIP 狀態
          setVipStatus(null);
          try {
            localStorage.removeItem("omnitick_vip_status");
          } catch {}
        }
      }
      if (reportsRes.status === "fulfilled" && Array.isArray(reportsRes.value?.data?.items)) {
        setMyReports(reportsRes.value.data.items);
      }
    } catch {
      // ignore background billing check error
    }
  }, []);

  const refreshLineLink = useCallback(async () => {
    if (!isAuthenticatedUser()) {
      setLineLinked(null);
      return;
    }
    const ns = getCurrentUserNamespace();
    let linked: boolean | null = null;
    try {
      linked = Boolean((await apiLine.getLink()).data?.linked);
    } catch {
      // 讀不到狀態時維持未知，不顯示成已綁定
    }
    if (ns !== getCurrentUserNamespace()) return;
    setLineLinked(linked);
    if (linked) setBindCode("");
  }, []);

  useEffect(() => {
    let alive = true;
    const initMembership = () => {
      const ns = getCurrentUserNamespace();
      // 舊版由瀏覽器自行產生的綁定碼沒有作用，清掉
      localStorage.removeItem(`line_bind_code_${ns}`);
      setBindCode("");
      setLinkMessage("");
      refreshLineLink();
      const effectiveKey = ns && ns !== "default" ? ns : getOrCreateGuestBillingKey();
      setUserKey(effectiveKey);
      syncServerMembership(effectiveKey);
      return effectiveKey;
    };

    queueMicrotask(() => {
      if (!alive) return;
      const effectiveKey = initMembership();

      const enabled = localStorage.getItem("line_auto_push_enabled") !== "false";
      setAutoPushEnabled(enabled);

      try {
        const savedLog = localStorage.getItem("last_line_auto_push_log");
        if (savedLog) setLastPushLog(JSON.parse(savedLog));
        const savedVip = BILLING_ENABLED ? localStorage.getItem("omnitick_vip_status") : null;
        if (savedVip) setVipStatus(JSON.parse(savedVip));
      } catch {}

      // 付款頁面返回：絕不信任網址列參數直接開通，僅向後端核實真實會員狀態
      try {
        const sp = new URLSearchParams(window.location.search);
        if (sp.get("subscribed") === "true" || sp.get("payment_return") === "1") {
          setPaymentSuccessNotice("已返回本站，正在向伺服器核實您的付款與會員狀態…");
          syncServerMembership(effectiveKey);
          window.history.replaceState({}, "", window.location.pathname);
        } else if (sp.get("payment_error")) {
          setPaymentSuccessNotice(`⚠️ 線上刷卡未完成：${sp.get("payment_error")}`);
          window.history.replaceState({}, "", window.location.pathname);
        }
      } catch {}
    });

    const handleAutoPushed = (e: CustomEvent<AutoPushLog>) => {
      if (e?.detail) setLastPushLog(e.detail);
    };
    const handleAuthChanged = () => {
      if (alive) initMembership();
    };
    window.addEventListener("line_auto_pushed", handleAutoPushed as EventListener);
    window.addEventListener("stock_auth_changed", handleAuthChanged);

    fetch("/api/line/push")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data?.bot) {
          setBotInfo(data.bot);
        }
      })
      .catch(() => {});

    if (BILLING_ENABLED) {
      fetch("/api/payment/subscribe")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (alive && data?.provider) {
            setGatewayStatus({
              provider: data.provider,
              mode: data.mode === "production" ? "production" : "sandbox",
              label: data.label || "",
              portalyLinks: data.portalyLinks,
              manualPayment: data.manualPayment,
            });
          }
        })
        .catch(() => {});
    }

    return () => {
      alive = false;
      window.removeEventListener("line_auto_pushed", handleAutoPushed as EventListener);
      window.removeEventListener("stock_auth_changed", handleAuthChanged);
    };
  }, [syncServerMembership, refreshLineLink]);

  const toggleAutoPush = () => {
    const next = !autoPushEnabled;
    setAutoPushEnabled(next);
    localStorage.setItem("line_auto_push_enabled", String(next));
  };

  // 立即執行當日熱門 10 檔 + 庫存消息掃描並主動推播至 LINE
  const handleTriggerImmediateNotify = useCallback(async () => {
    setIsTriggeringNotify(true);
    setNotifyFeedback("");
    try {
      const holdings = await refreshSyncedHoldingsFromApi(6500);
      const token = typeof window !== "undefined" ? localStorage.getItem("stock_google_id_token") : null;
      const res = await fetch("/api/line/auto-notify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ holdings }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNotifyFeedback("⚠️ 請先重新登入 Google 帳號後再發送 LINE 推播");
        requestLoginModal();
      } else if (data?.success && data.target) {
        const sentHoldingsCount = Array.isArray(data.holdings) ? data.holdings.length : holdings.length;
        const logItem: AutoPushLog = {
          symbol: data.target.symbol,
          name: data.target.name,
          title: data.triggerName || "當日熱門10檔 + 庫存消息",
          price: data.target.price,
          changePct: data.target.changePct,
          time: new Date().toLocaleTimeString("zh-TW", { hour12: false }),
        };
        setLastPushLog(logItem);
        localStorage.setItem("last_line_auto_push_log", JSON.stringify(logItem));
        setNotifyFeedback(
          sentHoldingsCount > 0
            ? `✅ 已通報「庫存 ${sentHoldingsCount} 檔消息 + 當日熱門10檔」至 LINE！（已附帶 ${data.holdingNewsCount || 0} 則庫存相關新聞）`
            : `✅ 已通報當日熱門10檔至 LINE！（尚未偵測到庫存持股，請先至「投資組合」新增持股）`
        );
      } else {
        setNotifyFeedback(`⚠️ 通報失敗：${data?.error || "請確認 LINE 官方帳號權限"}`);
      }
    } catch {
      setNotifyFeedback("⚠️ 網路連線異常，請稍後再試");
    } finally {
      setIsTriggeringNotify(false);
    }
  }, []);

  const handleLinkError = (err: unknown) => {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 401) {
      setLinkMessage("請先重新登入 Google 帳號");
      requestLoginModal();
    } else {
      setLinkMessage(apiErrorMessage(err));
    }
  };

  const handleCreateBindCode = async () => {
    if (!isAuthenticatedUser()) {
      requestLoginModal();
      return;
    }
    setLinkBusy(true);
    setLinkMessage("");
    try {
      const { data } = await apiLine.createBindCode();
      setBindCode(data.code);
      setLinkMessage(`${Math.round(data.expires_in / 60)} 分鐘內有效，只能用一次，請勿給別人`);
    } catch (err) {
      handleLinkError(err);
    } finally {
      setLinkBusy(false);
    }
  };

  const handleUnlink = async () => {
    if (!confirm("確定要解除 LINE 綁定嗎？解除後不會再收到持股通知。")) return;
    setLinkBusy(true);
    setLinkMessage("");
    try {
      await apiLine.unlink();
      setLineLinked(false);
      setBindCode("");
    } catch (err) {
      handleLinkError(err);
    } finally {
      setLinkBusy(false);
    }
  };

  const handleCopyCode = () => {
    if (navigator.clipboard && bindCode) {
      navigator.clipboard.writeText(`/bind ${bindCode}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  // 開啟收銀台彈窗（支援指定預設頁籤：Portaly / 轉帳回報 / 序號兌換）
  const openCheckoutModal = (
    plan: "standard" | "pro",
    initialTab?: "portaly" | "transfer" | "redeem"
  ) => {
    setCheckoutPlan(plan);
    setCardError("");
    setRedeemFeedback(null);
    setReportFeedback(null);
    if (initialTab) {
      setCheckoutTab(initialTab);
    } else {
      const hasPortaly = Boolean(
        plan === "pro"
          ? gatewayStatus?.portalyLinks?.pro || process.env.NEXT_PUBLIC_CHECKOUT_PRO_URL
          : gatewayStatus?.portalyLinks?.standard || process.env.NEXT_PUBLIC_CHECKOUT_STANDARD_URL
      );
      setCheckoutTab(hasPortaly ? "portaly" : "transfer");
    }
  };

  // 序號兌換開通 VIP（支援 Portaly 自動發放序號 & 轉帳發放序號）
  const handleRedeemCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = redeemInput.trim().toUpperCase();
    if (cleanCode.length < 6) {
      setRedeemFeedback({ ok: false, msg: "請輸入完整的 VIP 兌換序號（例：OT-PRO-XXXX-XXXX）" });
      return;
    }
    const key = userKey || getOrCreateGuestBillingKey();
    if (!key) {
      setRedeemFeedback({ ok: false, msg: "尚未取得使用者識別碼，請重新整理頁面後再試" });
      return;
    }
    setRedeeming(true);
    setRedeemFeedback(null);
    try {
      const res = await apiBilling.redeemCode(cleanCode, key);
      const data = res.data;
      if (data?.success && data?.membership) {
        const m = data.membership;
        const newVip: VipStatus = {
          plan: m.plan === "standard" ? "standard" : "pro",
          orderId: data.code || cleanCode,
          activatedAt: new Date().toISOString(),
          expiresAt: m.expires_at,
          daysLeft: m.days_left,
        };
        setVipStatus(newVip);
        try {
          localStorage.setItem("omnitick_vip_status", JSON.stringify(newVip));
        } catch {}
        const expText = m.expires_at ? new Date(m.expires_at).toLocaleDateString("zh-TW") : "";
        setRedeemFeedback({
          ok: true,
          msg: `🎉 兌換成功！已開通「${newVip.plan === "pro" ? "Pro 旗艦版" : "標準版"}」${
            data.duration_days ? ` +${data.duration_days} 天` : ""
          }${expText ? `（效期至 ${expText}）` : ""}`,
        });
        setPaymentSuccessNotice(
          `🎉 序號兌換成功！已為您開通「${newVip.plan === "pro" ? "Pro 旗艦版" : "標準版"}」${
            expText ? `，效期至 ${expText}` : ""
          }`
        );
        setRedeemInput("");
      } else {
        setRedeemFeedback({ ok: false, msg: "兌換失敗，請確認序號是否正確" });
      }
    } catch (err) {
      setRedeemFeedback({ ok: false, msg: apiErrorMessage(err) });
    } finally {
      setRedeeming(false);
    }
  };

  // 銀行轉帳 / 街口 / LINE Pay 付款回報
  const handleSubmitTransferReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPlan) return;
    if (accountLast5.trim().length < 3) {
      setReportFeedback({ ok: false, msg: "請填寫轉帳帳號末五碼（或交易序號）" });
      return;
    }
    const key = userKey || getOrCreateGuestBillingKey();
    setSubmittingReport(true);
    setReportFeedback(null);
    try {
      const res = await apiBilling.submitReport({
        user_key: key,
        plan: checkoutPlan,
        amount: checkoutPlan === "pro" ? 299 : 99,
        payment_method: transferMethod,
        account_last5: accountLast5.trim(),
        contact_email: contactEmail.trim() || undefined,
        bind_code: bindCode || undefined,
        note: transferNote.trim() || undefined,
      });
      if (res.data?.success) {
        setReportFeedback({
          ok: true,
          msg: res.data.message || "已收到您的付款回報！核對入帳後將立即自動開通您的權限。",
        });
        setAccountLast5("");
        setTransferNote("");
        syncServerMembership(key);
      } else {
        setReportFeedback({ ok: false, msg: "送出回報失敗，請稍後再試" });
      }
    } catch (err) {
      setReportFeedback({ ok: false, msg: apiErrorMessage(err) });
    } finally {
      setSubmittingReport(false);
    }
  };

  // 線上刷卡 / Apple Pay / Google Pay 訂閱結帳
  const handleCardSubscribe = async (plan: "standard" | "pro") => {
    setSubscribingPlan(plan);
    setCardError("");
    try {
      const externalUrl =
        plan === "pro"
          ? process.env.NEXT_PUBLIC_CHECKOUT_PRO_URL
          : process.env.NEXT_PUBLIC_CHECKOUT_STANDARD_URL;

      if (externalUrl) {
        window.location.href = externalUrl;
        return;
      }

      const res = await fetch("/api/payment/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, bindCode }),
      });
      const data = await res.json();

      if (data?.success && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }

      if (data?.success && data.actionUrl && data.params) {
        const form = document.createElement("form");
        form.method = "POST";
        form.action = data.actionUrl;
        form.style.display = "none";
        for (const [key, val] of Object.entries(data.params)) {
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = key;
          input.value = String(val);
          form.appendChild(input);
        }
        document.body.appendChild(form);
        form.submit();
        return;
      }

      setCardError(data?.error || "建立線上刷卡訂單失敗，請稍後重試。");
    } catch (err) {
      console.error("Card checkout redirect failed:", err);
      setCardError("連線刷卡伺服器逾時，請稍後重試。");
    } finally {
      setSubscribingPlan(null);
    }
  };

  const addFriendUrl =
    botInfo?.addFriendUrl ||
    (botInfo?.basicId
      ? `https://line.me/R/ti/p/${encodeURIComponent(
          botInfo.basicId.startsWith("@") ? botInfo.basicId : `@${botInfo.basicId}`
        )}`
      : "https://line.me");

  return (
    <>
      <Card className="p-5 border-emerald-500/40 bg-gradient-to-br from-[var(--bg-secondary)] via-[var(--bg-secondary)] to-emerald-500/5 relative overflow-hidden">
        {/* 台灣黑熊裝飾背景 */}
        <div className="absolute -right-6 -bottom-6 w-32 h-32 opacity-10 pointer-events-none select-none">
          <svg viewBox="0 0 100 100" fill="currentColor" className="text-emerald-500">
            <circle cx="50" cy="50" r="45" />
            <path d="M 32 65 L 50 85 L 68 65" stroke="white" strokeWidth="8" fill="none" />
          </svg>
        </div>

        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm">
              <MessageSquare size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-primary flex items-center gap-2">
                  {botInfo?.displayName || "LINE 官方即時推播機器人"}
                </h2>
                {vipStatus ? (
                  <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
                    <Crown size={11} /> 已開通 {vipStatus.plan === "pro" ? "Pro 旗艦版" : "標準版"} (#
                    {vipStatus.orderId})
                  </span>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                    <Sparkles size={11} /> {BILLING_ENABLED ? "14 天免費 Pro 體驗" : "全功能免費開放"}
                  </span>
                )}
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1 font-mono">
                  <CheckCircle2 size={11} />{" "}
                  {lineLinked ? "已綁定，只傳給您本人" : lineLinked === false ? "尚未綁定您的 LINE" : "登入後可綁定您的 LINE"}
                </span>
              </div>
              <p className="text-xs text-secondary mt-1">
                熊霸（V-Bear）主動通報：嚴格精選「當日熱門前 10 檔」與「個人庫存持股」最新行情及新聞，只傳到您自己綁定的 LINE。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={handleTriggerImmediateNotify}
              disabled={isTriggeringNotify}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs shadow-md shadow-amber-500/20 transition-all cursor-pointer active:scale-95 disabled:opacity-60"
              title="立即彙整當日熱門 10 檔、庫存持股與焦點新聞發送至 LINE"
            >
              {isTriggeringNotify ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Send size={13} />
              )}
              <span>{isTriggeringNotify ? "主動通報發送中..." : "立即主動通報至 LINE"}</span>
            </button>

            <a
              href={addFriendUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#06C755] hover:bg-[#05b34c] text-white font-bold text-xs shadow-md shadow-emerald-500/20 transition-all cursor-pointer active:scale-95"
            >
              <span>加入 LINE 官方帳號</span>
              <ExternalLink size={13} />
            </a>
          </div>
        </div>

        {/* LINE 主動通報即時狀態與自動巡檢開關面板 */}
        <div className="mt-4 p-3.5 rounded-xl bg-[var(--bg-primary)] border border-emerald-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Radio size={14} className={autoPushEnabled ? "text-emerald-400 animate-pulse" : "text-muted"} />
              <span className="text-xs font-bold text-primary">
                LINE 全自動主動通報引擎 (Auto Push Dispatcher)
              </span>
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full font-mono font-bold ${
                  autoPushEnabled
                    ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                    : "bg-slate-800 text-muted"
                }`}
              >
                {autoPushEnabled ? "自動監控推播 ON" : "已暫停 OFF"}
              </span>
            </div>
            <p className="text-[11px] text-secondary">
              主動通報僅發送「當日台股熱門 10 檔」與「您的庫存持股」最新行情及相關新聞，不對其餘觀察清單洗版。
            </p>
            {notifyFeedback && (
              <div className="text-xs font-bold text-emerald-400 pt-0.5">{notifyFeedback}</div>
            )}
            {lastPushLog && !notifyFeedback && (
              <div className="text-[11px] font-mono text-amber-400/90 pt-0.5">
                最近一次主動通報：[{lastPushLog.time}] {lastPushLog.symbol} {lastPushLog.name} (${lastPushLog.price}) — {lastPushLog.title}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={toggleAutoPush}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                autoPushEnabled
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/25"
                  : "bg-[var(--bg-secondary)] border-[var(--border)] text-secondary hover:text-primary"
              }`}
            >
              <BellRing size={13} />
              <span>{autoPushEnabled ? "主動通報：開啟中" : "主動通報：已關閉"}</span>
            </button>
          </div>
        </div>

        {/* 步驟說明卡 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 mt-4">
          {/* Step 1 */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border)] relative space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono font-bold text-emerald-400">Step 1. 加官方好友</span>
              <Crown size={13} className="text-amber-400" />
            </div>
            <p className="text-xs text-secondary leading-relaxed">
              點擊上方按鈕加入好友，或在 LINE 搜尋 ID{" "}
              <span className="font-mono text-emerald-400 font-bold bg-emerald-500/10 px-1.5 py-0.5 rounded">
                {botInfo?.basicId || "官方帳號"}
              </span>
            </p>
          </div>

          {/* Step 2 */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border)] relative space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono font-bold text-emerald-400">Step 2. 傳送綁定代碼</span>
              <span className="text-[10px] text-muted">只傳給您本人</span>
            </div>
            <p className="text-xs text-secondary">
              {lineLinked
                ? "已綁定。持股通知只會傳到您的 LINE。"
                : "登入後產生綁定碼，再到與官方帳號的一對一聊天室送出。"}
            </p>
            {bindCode && !lineLinked ? (
              <div className="flex items-center justify-between p-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] font-mono text-xs">
                <span className="font-bold text-emerald-400">/bind {bindCode}</span>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="text-secondary hover:text-primary transition-colors flex items-center gap-1 cursor-pointer"
                  title="點擊複製指令"
                >
                  {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                </button>
              </div>
            ) : null}
            <div className="flex items-center gap-2 flex-wrap">
              {lineLinked ? (
                <button
                  type="button"
                  onClick={handleUnlink}
                  disabled={linkBusy}
                  className="px-2.5 py-1 rounded-md border border-[var(--border)] text-secondary hover:text-primary text-[11px] font-bold cursor-pointer disabled:opacity-60"
                >
                  解除綁定
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCreateBindCode}
                  disabled={linkBusy}
                  className="px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/35 text-[11px] font-bold cursor-pointer disabled:opacity-60"
                >
                  {bindCode ? "重新產生" : "產生綁定碼"}
                </button>
              )}
              {bindCode && !lineLinked ? (
                <button
                  type="button"
                  onClick={refreshLineLink}
                  className="px-2.5 py-1 rounded-md border border-[var(--border)] text-secondary hover:text-primary text-[11px] font-bold cursor-pointer"
                >
                  我已送出，重新整理狀態
                </button>
              ) : null}
            </div>
            {linkMessage && <div className="text-[11px] text-secondary">{linkMessage}</div>}
          </div>

          {/* Step 3 */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border)] relative space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono font-bold text-emerald-400">Step 3. 聊天室快查與主動通報</span>
              <Zap size={13} className="text-amber-400" />
            </div>
            <p className="text-xs text-secondary">
              輸入股號（如 <span className="font-mono text-primary font-bold">2330</span>）秒查報價；盤中觸發突破或點擊上方「立即主動通報」即刻推送至手機。
            </p>
            <span className="text-[10px] text-muted block">雙向查詢 + 盤中主動推播</span>
          </div>
        </div>

        {/* 線上刷卡方案定價與結帳區 */}
        {BILLING_ENABLED && !compact && (
          <div className="mt-4 pt-4 border-t border-[var(--border)] space-y-3">
            {paymentSuccessNotice && (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                {paymentSuccessNotice}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* 標準版方案 */}
              <div className="p-4 rounded-xl bg-[var(--bg-primary)] border border-[var(--border)] hover:border-emerald-500/40 transition-all flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-primary flex items-center gap-1.5">
                      <Sparkles size={14} className="text-emerald-400" /> 標準版方案
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-semibold border border-emerald-500/25">
                      超值首選
                    </span>
                  </div>
                  <p className="text-xs text-secondary leading-relaxed">
                    每日 15:30 盤後法人籌碼彙整通知、市場統計數據與自選股行情推播。
                  </p>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/60">
                  <div>
                    <div className="text-base font-extrabold font-mono text-primary">NT$ 99</div>
                    <div className="text-[10px] text-secondary">/ 月（信用卡 / Apple Pay / Google Pay）</div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openCheckoutModal("standard")}
                    className="bg-emerald-600/15 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 shadow-sm whitespace-nowrap cursor-pointer active:scale-95 transition-all"
                  >
                    <CreditCard size={13} />
                    <span>
                      {vipStatus?.plan === "standard" ? "✅ 已開通標準版" : "線上刷卡訂閱 (NT$ 99)"}
                    </span>
                  </Button>
                </div>
              </div>

              {/* Pro 旗艦版 */}
              <div className="p-4 rounded-xl bg-gradient-to-br from-amber-500/10 via-[var(--bg-primary)] to-emerald-500/10 border border-amber-500/30 hover:border-amber-500/50 transition-all flex flex-col justify-between gap-3 relative overflow-hidden">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-amber-400 flex items-center gap-1.5">
                      <Crown size={14} /> Pro 旗艦版
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold border border-amber-500/30">
                      {trialDaysLeft} 天免費試用
                    </span>
                  </div>
                  <p className="text-xs text-secondary leading-relaxed">
                    盤中量價籌碼即時監測、技術圖表軟體分析工具、13F 機構持倉與 ETF 成分追蹤。
                  </p>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/60">
                  <div>
                    <div className="text-base font-extrabold font-mono text-primary">NT$ 299</div>
                    <div className="text-[10px] text-secondary">/ 月（信用卡 / Apple Pay / Google Pay）</div>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => openCheckoutModal("pro")}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm whitespace-nowrap cursor-pointer active:scale-95"
                  >
                    <CreditCard size={13} />
                    <span>{vipStatus?.plan === "pro" ? "✅ 已開通 Pro 旗艦版" : "線上訂閱 / 轉帳 (NT$ 299)"}</span>
                  </Button>
                </div>
              </div>
            </div>

            {/* 快速序號兌換入口（適用 Portaly 購買或轉帳核准取得序號） */}
            <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg bg-[var(--bg-primary)] border border-[var(--border)] text-xs">
              <div className="text-secondary flex items-center gap-1.5">
                <KeyRound size={13} className="text-amber-400 shrink-0" />
                <span>已透過 Portaly 或銀行轉帳取得 VIP 序號？</span>
                {vipStatus?.expiresAt && (
                  <span className="font-mono text-[11px] text-emerald-400">
                    （目前效期至 {new Date(vipStatus.expiresAt).toLocaleDateString("zh-TW")}）
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => openCheckoutModal("pro", "redeem")}
                className="px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 border border-amber-500/35 font-bold text-[11px] transition-colors cursor-pointer"
              >
                輸入序號立即開通
              </button>
            </div>
          </div>
        )}
      </Card>

      {/* ★ 多元收款與序號兌換收銀台彈窗 (方案 A: Portaly / 方案 C: 銀行轉帳・街口・LINE Pay / 序號兌換) ★ */}
      {BILLING_ENABLED && checkoutPlan && (
        <div
          className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setCheckoutPlan(null)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0B1221] border border-amber-500/40 shadow-2xl animate-spring-pop"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/80 sticky top-0 z-10">
              <div className="flex items-center gap-2">
                <ShieldCheck size={18} className="text-amber-400" />
                <div>
                  <h3 className="text-sm font-extrabold text-white">
                    OmniTick 會員開通與收款中心
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    選擇方案：{checkoutPlan === "pro" ? "Pro 旗艦版 (NT$ 299 / 月)" : "標準版 (NT$ 99 / 月)"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutPlan(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* 3 分頁切換：Portaly 刷卡 / 銀行轉帳回報 / 序號兌換 */}
            <div className="grid grid-cols-3 gap-1 p-2 mx-5 mt-4 rounded-xl bg-slate-900 border border-slate-800 text-xs font-bold">
              <button
                type="button"
                onClick={() => setCheckoutTab("portaly")}
                className={`py-2 px-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1 ${
                  checkoutTab === "portaly"
                    ? "bg-amber-500 text-slate-950 shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <CreditCard size={13} />
                <span>Portaly 刷卡</span>
              </button>
              <button
                type="button"
                onClick={() => setCheckoutTab("transfer")}
                className={`py-2 px-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1 ${
                  checkoutTab === "transfer"
                    ? "bg-emerald-500 text-slate-950 shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Landmark size={13} />
                <span>轉帳 / 行動支付</span>
              </button>
              <button
                type="button"
                onClick={() => setCheckoutTab("redeem")}
                className={`py-2 px-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1 ${
                  checkoutTab === "redeem"
                    ? "bg-sky-500 text-slate-950 shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <KeyRound size={13} />
                <span>序號兌換</span>
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4">
              {/* TAB 1: Portaly 託管刷卡 / Apple Pay / 超商 */}
              {checkoutTab === "portaly" && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        <CreditCard size={14} className="text-amber-400" />
                        <span>Portaly 傳送門安全結帳（免卡號留存）</span>
                      </div>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                        刷卡 / Apple Pay / 超商
                      </span>
                    </div>

                    <ol className="text-[11px] text-slate-300 space-y-1.5 list-decimal pl-4 leading-relaxed">
                      <li>點擊下方按鈕前往 Portaly 完成付款（NT$ {checkoutPlan === "pro" ? 299 : 99} / 30 天）。</li>
                      <li>付款成功後，Portaly 會立即顯示並寄出專屬 <strong className="text-amber-300">VIP 開通序號</strong>。</li>
                      <li>回到此視窗切到「<strong className="text-sky-400">序號兌換</strong>」貼上序號，即可 0 秒開通權限！</li>
                    </ol>

                    {!(
                      checkoutPlan === "pro"
                        ? gatewayStatus?.portalyLinks?.pro || process.env.NEXT_PUBLIC_CHECKOUT_PRO_URL
                        : gatewayStatus?.portalyLinks?.standard || process.env.NEXT_PUBLIC_CHECKOUT_STANDARD_URL
                    ) && (
                      <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 leading-relaxed">
                        站長尚未填入 Portaly 商品連結（Vercel 環境變數 <code className="font-mono">CHECKOUT_STANDARD_URL</code> / <code className="font-mono">CHECKOUT_PRO_URL</code>）。您可直接切換至「轉帳 / 行動支付」分頁付款！
                      </div>
                    )}
                  </div>

                  {cardError && (
                    <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-400 font-bold">
                      {cardError}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => handleCardSubscribe(checkoutPlan)}
                    disabled={subscribingPlan !== null}
                    className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {subscribingPlan === checkoutPlan ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <ExternalLink size={14} />
                    )}
                    <span>
                      {subscribingPlan === checkoutPlan
                        ? "正在開啟結帳頁..."
                        : `前往 Portaly 付款 (NT$ ${checkoutPlan === "pro" ? 299 : 99})`}
                    </span>
                  </button>
                </div>
              )}

              {/* TAB 2: 銀行轉帳 / 街口 / LINE Pay 個人收款＋末五碼回報 */}
              {checkoutTab === "transfer" && (
                <div className="space-y-4">
                  {/* 收款資訊卡 */}
                  <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Landmark size={14} className="text-emerald-400" />
                        <span>匯款 / 行動支付收款資訊</span>
                      </span>
                      <span className="text-sm font-extrabold font-mono text-amber-400">
                        NT$ {checkoutPlan === "pro" ? 299 : 99}
                      </span>
                    </div>

                    {gatewayStatus?.manualPayment?.configured ? (
                      <div className="space-y-2 text-xs">
                        {gatewayStatus.manualPayment.bankAccount && (
                          <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                            <div className="font-mono space-y-0.5">
                              <div className="text-[11px] text-slate-400">
                                {gatewayStatus.manualPayment.bankName || "銀行轉帳"}{" "}
                                {gatewayStatus.manualPayment.bankCode
                                  ? `(${gatewayStatus.manualPayment.bankCode})`
                                  : ""}
                                {gatewayStatus.manualPayment.accountName
                                  ? ` · 戶名：${gatewayStatus.manualPayment.accountName}`
                                  : ""}
                              </div>
                              <div className="text-sm font-bold text-emerald-400 tracking-wider">
                                {gatewayStatus.manualPayment.bankAccount}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(gatewayStatus.manualPayment!.bankAccount);
                                setCopiedBank(true);
                                setTimeout(() => setCopiedBank(false), 2000);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                            >
                              {copiedBank ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                              <span>{copiedBank ? "已複製" : "複製帳號"}</span>
                            </button>
                          </div>
                        )}

                        {(gatewayStatus.manualPayment.jkopayUrl || gatewayStatus.manualPayment.linepayUrl) && (
                          <div className="flex items-center gap-2 flex-wrap">
                            {gatewayStatus.manualPayment.jkopayUrl && (
                              <a
                                href={gatewayStatus.manualPayment.jkopayUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs font-bold hover:bg-rose-500/25"
                              >
                                <span>開啟街口支付收款頁</span>
                                <ExternalLink size={12} />
                              </a>
                            )}
                            {gatewayStatus.manualPayment.linepayUrl && (
                              <a
                                href={gatewayStatus.manualPayment.linepayUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#06C755]/15 border border-[#06C755]/40 text-emerald-300 text-xs font-bold hover:bg-[#06C755]/25"
                              >
                                <span>開啟 LINE Pay 收款頁</span>
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                        )}

                        {gatewayStatus.manualPayment.qrImageUrl && (
                          <div className="flex justify-center pt-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={gatewayStatus.manualPayment.qrImageUrl}
                              alt="收款 QR Code"
                              className="w-40 h-40 rounded-lg border border-slate-700 bg-white p-1.5 object-contain"
                            />
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 leading-relaxed">
                        站長可於 Vercel 設定 <code className="font-mono">MANUAL_BANK_CODE</code>、<code className="font-mono">MANUAL_BANK_NAME</code>、<code className="font-mono">MANUAL_BANK_ACCOUNT</code>（或 <code className="font-mono">MANUAL_JKOPAY_URL</code> / <code className="font-mono">MANUAL_LINEPAY_URL</code>），此處即自動顯示您的收款帳號與收款碼。
                      </div>
                    )}
                  </div>

                  {/* 付款回報表單 */}
                  <form onSubmit={handleSubmitTransferReport} className="space-y-3">
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-bold">
                      {[
                        { id: "bank" as const, label: "銀行轉帳" },
                        { id: "jkopay" as const, label: "街口支付" },
                        { id: "linepay" as const, label: "LINE Pay" },
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setTransferMethod(m.id)}
                          className={`py-1.5 rounded-lg border cursor-pointer transition-colors ${
                            transferMethod === m.id
                              ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                              : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          帳號末五碼 / 交易編號 <span className="text-rose-400">*</span>
                        </label>
                        <input
                          type="text"
                          value={accountLast5}
                          onChange={(e) => setAccountLast5(e.target.value)}
                          placeholder="例：12345"
                          required
                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          聯絡信箱（選填）
                        </label>
                        <input
                          type="email"
                          value={contactEmail}
                          onChange={(e) => setContactEmail(e.target.value)}
                          placeholder="name@example.com"
                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">備註（選填）</label>
                      <input
                        type="text"
                        value={transferNote}
                        onChange={(e) => setTransferNote(e.target.value)}
                        placeholder="例：剛已轉帳 299，謝謝"
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    {reportFeedback && (
                      <div
                        className={`p-2.5 rounded-lg border text-xs font-bold ${
                          reportFeedback.ok
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : "bg-rose-500/10 border-rose-500/30 text-rose-400"
                        }`}
                      >
                        {reportFeedback.msg}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submittingReport}
                      className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {submittingReport ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <CheckCircle2 size={14} />
                      )}
                      <span>{submittingReport ? "送出中..." : "送出轉帳付款回報"}</span>
                    </button>
                  </form>

                  {/* 顯示使用者近期的回報審核進度 */}
                  {myReports.length > 0 && (
                    <div className="pt-2 border-t border-slate-800 space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-400">您的近期回報紀錄</div>
                      {myReports.slice(0, 3).map((rep) => (
                        <div
                          key={rep.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-mono"
                        >
                          <span className="text-slate-300">
                            {rep.plan === "pro" ? "Pro" : "標準"} NT${rep.amount} · 末碼 {rep.account_last5}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded font-bold ${
                              rep.status === "approved"
                                ? "bg-emerald-500/20 text-emerald-400"
                                : rep.status === "rejected"
                                ? "bg-rose-500/20 text-rose-400"
                                : "bg-amber-500/20 text-amber-300"
                            }`}
                          >
                            {rep.status === "approved"
                              ? "已核准開通"
                              : rep.status === "rejected"
                              ? "未通過"
                              : "審核中"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: 序號兌換開通 VIP */}
              {checkoutTab === "redeem" && (
                <form onSubmit={handleRedeemCode} className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <KeyRound size={14} className="text-sky-400" />
                      <span>輸入 VIP 開通序號（立即生效）</span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      請貼上您於 Portaly 購買或完成轉帳後取得的序號（格式如 <code className="font-mono text-sky-300">OT-PRO-XXXX-XXXX</code>）。每組序號限用一次，若目前仍在效期內將自動累加天數。
                    </p>
                    <input
                      type="text"
                      value={redeemInput}
                      onChange={(e) => setRedeemInput(e.target.value.toUpperCase())}
                      placeholder="OT-PRO-XXXX-XXXX"
                      required
                      className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-sm font-mono font-bold tracking-wider text-amber-300 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                    />
                    <div className="text-[10px] font-mono text-slate-500">
                      開通對象帳號：{userKey || "載入中..."}
                    </div>
                  </div>

                  {redeemFeedback && (
                    <div
                      className={`p-2.5 rounded-lg border text-xs font-bold ${
                        redeemFeedback.ok
                          ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                          : "bg-rose-500/10 border-rose-500/30 text-rose-400"
                      }`}
                    >
                      {redeemFeedback.msg}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={redeeming}
                    className="w-full py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {redeeming ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <KeyRound size={14} />
                    )}
                    <span>{redeeming ? "驗證序號中..." : "立即兌換並開通 VIP"}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
