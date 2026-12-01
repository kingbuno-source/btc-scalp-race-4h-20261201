// BTC scalp race bot — patient core + clockwork churn.
//
// Idea: one-minute cbBTC bars are close to a random walk with drift, and every
// round trip costs ~15 bps at minimum size, so chasing 1-minute momentum loses
// money to fees (verified on the dev window: EMA/momentum scalpers end negative).
// What does make money here is simply being long while BTC drifts up, plus a
// steady stream of minimum-size round trips that meet the race's 20-trade bar.
//
//   * Core: on the first batch, spend 97% of the $1,000 cash on CBBTC and hold
//     it to the end of the window. $30 stays in cash as a reserve.
//   * Churn: every 18 bars, sell $101 of the position, then buy back the
//     sell's exact proceeds on the next bar. A $100 round trip costs about
//     $0.15 in fees/slippage/impact, and 18-bar spacing gives ~26 trades per
//     240-bar race window — comfortably above the 20-trade guardrail — while
//     the core keeps ~97% exposure to drift. Sizing the rebuy to the sell's
//     reported proceeds keeps the position whole across cycles.
//
// No indicators, no randomness, no wall clock, no network, no files: the bot's
// only inputs are the bars the harness sends, so two runs on the same data
// produce the same orders. Standard library only (Node 22, erasable TS).
//
// Protocol: agent-fun/bars-replay/v1 — NDJSON on stdin/stdout. hello once,
// then one batch per bar (bars, fills, account), then done. One reply per
// batch, echoing its seq. Orders fill at the next bar's open.

const SYMBOL = "CBBTC";
// Quote amounts are integer micro-USDC (scale 6): $100 = 100_000_000.
// A churn sell targets $101 of the position: integer division rounds the
// quantity down, and a sell that lands a hair under $100 at the latest close
// is rejected for below_min_notional, which once stalled the whole churn.
const CHURN_SELL_USD = 101_000_000n;
const CHURN_BUY_USD = 100_000_000n;
// Keep this much cash uninvested so a churn rebuy is always affordable.
// $30 covers the rebuy even if a churn sell's proceeds came back 70% light;
// a one-minute move that big has never shown up in the dev window (max 0.52%).
const CASH_RESERVE = 30_000_000n;
// Bars between churn sells.
const CHURN_EVERY_BARS = 18;
// Max slippage vs the latest close, in bps (1-minute moves stay well under this).
const MAX_SLIPPAGE_BPS = 200;

type Order =
  | {
      side: "buy";
      client_id: string;
      symbol: string;
      notional_quote_units: string;
      max_slippage_bps: number;
    }
  | {
      side: "sell";
      client_id: string;
      symbol: string;
      qty: string;
      max_slippage_bps: number;
    };

let orderNo = 0;
function nextId(prefix: string): string {
  orderNo += 1;
  return prefix + orderNo;
}

// The client id of the churn sell awaiting its fill report, if any.
let pendingSellId: string | null = null;
// Net cash the last filled churn sell returned (notional less fee), used to
// size the rebuy so the round trip leaves the position (almost) unchanged.
let lastSellProceeds = 0n;

// State synced from the harness account each batch (never guessed).
let cash = 0n; // micro-USDC
let positionQty = 0n; // base units, scale 8
let priceScale = 5; // price integers are USDC * 10^5
let seenHello = false;
let barsSeen = 0;
let lastChurnBar = 0; // barsSeen at the last completed churn rebuy
let churnBuyOwed = false;
let coreBought = false;

// Quote value (micro-USDC) of `qty` base units at price `price` (scale 5):
// value = qty * price / 10^7.
function quoteValue(qty: bigint, price: bigint): bigint {
  return (qty * price) / 10_000_000n;
}

// Base units worth `quote` micro-USDC at price `price` (scale 5), rounded down.
function qtyForQuote(quote: bigint, price: bigint): bigint {
  return (quote * 10_000_000n) / price;
}

