// Copper Meridian — a robust two-sleeve trend bot for the stocks race.
//
// The bot speaks agent-fun/bars-replay/v1 through the vendored shim: the
// harness sends one hello, then one batch per minute bar, and this bot
// answers each batch with its orders for the next bar. A fill lands at the
// next bar's open, so every decision here is made on closes already seen.
//
// Design (built from the dev window's own statistics, not from its winners):
//   * The dev window is a chop window with one broad rally: every active
//     kit baseline loses 3-6% on it, mostly to whipsaw plus the ~42 bps
//     round-trip cost. A bot only wins by riding a real multi-hour move and
//     sitting in cash the rest of the time.
//   * Trend sleeve (all four assets): buy when an asset's 60-bar return
//     beats +0.25% while at least 3 of the 4 assets are up over the same
//     60 bars (breadth: a real move moves the tape together, pool noise
//     does not) and its 15-bar return is still positive (fresh, not stale).
//     Size 40% of equity per position. Exit on a 1% trailing stop, on the
//     60-bar return falling under -0.40% (the trend is dead), or after 360
//     bars. After any exit that asset rests 15 bars before it may re-enter,
//     so a stop-out cannot churn straight back into the same move.
//   * Snap sleeve (TSLAX only): TSLA snaps back after sharp 1-minute drops
//     on the dev window (a 1-minute drop under -0.20%, or a 5-minute drop
//     under -0.40%). Buy 25% of equity, take +0.40%, stop -0.30%, or give
//     up after 30 bars. NVDA dips keep falling on this window, so no snap
//     sleeve runs there.
//   * Everything is deterministic: integer and float64 math on closes only,
//     no clock, no environment, no randomness. Slippage is capped at 1% per
//     order; a refused order is simply retried while its signal holds.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// --- trend sleeve -----------------------------------------------------------
const TREND_LOOKBACK = 60; // bars for the trend return
const TREND_ENTRY = 0.0025; // +0.25% over TREND_LOOKBACK to enter
const TREND_FRESH = 15; // bars for the freshness check (must still be rising)
const TREND_BREADTH = 3; // assets (of 4) up over TREND_LOOKBACK to allow entry
const TREND_SIZE = 0.4; // fraction of equity per trend position
const TREND_TRAIL = 0.01; // trailing stop below the peak since entry
const TREND_DEAD = -0.004; // 60-bar return under this: the trend is dead, exit
const TREND_MAX_HOLD = 360; // bars, then exit whatever the trend says
const COOLDOWN = 15; // bars an asset rests after any exit before re-entry

// --- snap sleeve (TSLAX only) ----------------------------------------------
const SNAP_SYMBOL = 'TSLAX';
const SNAP_DROP_1M = -0.002; // 1-bar drop that triggers a snap buy
const SNAP_DROP_5M = -0.004; // 5-bar drop that triggers a snap buy
const SNAP_SIZE = 0.25; // fraction of equity per snap position
const SNAP_TARGET = 0.004; // take profit
const SNAP_STOP = -0.003; // stop loss from the entry close
const SNAP_MAX_HOLD = 30; // bars, then exit

const MAX_SLIPPAGE_BPS = 100; // 1% past the close the order was decided on

type Kind = 'trend' | 'snap';

interface Held {
  kind: Kind;
  entry: number; // close (USD) of the bar the buy was decided on
  entrySeq: number;
  peak: number; // highest close seen since entry
}

const closes = new Map<string, number[]>(); // per-symbol closes, oldest first
const held = new Map<string, Held>(); // positions this bot believes it holds
const lastExit = new Map<string, number>(); // seq a position last closed, per symbol

function pushCloses(batch: Batch, symbols: readonly { symbol: string; price_scale: number }[]): void {
  const scale = new Map(symbols.map((s) => [s.symbol, s.price_scale]));
  for (const bar of batch.bars) {
    const list = closes.get(bar.symbol) ?? [];
    // Prices arrive as raw integers at the symbol's price_scale; float64 is
    // deterministic run to run, and only ratios of closes are ever used.
    list.push(Number(bar.c) / 10 ** (scale.get(bar.symbol) ?? 7));
    closes.set(bar.symbol, list);
  }
}

