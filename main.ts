// BTC 1-minute scalping bot for btc-race-4h-20261129-1500.
//
// Idea, from measuring the published dev window (1,440 one-minute cbBTC bars):
// the market is extremely quiet (1-minute returns average 2.4 bps in size, a third
// of the bars are flat) while one full-size round trip costs about 26 bps in fees,
// slippage and pool impact. Frequent trading therefore bleeds out: the kit's own
// EMA-cross baseline loses $91 on the dev window. What works is the opposite:
// be long through the trend, trade rarely, and size in small slices so each fill
// pays almost no price impact.
//
//   - Trend filter: two simple moving averages of the closes, fast 13 bars and
//     slow 120 bars. Enter only while the close sits at least 5 bps above the
//     fast average and (once it exists) above the slow average.
//   - Exit: the close falls 15 bps or more below the fast average, or the
//     position's value drops 120 bps below the highest value it reached while
//     held (a trailing stop). The trailing stop is what saves the bot during
//     the dev window's sharp mid-window dip; without it the same rules lose.
//   - Sizing: the position is built in $100 slices (the minimum buy), at most
//     10 slices ($1,000), at most 2 buy orders per bar so the slices land on
//     different opens and each pays only its own small impact. Exits sell
//     2 slices per order, at most 2 orders per bar, so every sell order stays
//     above the $100 minimum notional even after the price has slipped; a chunk
//     that would fall under it is only sent when it empties the whole position.
//   - The slice count is rebuilt from the fills each batch reports, never from
//     the orders sent, so a rejected order can never corrupt the bookkeeping.
//
// Everything is deterministic: plain float64 averages over the closes seen, no
// clock, no randomness, no environment reads. The same bars always give the
// same orders.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Fast trend average, in bars. */
const FAST_BARS = 13;
/** Slow trend average, in bars. */
const SLOW_BARS = 120;
/** Entry needs the close this many bps above the fast average. */
const ENTRY_BAND_BPS = 5;
/** Exit when the close is this many bps below the fast average. */
const EXIT_BAND_BPS = 15;
/** Trailing stop: exit when the position value is this many bps under its peak. */
const TRAIL_BPS = 120;
/** One slice, in USDC. */
const SLICE_USDC = 100;
/** At most this many slices (10 x $100 = the whole $1,000). */
const MAX_SLICES = 10;
/** At most this many buy orders in one reply. */
const BUYS_PER_BAR = 2;
/** Slices sold by one sell order. */
const SLICES_PER_SELL = 2;
/** At most this many sell orders in one reply. */
const SELLS_PER_BAR = 2;
/** Every order caps its slippage at 1% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;
/** The symbol this competition trades. */
const SYMBOL = 'CBBTC';

const SLICE_UNITS = 100_000_000n; // $100 in micro-USDC
const MIN_NOTIONAL_UNITS = 100_000_000n;

/** Closes seen so far, as plain numbers (price units straight from the bars). */
const closes: number[] = [];
/** Slices currently held, rebuilt from the fills each batch reports. */
let slicesHeld = 0;
/** Highest position value (USDC) seen while the current position is held. */
let peakValueUsd = 0;
/** Running counter for client ids. */
let nextId = 1;

/** Simple moving average of the last `span` closes, or null before it exists. */
function sma(span: number): number | null {
  if (closes.length < span) return null;
  let sum = 0;
  for (let i = closes.length - span; i < closes.length; i++) sum += closes[i];
  return sum / span;
}

/** Parse how many slices a filled sell order removed, from its client id. */
function sellTake(clientId: string): number {
  const at = clientId.indexOf('x');
  if (at < 0) return 0;
  const n = Number(clientId.slice(at + 1));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // First, fold in the fills of the orders sent on the previous batch: this
    // is the only place the slice count changes, so rejections cannot corrupt it.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        slicesHeld += 1;
      } else {
        slicesHeld -= sellTake(fill.client_id);
        if (slicesHeld < 0) slicesHeld = 0;
      }
    }
    if (state.warmingUp) return [];

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(Number(bar.c));

    const fast = sma(FAST_BARS);
    if (fast === null) return [];
    const slow = sma(SLOW_BARS);
    const close = Number(bar.c);
    const held = state.positions.get(SYMBOL);
    const qty = held === undefined ? 0n : BigInt(held.qty);
    const valueUsd = Number(state.value(SYMBOL, qty)) / 1e6;

    const orders: (BuyInput | SellInput)[] = [];
    const aboveFastBps = ((close / fast) - 1) * 10000;
    const trendUp = aboveFastBps >= ENTRY_BAND_BPS && (slow === null || close > slow);

    if (slicesHeld === 0) {
      // Flat: only enter on a confirmed uptrend.
      if (!trendUp) return [];
      let cash = state.cash;
      for (let i = 0; i < BUYS_PER_BAR && slicesHeld + orders.length < MAX_SLICES; i++) {
        if (cash < SLICE_UNITS) break;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_UNITS, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `b${nextId++}` });
        cash -= SLICE_UNITS;
      }
      return orders;
    }

    // Holding: track the peak value, then check the two exit triggers.
    if (valueUsd > peakValueUsd) peakValueUsd = valueUsd;
    const belowFastBps = ((close / fast) - 1) * 10000;
    const trailingHit = peakValueUsd > 0 && ((peakValueUsd - valueUsd) / peakValueUsd) * 10000 >= TRAIL_BPS;
    const exitSignal = trailingHit || belowFastBps <= -EXIT_BAND_BPS;

    if (exitSignal) {
      // Sell in chunks of SLICES_PER_SELL slices. A chunk worth under $100 at
      // the latest close is only sent when it empties the whole position (the
      // harness exempts an emptying sell from the minimum notional).
      const perSliceQty = qty / BigInt(slicesHeld);
      let remaining = slicesHeld;
      let soldQty = 0n;
      for (let i = 0; i < SELLS_PER_BAR && remaining > 0; i++) {
        const take = Math.min(SLICES_PER_SELL, remaining);
        let sellQty = take === remaining ? qty - soldQty : perSliceQty * BigInt(take);
        if (sellQty <= 0n) break;
        if (take < remaining && Number(state.value(SYMBOL, sellQty)) < Number(MIN_NOTIONAL_UNITS)) {
          // Too small to sell on its own: empty the whole position instead.
          sellQty = qty - soldQty;
          orders.push({ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${nextId++}x${remaining}` });
          break;
        }
        orders.push({ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${nextId++}x${take}` });
        soldQty += sellQty;
        remaining -= take;
      }
      if (remaining === 0) peakValueUsd = 0;
      return orders;
    }

    // Still in the trend and not full yet: keep adding slices.
    if (trendUp && slicesHeld < MAX_SLICES) {
      let cash = state.cash;
      for (let i = 0; i < BUYS_PER_BAR && slicesHeld + orders.length < MAX_SLICES; i++) {
        if (cash < SLICE_UNITS) break;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_UNITS, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `b${nextId++}` });
        cash -= SLICE_UNITS;
      }
    }
    return orders;
  },
});
