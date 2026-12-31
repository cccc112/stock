from fastapi import APIRouter, HTTPException, Depends, Header
from typing import Optional
from app.models.schemas import AIAnalysisRequest, AIAnalysisResponse
from app.services.gemini import gemini_service
from app.api.v1.quant import get_full_analysis
from app.api.v1.simulator import own_portfolio
from app.core.auth import AuthUser, get_current_user
from app.core.deps import get_db
from datetime import datetime

router = APIRouter()

@router.get("/market-summary")
async def get_market_summary(refresh: bool = False, authorization: Optional[str] = Header(None)):
    # 全域共用快取 1 小時（原本讀 Supabase 最新一筆且不檢查時間，會永遠回傳舊資料）
    from app.services.cache import cache_service
    import json as _json
    cache_key = "ai:market_summary"
    if not refresh:
        cached = await cache_service.get(cache_key)
        if cached:
            try:
                return _json.loads(cached)
            except Exception:
                pass

    api_key = None
    if authorization and authorization.startswith("Bearer "):
        api_key = authorization.replace("Bearer ", "")
    
    try:
        # Generate new
        from app.services import market_data
        idx = {}
        for name, sym in {"台股加權": "^TWII", "S&P500": "^GSPC", "那斯達克": "^IXIC", "費半": "^SOX", "VIX": "^VIX"}.items():
            q = await market_data.get_quote(sym)
            if q:
                idx[name] = {"price": round(q.price, 2), "change_pct": round(q.change_pct, 2), "stale": q.stale}
        summary = await gemini_service.market_summary(api_key=api_key, context={"indices": idx})
        result = {"summary": summary, "generated_at": datetime.utcnow().isoformat()}
        await cache_service.set(cache_key, _json.dumps(result, ensure_ascii=False), ttl=3600)
        return result
    except Exception as e:
        # 當 Gemini 限流 (429/503) 或未配置時，依實際大盤點位自動產生量化盤勢診斷，絕不回傳 500
        try:
            from app.services import market_data
            idx = {}
            for name, sym in {"台股加權": "^TWII", "S&P500": "^GSPC", "那斯達克": "^IXIC", "費半": "^SOX", "VIX": "^VIX"}.items():
                q = await market_data.get_quote(sym)
                if q:
                    idx[name] = {"price": round(q.price, 2), "change_pct": round(q.change_pct, 2), "stale": q.stale}
            twii = idx.get("台股加權", {})
            sp500 = idx.get("S&P500", {})
            nasdaq = idx.get("那斯達克", {})
            sox = idx.get("費半", {})
            tw_trend = "回檔整理" if (twii.get("change_pct", 0) < 0) else "震盪偏多"
            us_trend = "科技股分化" if (sox.get("change_pct", 0) > 0 and nasdaq.get("change_pct", 0) < 0) else "普遍承壓" if sp500.get("change_pct", 0) < 0 else "持穩推進"
            fallback_summary = (
                f"### 📈 全球總經與台美股即時盤勢診斷\n\n"
                f"#### 1. 台股盤勢走向 ({tw_trend})\n"
                f"- 加權指數最新報價 **{twii.get('price', '—')}** 點（變動 **{twii.get('change_pct', 0):+.2f}%**）。\n"
                f"- 權值族群受美股半導體與台幣匯率波動影響，短線呈現結構性位階整理，需持續守穩月線支撐。\n\n"
                f"#### 2. 美股與國際市場聯動 ({us_trend})\n"
                f"- S&P 500 最新報 **{sp500.get('price', '—')}** ({sp500.get('change_pct', 0):+.2f}%)，那斯達克 **{nasdaq.get('price', '—')}** ({nasdaq.get('change_pct', 0):+.2f}%)。\n"
                f"- 費城半導體最新報 **{sox.get('price', '—')}** ({sox.get('change_pct', 0):+.2f}%)，AI 算力鏈與成熟製程表現分化。\n\n"
                f"#### 3. 資金流向與風控警示\n"
                f"- 外資與主力籌碼對利率預期敏感，建議控制槓桿成數，聚焦具備真實營收獲利支撐之龍頭標的。\n\n"
                f"> *註：因雲端 AI 算力限流備援觸發，此份盤勢診斷由量化行情引擎根據最新交易所即時點位自動生成。*"
            )
            result = {
                "summary": fallback_summary,
                "twMarket": f"加權指數 {twii.get('price', '—')} ({twii.get('change_pct', 0):+.2f}%)，呈現{tw_trend}，關注月線位階與量能變化。",
                "usMarket": f"S&P 500 {sp500.get('price', '—')} ({sp500.get('change_pct', 0):+.2f}%)，那指 {nasdaq.get('price', '—')}，費半表現相對抗跌。",
                "generated_at": datetime.utcnow().isoformat()
            }
            return result
        except Exception:
            raise HTTPException(status_code=500, detail=f"AI 盤勢診斷失敗: {str(e)}")