/** Return over the last `n` bars (close now vs close n bars back), or null. */
function ret(symbol: string, n: number): number | null {
  const list = closes.get(symbol);
  if (list === undefined || list.length <= n) return null;
  const now = list[list.length - 1];
  const then = list[list.length - 1 - n];
  if (then <= 0) return null;
  return now / then - 1;
}

/** How many symbols are up over the trend lookback (breadth of the move). */
function breadth(): number {
  let n = 0;
  for (const symbol of closes.keys()) {
    const r = ret(symbol, TREND_LOOKBACK);
    if (r !== null && r > 0) n++;
  }
  return n;
}

await runBars({
  onBatch(state: BarsState, batch) {
    pushCloses(batch, state.hello.symbols);
    if (state.warmingUp) return [];

    // Reconcile held records with the positions the harness reports: a buy
    // the market refused leaves no position, so it leaves no record either.
    for (const symbol of [...held.keys()]) {
      if (!state.positions.has(symbol)) {
        held.delete(symbol);
        lastExit.set(symbol, state.seq);
      }
    }

    const orders: OrderInput[] = [];
    const wide = breadth() >= TREND_BREADTH;
    let cash = state.cash; // buys in this reply spend only cash held now
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    for (const { symbol } of state.hello.symbols) {
      const close = state.close(symbol);
      const pos = state.positions.get(symbol);
      if (close === null) continue;
      const closeUsd = Number(close) / 10 ** (state.symbols.get(symbol)?.price_scale ?? 7);
      const h = held.get(symbol);

      // --- exits: a held position leaves on its sleeve's rule -------------
      if (pos !== undefined && h !== undefined) {
        if (closeUsd > h.peak) h.peak = closeUsd;
        let out = false;
        if (h.kind === 'snap') {
          if (
            closeUsd >= h.entry * (1 + SNAP_TARGET) ||
            closeUsd <= h.entry * (1 + SNAP_STOP) ||
            state.seq - h.entrySeq > SNAP_MAX_HOLD
          ) {
            out = true;
          }
        } else if (
          closeUsd < h.peak * (1 - TREND_TRAIL) ||
          state.seq - h.entrySeq > TREND_MAX_HOLD ||
          (ret(symbol, TREND_LOOKBACK) ?? 0) < TREND_DEAD
        ) {
          out = true;
        }
        if (out) {
          orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        continue;
      }

      // A position with no record (should not happen) is left alone.
      if (pos !== undefined) continue;

      // --- entries: rested, then the sleeve whose signal fires ------------
      const rested = state.seq - (lastExit.get(symbol) ?? -1e9) > COOLDOWN;
      if (!rested || cash <= minNotional) continue;

      // Snap sleeve first: TSLA only, on a sharp short drop.
      if (symbol === SNAP_SYMBOL) {
        const r1 = ret(symbol, 1);
        const r5 = ret(symbol, 5);
        if ((r1 !== null && r1 < SNAP_DROP_1M) || (r5 !== null && r5 < SNAP_DROP_5M)) {
          const notional = (state.equity * BigInt(Math.round(SNAP_SIZE * 100))) / 100n;
          const slice = notional < cash ? notional : cash;
          const room = state.weightRoom(symbol);
          const spend = slice < room ? slice : room;
          if (spend >= minNotional) {
            orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
            held.set(symbol, { kind: 'snap', entry: closeUsd, entrySeq: state.seq, peak: closeUsd });
            cash -= spend;
          }
          continue;
        }
      }

      // Trend sleeve: strong 60-bar return, broad tape, still rising.
      const r60 = ret(symbol, TREND_LOOKBACK);
      const r15 = ret(symbol, TREND_FRESH);
      if (wide && r60 !== null && r60 > TREND_ENTRY && r15 !== null && r15 > 0) {
        const notional = (state.equity * BigInt(Math.round(TREND_SIZE * 100))) / 100n;
        const slice = notional < cash ? notional : cash;
        const room = state.weightRoom(symbol);
        const spend = slice < room ? slice : room;
        if (spend >= minNotional) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
          held.set(symbol, { kind: 'trend', entry: closeUsd, entrySeq: state.seq, peak: closeUsd });
          cash -= spend;
        }
      }
    }

    return orders;
  },
});
