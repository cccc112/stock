"use client";

import { useState, useEffect, useCallback } from "react";
import Card from "@/components/ui/Card";
import { apiBilling, apiErrorMessage } from "@/lib/api";
import { BILLING_ENABLED } from "@/lib/billingFlag";
import {
  ShieldCheck,
  KeyRound,
  Landmark,
  Copy,
  Check,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Plus,
  Ban,
  Loader2,
} from "lucide-react";

interface CodeItem {
  id: string;
  code: string;
  plan: "standard" | "pro";
  duration_days: number;
  status: "unused" | "redeemed" | "revoked";
  note?: string | null;
  redeemed_by?: string | null;
  redeemed_at?: string | null;
  created_at: string;
}

interface ReportItem {
  id: string;
  user_key: string;
  plan: "standard" | "pro";
  amount: number;
  payment_method: string;
  account_last5: string;
  contact_email?: string | null;
  bind_code?: string | null;
  note?: string | null;
  status: "pending" | "approved" | "rejected";
  issued_code?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export default function AdminBillingPage() {
  if (!BILLING_ENABLED) {
    return (
      <div className="max-w-md mx-auto py-16 animate-fade-in">
        <Card className="p-6 space-y-2">
          <h1 className="text-base font-bold text-primary">收款管理目前停用</h1>
          <p className="text-xs text-secondary leading-relaxed">
            全站功能免費開放中，不受理付款與序號兌換。
          </p>
        </Card>
      </div>
    );
  }

  return <BillingConsole />;
}

function BillingConsole() {
  const [adminKey, setAdminKey] = useState("");
  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState("");
  const [loading, setLoading] = useState(false);

  const [reports, setReports] = useState<ReportItem[]>([]);
  const [codes, setCodes] = useState<CodeItem[]>([]);
  const [codeFilter, setCodeFilter] = useState<"all" | "unused" | "redeemed" | "revoked">("all");
  const [reportFilter, setReportFilter] = useState<"pending" | "all">("pending");

  // 批次產生序號表單
  const [genPlan, setGenPlan] = useState<"standard" | "pro">("pro");
  const [genDays, setGenDays] = useState(30);
  const [genCount, setGenCount] = useState(10);
  const [genNote, setGenNote] = useState("Portaly 商品庫存");
  const [generating, setGenerating] = useState(false);
  const [latestCodes, setLatestCodes] = useState<string[]>([]);
  const [copiedAll, setCopiedAll] = useState(false);
  const [actionMsg, setActionMsg] = useState("");

  const loadAll = useCallback(async (key: string) => {
    setLoading(true);
    setAuthError("");
    try {
      const [repRes, codeRes] = await Promise.all([
        apiBilling.adminListReports(key),
        apiBilling.adminListCodes(key),
      ]);
      setReports(repRes.data?.items || []);
      setCodes(codeRes.data?.items || []);
      setAuthed(true);
      try {
        sessionStorage.setItem("omnitick_admin_billing_key", key);
      } catch {}
    } catch (err) {
      setAuthed(false);
      setAuthError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("omnitick_admin_billing_key");
      if (saved) {
        setAdminKey(saved);
        loadAll(saved);
      }
    } catch {}
  }, [loadAll]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminKey.trim()) return;
    loadAll(adminKey.trim());
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setActionMsg("");
    try {
      const res = await apiBilling.adminGenerateCodes(adminKey, {
        plan: genPlan,
        duration_days: genDays,
        count: genCount,
        note: genNote,
      });
      const list: string[] = res.data?.codes || [];
      setLatestCodes(list);
      setActionMsg(`✅ 已成功產生 ${list.length} 組序號（${genPlan.toUpperCase()} / ${genDays} 天）`);
      loadAll(adminKey);
    } catch (err) {
      setActionMsg(`⚠️ 產生失敗：${apiErrorMessage(err)}`);
    } finally {
      setGenerating(false);
    }
  };

  const handleApprove = async (report: ReportItem) => {
    setActionMsg("");
    try {
      const res = await apiBilling.adminApproveReport(adminKey, report.id, 30);
      setActionMsg(
        `✅ 已核准並自動開通 ${report.user_key}（${report.plan.toUpperCase()} +30天，憑證 ${res.data?.issued_code || ""}）`
      );
      loadAll(adminKey);
    } catch (err) {
      setActionMsg(`⚠️ 核准失敗：${apiErrorMessage(err)}`);
    }
  };

  const handleReject = async (report: ReportItem) => {
    if (!confirm(`確定要駁回 ${report.user_key}（末五碼 ${report.account_last5}）的付款回報？`)) return;
    setActionMsg("");
    try {
      await apiBilling.adminRejectReport(adminKey, report.id);
      setActionMsg(`已駁回回報 ${report.account_last5}`);
      loadAll(adminKey);
    } catch (err) {
      setActionMsg(`⚠️ 操作失敗：${apiErrorMessage(err)}`);
    }
  };