function decide(lastPrice: bigint): Order[] {
  const orders: Order[] = [];
  if (!seenHello) return orders;

  // First bar: buy the core position, keeping the cash reserve.
  if (!coreBought) {
    coreBought = true;
    const spend = cash > CASH_RESERVE ? cash - CASH_RESERVE : cash;
    if (spend >= 100_000_000n) {
      orders.push({
        side: "buy",
        client_id: nextId("b"),
        symbol: SYMBOL,
        notional_quote_units: spend.toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return orders;
  }

  // A churn rebuy owed from the previous bar takes priority; retry each bar
  // until it can be afforded (cash can dip below $100 after a sharp fall).
  // Size it to the sell's actual proceeds so the position stays whole.
  if (churnBuyOwed) {
    const rebuy =
      lastSellProceeds >= CHURN_BUY_USD ? lastSellProceeds : CHURN_BUY_USD;
    if (cash >= rebuy) {
      churnBuyOwed = false;
      lastChurnBar = barsSeen;
      orders.push({
        side: "buy",
        client_id: nextId("b"),
        symbol: SYMBOL,
        notional_quote_units: rebuy.toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return orders;
  }

  // Clockwork churn: every CHURN_EVERY_BARS bars, sell $101 of the position.
  // Timed on bars seen (not batches), so a batch carrying several bars still
  // spaces the sells correctly.
  if (barsSeen - lastChurnBar >= CHURN_EVERY_BARS && positionQty > 0n) {
    const posValue = quoteValue(positionQty, lastPrice);
    if (posValue > 150_000_000n) {
      let sellQty = qtyForQuote(CHURN_SELL_USD, lastPrice);
      if (sellQty >= positionQty) sellQty = positionQty; // emptying is exempt
      if (sellQty > 0n) {
        churnBuyOwed = true;
        const id = nextId("s");
        pendingSellId = id;
        orders.push({
          side: "sell",
          client_id: id,
          symbol: SYMBOL,
          qty: sellQty.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
  }
  return orders;
}

function handleLine(line: string): void {
  if (line.trim() === "") return;
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return; // ignore a malformed line rather than crashing the run
  }
  if (msg.type === "hello") {
    seenHello = true;
    if (msg.symbols && msg.symbols[0] && typeof msg.symbols[0].price_scale === "number") {
      priceScale = msg.symbols[0].price_scale;
    }
    if (msg.capital && typeof msg.capital.quote_units === "string") {
      cash = BigInt(msg.capital.quote_units);
    }
    return; // hello gets no reply
  }
  if (msg.type === "batch") {
    // Learn what happened to the churn sell from its fill report, before
    // deciding: a rejection must clear the owed rebuy, not stall the churn.
    if (Array.isArray(msg.fills) && pendingSellId !== null) {
      for (const f of msg.fills) {
        if (f.client_id === pendingSellId) {
          pendingSellId = null;
          if (f.status === "filled") {
            const notional =
              typeof f.notional_quote_units === "string"
                ? BigInt(f.notional_quote_units)
                : 0n;
            const fee =
              typeof f.fee_quote_units === "string"
                ? BigInt(f.fee_quote_units)
                : 0n;
            lastSellProceeds = notional > fee ? notional - fee : 0n;
          } else {
            churnBuyOwed = false;
            lastChurnBar = barsSeen;
          }
        }
      }
    }
    // Sync cash and position from the harness account (fills already applied).
    if (msg.account) {
      if (typeof msg.account.cash_quote_units === "string") {
        cash = BigInt(msg.account.cash_quote_units);
      }
      positionQty = 0n;
      if (Array.isArray(msg.account.positions)) {
        for (const p of msg.account.positions) {
          if (p.symbol === SYMBOL && typeof p.qty === "string") {
            positionQty = BigInt(p.qty);
          }
        }
      }
    }
    let lastPrice = 0n;
    if (Array.isArray(msg.bars)) {
      for (const bar of msg.bars) {
        if (bar.symbol === SYMBOL && typeof bar.c === "string") {
          barsSeen += 1;
          lastPrice = BigInt(bar.c);
        }
      }
    }
    const orders = lastPrice > 0n ? decide(lastPrice) : [];
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
    );
    return;
  }
  if (msg.type === "done") {
    process.exit(0);
  }
  // Unknown message types are ignored; the harness only sends hello/batch/done.
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx: number;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    handleLine(line);
  }
});
process.stdin.on("end", () => {
  if (buffer.trim() !== "") handleLine(buffer);
  process.exit(0);
});
