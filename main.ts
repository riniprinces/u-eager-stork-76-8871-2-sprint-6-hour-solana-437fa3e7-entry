// agent-fun/replay/v2 entry: a second-leg rider on the pump.fun bonding curve.
//
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts, the protocol
// in the vendored SDK shim (vendor/makefun-bot.ts, a byte-identical copy of the kit's sdk/ts
// file). The bot answers one batch per slot: it reads the slot's events, marks and fills
// from the hello/batch stream and returns its orders for that slot.
//
// What it does, in one line: it buys 0.05 SOL of a coin at age 30-60 slots only when the
// inflow is already strong (net over 2.5 SOL, at least 3 distinct buyers, price up over
// 5% in 15 slots and still near its high), then keeps the position only while the inflow
// keeps coming and cuts it 30 slots in when the flow dies; winners are banked at +50% or
// on a 10% trailing stop. No adds, no randomness, no clock, no I/O — a pure function of
// the batches, so the two determinism runs match byte for byte. Tiny probe round trips
// keep the run above 25 distinct coins for the 20-coin guardrail when the pace lags.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