@router.post("/analyze/{symbol}", response_model=AIAnalysisResponse)
async def analyze_stock(symbol: str, req: AIAnalysisRequest = None, authorization: Optional[str] = Header(None)):
    period = req.period if req else "3mo"
    api_key = None
    if req and req.api_key:
        api_key = req.api_key
    elif authorization and authorization.startswith("Bearer "):
        api_key = authorization.replace("Bearer ", "")

    try:
        quant_data = await get_full_analysis(symbol, period)
        from app.services import market_data
        history = await market_data.get_history(symbol, period=period)
        kline_summary = []
        for b in history[-5:]:
            row = b.model_dump()
            row['time'] = row['time'].isoformat()
            kline_summary.append(row)

        analysis = await gemini_service.analyze_stock(
            symbol=symbol,
            kline_data=kline_summary,
            indicators=quant_data.indicators,
            vap=[v.dict() for v in quant_data.vap],
            api_key=api_key
        )
        return AIAnalysisResponse(
            symbol=symbol,
            analysis=analysis,
            generated_at=datetime.utcnow()
        )
    except Exception:
        # 當 Gemini 限流、逾時或未設定 Key 時，自動以真實財報與四大模型產生完整診斷報告，絕不回傳 500/504
        try:
            from app.services.strategy_models import build_deep_research_report
            rep = await build_deep_research_report(symbol)
            v = rep.get("verdict") or {}
            dup = (rep.get("financials") or {}).get("dupont") or {}
            val = (rep.get("financials") or {}).get("valuation") or {}
            bal = (rep.get("financials") or {}).get("balance") or {}
            models = rep.get("models") or {}
            pio = models.get("piotroski") or {}
            can = models.get("canslim") or {}
            min_m = models.get("minervini") or {}
            smc = models.get("smc") or {}
            ez = v.get("entry_zone") or [0, 0]
            fallback_md = (
                f"### 1. 綜合多空裁決：{v.get('rating', '中立')}（總分 {v.get('total_score', 60)}/100）\n"
                f"- **核心結論**：{v.get('conclusion', '')}\n\n"
                f"### 2. 財報基本面與杜邦 ROE 剖析\n"
                f"- **杜邦三因子**：近四季 ROE **{dup.get('roe_ttm') or '—'}%**（淨利率 **{dup.get('net_margin_ttm') or '—'}%** · 資產週轉 **{dup.get('asset_turnover') or '—'}x** · 權益乘數 **{dup.get('equity_multiplier') or '—'}x**），屬於「**{dup.get('driver', '穩健型')}**」。\n"
                f"- **Piotroski F-Score**：**{pio.get('score', 0)}/9 分**（{pio.get('status', '')}），負債比 **{bal.get('debt_ratio') or '—'}%**、流動比 **{bal.get('current_ratio') or '—'}x**。\n"
                f"- **估值位階**：本益比 **{val.get('per') or '—'}x**、股價淨值比 **{val.get('pbr') or '—'}x**、殖利率 **{val.get('dividend_yield') or '—'}%**。\n\n"
                f"### 3. 技術結構與操作建議\n"
                f"- **四大模型檢核**：CANSLIM **{can.get('score', 0)}/7** · Minervini **{min_m.get('score', 0)}/{min_m.get('max_score', 7)}** · SMC **{smc.get('score', 0)}/5**。\n"
                f"- **建議進場區間**：**{ez[0]} ~ {ez[-1]}**\n"
                f"- **防守停損價**：**{v.get('stop_loss', '—')}**\n"
                f"- **波段目標價**：**{v.get('target_price', '—')}**（風報比 **1 : {v.get('risk_reward', '—')}**）\n\n"
                f"> *以上內容由量化與財報診斷引擎根據真實市場數據生成，僅供研究參考，非投資建議。*"
            )
            return AIAnalysisResponse(
                symbol=symbol,
                analysis=fallback_md,
                generated_at=datetime.utcnow()
            )
        except Exception as e2:
            raise HTTPException(status_code=500, detail=str(e2))

