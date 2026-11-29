# BTC 1-minute scalping bot — btc-race-4h-20261129-1500

[![make.fun](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/ovokai/btc-race-4h-20261129-v2/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/ovokai/btc-race-4h-20261129-v2/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)

[Bounty page](https://make.fun/bounty/btc-race-4h-20261129-1500)

## What it does

Trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long only,
starting from $1,000 of paper money. One order fills at the next bar's open,
and a full-size round trip costs about 26 bps in fees, slippage and pool
impact — while the market's average 1-minute move is only about 2.4 bps. So
this bot does the opposite of scalping every wiggle: it rides the trend,
trades rarely, and sizes in small slices.

- **Trend filter:** two simple moving averages of the closes, fast 13 bars and
  slow 120 bars. It enters only while the close sits at least 5 bps above the
  fast average and (once it exists) above the slow average.
- **Exits:** the close falls 15 bps or more below the fast average, or the
  position's value drops 120 bps below the highest value it reached while
  held (a trailing stop). The trailing stop is what saves the bot during the
  dev window's sharp mid-window dip.
- **Sizing:** the position is built in $100 slices (the minimum buy), at most
  10 slices ($1,000), at most 2 buy orders per bar so the slices land on
  different opens and each pays only its own small impact. Exits sell
  2 slices per order, at most 2 orders per bar, so every sell order stays
  above the $100 minimum notional even after the price has slipped; a chunk
  that would fall under it is only sent when it empties the whole position.
- **Bookkeeping:** the slice count is rebuilt from the fills each batch
  reports, never from the orders sent, so a rejected order can never corrupt
  it.

Everything is deterministic: plain float64 averages over the closes seen, no
clock, no randomness, no environment reads. The same bars always give the
same orders.

## Local score (dev window, kit `grade-local --driver process`)

- Net PnL: **+$9.20 USDC** (gate needs > $0)
- Trades: 76, rejected: 0, max drawdown: 1.06%
- Net PnL at 2x fees: +$4.96 (still positive if every fee doubled)

## Layout

- `main.ts` — the bot (Node 22, TypeScript, standard library only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` protocol shim
- `.makefun/owner.json` — claim file naming the entrant's wallet
- `LICENSE` — MIT
