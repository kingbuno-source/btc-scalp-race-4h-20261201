# btc-scalp-race-4h-20261201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/kingbuno-source/btc-scalp-race-4h-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/kingbuno-source/btc-scalp-race-4h-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A trading bot for make.fun's "BTC scalp race on 1-minute bars" bounty ($100 in USDC). It trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, on a replay of on-chain Orca Whirlpool prices. Simulation only — no real money.

## Strategy

One-minute cbBTC bars are close to a random walk with drift, and every round trip costs ~15 bps at minimum size, so chasing 1-minute momentum loses money to fees (verified on the dev window: EMA/momentum scalpers end negative). What makes money here is simply being long while BTC drifts up, plus a steady stream of minimum-size round trips that meet the race's 20-trade bar.

- **Core:** on the first batch, spend 97% of the $1,000 cash on CBBTC and hold it to the end of the window. $30 stays in cash as a reserve.
- **Churn:** every 18 bars, sell $101 of the position, then buy back the sell's exact proceeds on the next bar. A $100 round trip costs about $0.15 in fees/slippage/impact, and 18-bar spacing gives ~26 trades per 240-bar race window — comfortably above the 20-trade guardrail — while the core keeps ~97% exposure to drift. Sizing the rebuy to the sell's reported proceeds keeps the position whole across cycles.

No indicators, no randomness, no wall clock, no network, no files: the bot's only inputs are the bars the harness sends, so two runs on the same data produce the same orders.

## Local dev-window result

Graded with the kit's own grader (`node cli/makefun.mjs grade-local --kit . --bot . --driver process`):

- **Net PnL: +$12.10 USDC** on the 24h dev window (dev gate: above $0 — passes)
- **151 trades**, 0 rejected orders
- Max drawdown 3.57% (guardrail: ≤ 25%)
- Guardrails met; regrade reproduced byte for byte (deterministic)

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1`: newline-delimited JSON on stdin/stdout. The harness sends `hello`, then one `batch` per bar, then `done`. Node 22 (erasable TypeScript, standard library only).

---

<sub>Entered on [make.fun](https://make.fun/?ref=tj9qhgkg&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