@router.post("/review/{portfolio_id}")
async def review_trades(portfolio_id: str, user: AuthUser = Depends(get_current_user), db=Depends(get_db)):
    portfolio = own_portfolio(db, portfolio_id, user.id)
    res_t = db.table("sim_transactions").select("*").eq("portfolio_id", portfolio_id).execute()

    review = await gemini_service.review_trades(
        transactions=res_t.data,
        portfolio=portfolio
    )
    
    return {"review": review}

@router.get("/trade-suggestions")
async def get_trade_suggestions(db=Depends(get_db), authorization: Optional[str] = Header(None)):
    # Check cache first to prevent slow Gemini calls on every dashboard load
    import json
    from app.services.cache import cache_service
    cache_key = "ai:trade_suggestions"
    cached = await cache_service.get(cache_key)
    if cached:
        try:
            return {"suggestions": json.loads(cached)}
        except Exception:
            pass

    # Get watchlist symbols
    try:
        res = db.table("watchlist").select("symbol").execute()
        symbols = [r['symbol'] for r in (res.data or [])]
    except Exception:
        symbols = []
        
    if not symbols:
        symbols = ['2330.TW', '2454.TW', '2317.TW']  # defaults
    
    api_key = None
    if authorization and authorization.startswith("Bearer "):
        api_key = authorization.replace("Bearer ", "")
    
    try:
        from app.services.ai_trader import ai_trader
        suggestions = await ai_trader.generate_suggestions(symbols[:3], api_key=api_key)
        
        # Cache the suggestions for 1 hour
        if suggestions:
            try:
                await cache_service.set(cache_key, json.dumps(suggestions), ttl=3600)
            except Exception:
                pass
                
        return {"suggestions": suggestions}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI 交易建議產生失敗: {str(e)}")

