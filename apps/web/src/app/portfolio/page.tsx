"use client";

import { useState, useEffect } from "react";
import Tabs from "@/components/ui/Tabs";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import PnLSummary from "@/components/portfolio/PnLSummary";
import HoldingTable from "@/components/portfolio/HoldingTable";
import TransactionForm from "@/components/portfolio/TransactionForm";
import SimulatorPage from "@/app/simulator/page";
import { Plus } from "lucide-react";
import { apiPortfolio } from "@/lib/api";
import { saveSyncedRealHoldings } from "@/lib/holdingsSync";
import { requestLoginModal } from "@/hooks/useAuth";

export default function PortfolioPage() {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [holdings, setHoldings] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [needsLogin, setNeedsLogin] = useState(false);

  const fetchHoldings = async () => {
    try {
      const [holdingsRes, summaryRes] = await Promise.all([
        apiPortfolio.getHoldings(),
        apiPortfolio.getSummary(),
      ]);
      setHoldings(holdingsRes.data);
      saveSyncedRealHoldings(holdingsRes.data);
      setSummary(summaryRes.data);
      setNeedsLogin(false);
    } catch (e) {
      if ((e as { response?: { status?: number } })?.response?.status === 401) {
        setNeedsLogin(true);
        setHoldings([]);
        setSummary(null);
      } else {
        console.error(e);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHoldings();
    // 登入、登出或換帳號後重新讀取，畫面上不留前一個帳號的持股
    window.addEventListener("stock_auth_changed", fetchHoldings);
    return () => window.removeEventListener("stock_auth_changed", fetchHoldings);
  }, []);

  return (
    <div className="animate-fade-in max-w-6xl mx-auto space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight mb-1">投資組合與模擬交易</h1>
          <p className="text-secondary text-sm">
            追蹤真實部位損益，或使用模擬資金進行無風險練習與 AI 交易覆盤
          </p>
        </div>
        <Button onClick={() => setIsFormOpen(true)}>
          <Plus size={16} />
          <span>新增真實交易</span>
        </Button>
      </div>

      <Tabs
        tabs={[
          {
            id: "real-portfolio",
            label: "真實庫存與損益",
            content: (
              <div className="space-y-6">
                <PnLSummary summary={summary} holdings={holdings} />
                <Card className="min-h-[360px]">
                  {loading ? (
                    <div className="text-center py-12 text-secondary">載入中...</div>
                  ) : needsLogin ? (
                    <div className="text-center py-12 text-secondary space-y-3">
                      <p>請登入 Google 帳號查看您自己的持股</p>
                      <Button onClick={requestLoginModal}>登入</Button>
                    </div>
                  ) : (
                    <HoldingTable holdings={holdings} onUpdate={fetchHoldings} />
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "simulator",
            label: "AI 模擬交易練習",
            content: <SimulatorPage />,
          },
        ]}
      />

      <TransactionForm
        isOpen={isFormOpen}
        onClose={() => {
          setIsFormOpen(false);
          fetchHoldings();
        }}
      />
    </div>
  );
}