  const handleRevoke = async (code: string) => {
    if (!confirm(`確定要作廢未使用序號 ${code}？`)) return;
    try {
      await apiBilling.adminRevokeCode(adminKey, code);
      setActionMsg(`已作廢序號 ${code}`);
      loadAll(adminKey);
    } catch (err) {
      setActionMsg(`⚠️ 作廢失敗：${apiErrorMessage(err)}`);
    }
  };

  const handleCopyBatch = () => {
    if (latestCodes.length === 0) return;
    navigator.clipboard?.writeText(latestCodes.join("\n"));
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  };

  const visibleReports = reports.filter((r) => (reportFilter === "pending" ? r.status === "pending" : true));
  const visibleCodes = codes.filter((c) => (codeFilter === "all" ? true : c.status === codeFilter));
  const pendingCount = reports.filter((r) => r.status === "pending").length;
  const unusedCount = codes.filter((c) => c.status === "unused").length;

  if (!authed) {
    return (
      <div className="max-w-md mx-auto py-16 animate-fade-in">
        <Card className="p-6 space-y-4 border-amber-500/30">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/15 text-amber-400">
              <ShieldCheck size={20} />
            </div>
            <div>
              <h1 className="text-base font-bold text-primary">站長收款與序號管理後台</h1>
              <p className="text-xs text-secondary">請輸入 Render 後端設定的 ADMIN_API_KEY</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-3">
            <input
              type="password"
              value={adminKey}
              onChange={(e) => setAdminKey(e.target.value)}
              placeholder="輸入 ADMIN_API_KEY..."
              required
              className="w-full px-3.5 py-2.5 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border)] text-sm font-mono text-primary focus:outline-none focus:border-amber-500"
            />
            {authError && (
              <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-400">
                {authError}
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
              <span>{loading ? "驗證中..." : "登入管理後台"}</span>
            </button>
          </form>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-primary flex items-center gap-2">
            <ShieldCheck size={20} className="text-amber-400" />
            <span>OmniTick 站長收款與序號管理後台</span>
          </h1>
          <p className="text-xs text-secondary mt-0.5">
            批次產生 Portaly VIP 序號，並一鍵核准銀行轉帳／街口／LINE Pay 付款回報
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAll(adminKey)}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-xs font-bold text-primary flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          <span>重新整理</span>
        </button>
      </div>

      {actionMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
          {actionMsg}
        </div>
      )}

      {/* 1. 轉帳付款回報審核區 (方案 C) */}
      <Card
        title={
          <div className="flex items-center gap-2">
            <Landmark size={16} className="text-emerald-400" />
            <span>轉帳 / 行動支付回報審核</span>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] font-mono">
                {pendingCount} 筆待審
              </span>
            )}
          </div>
        }
        headerAction={
          <div className="flex items-center gap-1 text-xs">
            <button
              type="button"
              onClick={() => setReportFilter("pending")}
              className={`px-2.5 py-1 rounded-md cursor-pointer ${
                reportFilter === "pending"
                  ? "bg-amber-500 text-slate-950 font-bold"
                  : "bg-[var(--bg-tertiary)] text-secondary"
              }`}
            >
              待審核 ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setReportFilter("all")}
              className={`px-2.5 py-1 rounded-md cursor-pointer ${
                reportFilter === "all"
                  ? "bg-amber-500 text-slate-950 font-bold"
                  : "bg-[var(--bg-tertiary)] text-secondary"
              }`}
            >
              全部 ({reports.length})
            </button>
          </div>
        }
      >
        {visibleReports.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted">目前沒有符合條件的付款回報</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[var(--border)] text-secondary text-[11px]">
                  <th className="py-2 px-2">時間</th>
                  <th className="py-2 px-2">使用者識別</th>
                  <th className="py-2 px-2">方案 / 金額</th>
                  <th className="py-2 px-2">方式 / 末五碼</th>
                  <th className="py-2 px-2">聯絡 / 備註</th>
                  <th className="py-2 px-2 text-right">狀態 / 操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {visibleReports.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--bg-tertiary)]/35">
                    <td className="py-2.5 px-2 text-muted whitespace-nowrap">
                      {new Date(r.created_at).toLocaleString("zh-TW", { hour12: false })}
                    </td>
                    <td className="py-2.5 px-2 text-primary font-bold">{r.user_key}</td>
                    <td className="py-2.5 px-2">
                      <span className="text-amber-400 font-bold">
                        {r.plan === "pro" ? "Pro" : "標準"} NT${r.amount}
                      </span>
                    </td>
                    <td className="py-2.5 px-2">
                      <span className="text-emerald-400 font-bold">{r.payment_method}</span>
                      <span className="ml-1.5 text-primary">{r.account_last5}</span>
                    </td>
                    <td className="py-2.5 px-2 text-secondary font-sans max-w-[220px] truncate">
                      {[r.contact_email, r.note].filter(Boolean).join(" / ") || "—"}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      {r.status === "pending" ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleApprove(r)}
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <CheckCircle2 size={12} />
                            <span>核准開通 30 天</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReject(r)}
                            className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 border border-rose-500/30 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <XCircle size={12} />
                            <span>駁回</span>
                          </button>
                        </div>
                      ) : (
                        <span
                          className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                            r.status === "approved"
                              ? "bg-emerald-500/20 text-emerald-400"
                              : "bg-rose-500/20 text-rose-400"
                          }`}
                        >
                          {r.status === "approved" ? `已開通 (${r.issued_code || "OK"})` : "已駁回"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* 2. 批次產生 Portaly / VIP 序號區 (方案 A) */}
      <Card
        title={
          <div className="flex items-center gap-2">
            <KeyRound size={16} className="text-sky-400" />
            <span>批次產生 VIP 兌換序號（貼入 Portaly 自動發貨庫存）</span>
          </div>
        }
      >
        <form onSubmit={handleGenerate} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
          <div>
            <label className="block text-[11px] text-secondary mb-1">方案</label>
            <select
              value={genPlan}
              onChange={(e) => setGenPlan(e.target.value as "standard" | "pro")}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border)] text-xs text-primary"
            >
              <option value="pro">Pro 旗艦版 (NT$299)</option>
              <option value="standard">標準版 (NT$99)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-secondary mb-1">效期天數</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={genDays}
              onChange={(e) => setGenDays(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border)] text-xs font-mono text-primary"
            />
          </div>
          <div>
            <label className="block text-[11px] text-secondary mb-1">產生組數 (1~50)</label>
            <input
              type="number"
              min={1}
              max={50}
              value={genCount}
              onChange={(e) => setGenCount(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border)] text-xs font-mono text-primary"
            />
          </div>
          <div>
            <label className="block text-[11px] text-secondary mb-1">備註</label>
            <input
              type="text"
              value={genNote}
              onChange={(e) => setGenNote(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border)] text-xs text-primary"
            />
          </div>
          <button
            type="submit"
            disabled={generating}
            className="py-2 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {generating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            <span>{generating ? "產生中..." : "立即批次產生"}</span>
          </button>
        </form>

        {latestCodes.length > 0 && (
          <div className="mt-4 p-3.5 rounded-xl bg-[var(--bg-primary)] border border-sky-500/35 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-sky-400">
                本次新產生 {latestCodes.length} 組序號（每行一組，可直接貼進 Portaly）
              </span>
              <button
                type="button"
                onClick={handleCopyBatch}
                className="px-2.5 py-1 rounded-md bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedAll ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                <span>{copiedAll ? "已全部複製" : "一鍵複製全部"}</span>
              </button>
            </div>
            <pre className="p-2.5 rounded-lg bg-slate-950 text-amber-300 text-xs font-mono overflow-x-auto max-h-48">
              {latestCodes.join("\n")}
            </pre>
          </div>
        )}
      </Card>

      {/* 3. 序號庫存清單 */}
      <Card
        title={
          <div className="flex items-center gap-2">
            <span>序號庫存明細</span>
            <span className="text-xs font-mono text-emerald-400">可用：{unusedCount} 組</span>
          </div>
        }
        headerAction={
          <div className="flex items-center gap-1 text-xs">
            {(["all", "unused", "redeemed", "revoked"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setCodeFilter(st)}
                className={`px-2 py-1 rounded-md cursor-pointer ${
                  codeFilter === st
                    ? "bg-accent text-white font-bold"
                    : "bg-[var(--bg-tertiary)] text-secondary"
                }`}
              >
                {st === "all" ? "全部" : st === "unused" ? "未使用" : st === "redeemed" ? "已兌換" : "已作廢"}
              </button>
            ))}
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs font-mono">
            <thead>
              <tr className="border-b border-[var(--border)] text-secondary text-[11px]">
                <th className="py-2 px-2">序號</th>
                <th className="py-2 px-2">方案 / 天數</th>
                <th className="py-2 px-2">狀態</th>
                <th className="py-2 px-2">兌換帳號</th>
                <th className="py-2 px-2">備註</th>
                <th className="py-2 px-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {visibleCodes.slice(0, 80).map((c) => (
                <tr key={c.id} className="hover:bg-[var(--bg-tertiary)]/35">
                  <td className="py-2 px-2 font-bold text-amber-300">{c.code}</td>
                  <td className="py-2 px-2">
                    {c.plan === "pro" ? "Pro" : "標準"} · {c.duration_days}天
                  </td>
                  <td className="py-2 px-2">
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                        c.status === "unused"
                          ? "bg-emerald-500/20 text-emerald-400"
                          : c.status === "redeemed"
                          ? "bg-sky-500/20 text-sky-400"
                          : "bg-slate-700 text-slate-400"
                      }`}
                    >
                      {c.status === "unused" ? "未使用" : c.status === "redeemed" ? "已兌換" : "已作廢"}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-secondary">{c.redeemed_by || "—"}</td>
                  <td className="py-2 px-2 text-muted font-sans max-w-[180px] truncate">{c.note || "—"}</td>
                  <td className="py-2 px-2 text-right">
                    {c.status === "unused" && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(c.code)}
                        className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 text-[10px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Ban size={11} />
                        <span>作廢</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