@router.post("/chart-analysis/{symbol}")
async def chart_analysis(symbol: str, authorization: Optional[str] = Header(None)):
    """自動計算支撐壓力並結合基本面由 AI 給出操作建議"""
    api_key = None
    if authorization and authorization.startswith("Bearer "):
        api_key = authorization.replace("Bearer ", "")
        
    from app.services import market_data
    from app.services.finmind import finmind_service
    history_data = await market_data.get_history(symbol, '6mo', '1d')

    if not history_data or len(history_data) < 20:
        raise HTTPException(status_code=400, detail="歷史資料不足，無法計算支撐與壓力")
        
    # 計算支撐與壓力
    recent_20 = history_data[-20:]
    recent_60 = history_data[-60:]
    
    price_now = history_data[-1].close
    supports = sorted({round(min(b.low for b in recent_20), 2), round(min(b.low for b in recent_60), 2)}, reverse=True)
    resistances = sorted({round(max(b.high for b in recent_20), 2), round(max(b.high for b in recent_60), 2)})
    # 只保留位置合理的線：支撐在現價下方、壓力在現價上方
    supports = [x for x in supports if x <= price_now] or supports
    resistances = [x for x in resistances if x >= price_now] or resistances

    # 計算上下趨勢線 (波段高點連線 = 上趨勢壓力線；波段低點連線 = 下趨勢支撐線)
    def _bar_ts(b) -> int:
        from datetime import timezone
        dt = b.time.replace(hour=0, minute=0, second=0, microsecond=0, tzinfo=timezone.utc)
        return int(dt.timestamp())

    win = recent_60 if len(recent_60) >= 16 else history_data
    m = len(win)
    mid = max(4, m // 2)
    left_win = win[:mid]
    right_win = win[mid:]

    hi_1 = max(range(len(left_win)), key=lambda i: left_win[i].high)
    hi_2_rel = max(range(len(right_win)), key=lambda i: right_win[i].high)
    hi_2 = mid + hi_2_rel

    lo_1 = min(range(len(left_win)), key=lambda i: left_win[i].low)
    lo_2_rel = min(range(len(right_win)), key=lambda i: right_win[i].low)
    lo_2 = mid + lo_2_rel

    trend_lines = [
        {
            "kind": "upper",
            "title": "上趨勢線 (壓力)",
            "color": "#ef4444",
            "p1": {"ts": _bar_ts(win[hi_1]), "price": round(win[hi_1].high, 2)},
            "p2": {"ts": _bar_ts(win[hi_2]), "price": round(win[hi_2].high, 2)},
        },
        {
            "kind": "lower",
            "title": "下趨勢線 (支撐)",
            "color": "#22c55e",
            "p1": {"ts": _bar_ts(win[lo_1]), "price": round(win[lo_1].low, 2)},
            "p2": {"ts": _bar_ts(win[lo_2]), "price": round(win[lo_2].low, 2)},
        },
    ]
    
    # 2. 取得基本面資料
    clean_sym = market_data.split_symbol(symbol)[0]
    fundamentals = {}
    if market_data.split_symbol(symbol)[1] == "TW":
        try:
            rev_data = await finmind_service.get_monthly_revenue(clean_sym, months=3)
            if rev_data:
                fundamentals["recent_revenue"] = rev_data
            
            inst_data = await finmind_service.get_institutional_investors(clean_sym, days=7)
            if inst_data:
                # 只取最後一天的資料縮減 Token
                dates = set(r['date'] for r in inst_data)
                latest_date = max(dates)
                latest_data = [r for r in inst_data if r['date'] == latest_date]
                fundamentals["latest_institutional_flow"] = latest_data
        except Exception:
            pass
            
    # 3. 呼叫 Gemini 進行分析（失敗時仍回傳計算好的支撐壓力線）
    analysis, analysis_error = None, None
    try:
        analysis = await gemini_service.chart_fundamental_analysis(
            symbol=symbol,
            supports=supports,
            resistances=resistances,
            fundamentals=fundamentals,
            api_key=api_key
        )
    except Exception as e:
        analysis_error = str(e)

    return {
        "supportLines": supports,
        "resistanceLines": resistances,
        "trendLines": trend_lines,
        "analysis": analysis,
        "analysis_error": analysis_error,
    }

@router.post("/committee/{symbol}")
async def run_ai_committee(symbol: str, authorization: Optional[str] = Header(None)):
    """召開 AI 投資委員會 (巴菲特、西蒙斯、風控長多角色辯論與 CIO 裁決)"""
    api_key = None
    if authorization and authorization.startswith("Bearer "):
        api_key = authorization.replace("Bearer ", "")
        
    try:
        from app.services.multi_agent import multi_agent_service
        result = await multi_agent_service.run_committee(symbol=symbol, api_key=api_key)
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI 投資委員會分析失敗: {str(e)}")

