import uuid
from datetime import datetime
from typing import List

from fastapi import APIRouter, Depends, HTTPException

from app.api.v1.stocks import get_quote
from app.core.auth import AuthUser, get_current_user
from app.core.deps import get_db
from app.models.schemas import (
    PnLSummary,
    PortfolioHolding,
    PortfolioTransaction,
    PortfolioTxCreate,
    TransactionType,
)
from app.services import market_data

router = APIRouter()


def _transactions_of(db, user_id: str):
    return (
        db.table("portfolio_transactions")
        .select("*")
        .eq("user_id", user_id)
        .order("timestamp", desc=True)
        .execute()
        .data
    )


async def holdings_for_user(db, user_id: str) -> List[PortfolioHolding]:
    """由單一帳號自己的交易紀錄計算目前持股"""
    rows = _transactions_of(db, user_id)
    if not rows:
        return []

    holdings_dict = {}
    for t in reversed(rows):
        sym = t["symbol"]
        if sym not in holdings_dict:
            holdings_dict[sym] = {"shares": 0, "total_cost": 0, "market": t["market"]}

        shares = float(t["shares"])
        price = float(t["price"])

        if t["type"] == TransactionType.BUY.value:
            holdings_dict[sym]["shares"] += shares
            holdings_dict[sym]["total_cost"] += shares * price
        elif t["type"] == TransactionType.SELL.value:
            sold_shares = float(t["shares"])
            if holdings_dict[sym]["shares"] > 0:
                avg = holdings_dict[sym]["total_cost"] / holdings_dict[sym]["shares"]
                holdings_dict[sym]["total_cost"] -= avg * sold_shares
            holdings_dict[sym]["shares"] -= sold_shares

    names = await market_data.tw_name_map()
    holdings = []
    for sym, data in holdings_dict.items():
        if data["shares"] > 0:
            avg_price = data["total_cost"] / data["shares"]
            try:
                quote = await get_quote(sym)
                current_price = quote.price
            except Exception:
                current_price = avg_price

            pnl = (current_price - avg_price) * data["shares"]
            pnl_pct = (current_price - avg_price) / avg_price * 100 if avg_price > 0 else 0

            holdings.append(
                PortfolioHolding(
                    name=names.get(market_data.split_symbol(sym)[0], ""),
                    symbol=sym,
                    shares=data["shares"],
                    avg_price=avg_price,
                    current_price=current_price,
                    pnl=pnl,
                    pnl_pct=pnl_pct,
                    market=data["market"],
                )
            )

    return holdings


@router.get("/holdings", response_model=List[PortfolioHolding])
async def get_holdings(user: AuthUser = Depends(get_current_user), db=Depends(get_db)):
    return await holdings_for_user(db, user.id)


@router.post("/transactions", response_model=PortfolioTransaction)
async def record_transaction(
    tx: PortfolioTxCreate,
    user: AuthUser = Depends(get_current_user),
    db=Depends(get_db),
):
    if tx.price <= 0 or tx.shares <= 0:
        raise HTTPException(status_code=400, detail="價格與股數必須大於 0")
    try:
        when = datetime.fromisoformat(tx.date) if tx.date else datetime.utcnow()
    except ValueError:
        raise HTTPException(status_code=400, detail="日期格式需為 YYYY-MM-DD")
    res = db.table("portfolio_transactions").insert(
        {
            "id": str(uuid.uuid4()),
            "user_id": user.id,
            "symbol": tx.symbol.strip().upper(),
            # 市場以代號為準：純數字(含 00679B 這類 ETF)必為台股，避免使用者忘了切換市場
            "market": "TW" if market_data.split_symbol(tx.symbol.strip())[1] == "TW" else tx.market.value,
            "type": tx.type.value,
            "price": tx.price,
            "shares": tx.shares,
            "fee": tx.fee,
            "tax": tx.tax,
            "timestamp": when.isoformat(),
        }
    ).execute()
    if not res.data:
        raise HTTPException(status_code=500, detail="Failed to record transaction")
    return PortfolioTransaction(**res.data[0])


@router.get("/transactions", response_model=List[PortfolioTransaction])
async def get_transactions(user: AuthUser = Depends(get_current_user), db=Depends(get_db)):
    return [PortfolioTransaction(**t) for t in _transactions_of(db, user.id)]


@router.get("/summary", response_model=PnLSummary)
async def get_summary(user: AuthUser = Depends(get_current_user), db=Depends(get_db)):
    holdings = await holdings_for_user(db, user.id)

    pnl_twd = sum(h.pnl for h in holdings if h.market == "TW")
    pnl_usd = sum(h.pnl for h in holdings if h.market == "US")

    return PnLSummary(total_pnl_twd=pnl_twd, total_pnl_usd=pnl_usd)


@router.delete("/holdings/{symbol}")
async def delete_holding(
    symbol: str,
    user: AuthUser = Depends(get_current_user),
    db=Depends(get_db),
):
    clean_sym = symbol.strip().upper()
    db.table("portfolio_transactions").delete().eq("symbol", clean_sym).eq("user_id", user.id).execute()
    return {"status": "success", "deleted_symbol": clean_sym}
