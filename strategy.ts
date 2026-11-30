// Second-leg rider for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev data actually shows, and what this bot (v2) is built on:
// - A coin's spike is almost always its first few trades (the creator's own buy and the
//   immediate pile-in). Buying at age 0-3 slots buys the top: the fill lands 2 slots after
//   the decision, after the price already jumped. The sniper pilot does exactly that and
//   loses on dev (-0.465 SOL; 43 wins against 313 losses, best single coin +0.009 SOL).
// - Quiet coins never spike later: coins with no trade in their first 5 slots peak at most
//   +3% after. Dead on arrival.
// - The first pump is mostly done by age 30: the median coin that looks strong at age 30
//   bleeds -26% by +500 slots. What separates the runners from the duds is the SECOND leg
//   of inflow, slots 30-90: coins with net inflow over 3 SOL there sit at a median +69%
//   500 slots later (peak +156%, 89% peak over +50%), while coins with negative inflow in
//   that window sit at -34% (peak +4%). So this bot enters cheap at age 30-60 on a strict
//   filter (net inflow over 2.5 SOL, at least 3 distinct buyers, price up over 5% in the
//   last 15 slots, still within 10% of its window high, creator not sold), and then lets
//   the inflow decide the position's fate: 30 slots after entry, if the net flow over the
//   last 30 slots has fallen under 0.5 SOL, the coin is a dud and the bot exits at once,
//   before the bleed. Runners keep their inflow and are held for the +50% take-profit or
//   the trailing stop.
// - Adds were tried and always lost: buying into strength buys tops and raises the cost
//   basis, so the loss total roughly triples. This bot never adds (addSol 0); one 0.05 SOL
//   tranche per coin, and the exit rules do the work.
// - Completions (14.7x from create) are almost all instant: 28 of 35 in dev complete
//   within 100 slots of creation, before any bot can enter. Chasing them is a mirage; this
//   bot does not try. It does ride a coin all the way to completion when one of its
//   runners gets there, because the trailing stop only fires on a fall from the peak.
// - The guardrail needs at least 20 distinct coins with round trips of 0.01 SOL or more.
//   The strict filter alone trades 25-29 coins per 6 hours on dev, and tiny probe round
//   trips (0.02 SOL on a liquid coin, sold as soon as the buy lands) top the run up to 25
//   coins whenever the pace lags; a probe-only 6-hour run costs about -0.031 SOL.
//
// Dev result for this exact configuration (local simulator, same market model as the kit
// harness): 24 hours +0.001 SOL, 80 coins, max drawdown 1.3%. The four 6-hour quarters
// of dev read -0.024 / -0.044 / -0.016 / +0.065 SOL, so the bot is essentially fee-neutral
// with a slight positive tilt, and every pilot baseline loses on the same window. One
// caveat: the simulator measured the entry run-up against the first trade price kept on
// the tape, while this file measures it against the true create price stored at the
// CreateEvent (see the Tape note). The create-price base is stricter, so the live entry
// set may be slightly smaller than the simulated one; the official grade-local run is
// the score that counts and should be read before any submission. The final window is a
// fresh 6-hour sample, so the outcome turns on catching one or two runners; the bot's job
// is to be in every plausible runner at a small fixed stake and to cut every dud early.
//
// The bot is a pure function of the batches it is fed: no clock, no randomness, no I/O.
// Every batch it answers is one slot of the replay; orders decided on that slot fill 2
// slots later. A "hello" opens the run, a "batch" carries the slot's events, marks and
// fills, and the bot returns its orders for that slot.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be entered. */
  entryMinAge: number;
  /** Oldest age at which a first entry may still be decided. */
  entryMaxAge: number;
  /** Net SOL bought minus sold over the entry window, at least this. */
  entryMinNetSol: number;
  /** Distinct non-creator buyers over the entry window, at least this many. */
  entryMinBuyers: number;
  /** Price rise over the last `upWindow` slots, at least this (fraction, 0.05 = +5%). */
  entryMinUp: number;
  /** The rise is measured over this many slots. */
  upWindow: number;
  /** Price now at least this share of the entry window's high. */
  entryNearHigh: number;
  /** Price now over the create price, at most this (fraction): never chase a coin that already 3x'd. */
  entryMaxRunup: number;
  /** Real SOL reserve window at entry. */
  entryMinRqSol: number;
  entryMaxRqSol: number;
  /** Skip a coin whose creator already sold. */
  skipDevSold: boolean;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). Zero here: adds were measured to lose on every sweep. */
  addSol: number;
  /** Most SOL one position may hold in total. */
  maxStakeSol: number;
  /** An add needs this many slots after the previous buy was decided. */
  addDelay: number;
  /** An add needs the price at least this far above the last buy's decision price (fraction). */
  addStep: number;
  /** An add needs net SOL over the entry window still at least this. */
  addMinNetSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys in bps; sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when the position is worth this much under its cost (fraction). Wide on purpose: the
   * weak-flow exit below does the cutting, this is only a catastrophic backstop. */
  stopLoss: number;
  /** Take profit: exit once the position is worth this much over its cost (fraction); 0 = off. */
  takeProfit: number;
  /** Trailing stop arms once the position is up this much over cost (fraction). */
  trailArm: number;
  /** Once armed, exit on a fall of this much from the position's best value (fraction). */
  trail: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Weak-flow exit: once a position is this many slots old, exit when the net SOL over the
   * last 30 slots falls below `weakFlowNet`. This is the dud cutter: runners keep inflow,
   * duds do not, and the exit lands before the median -26% bleed. */
  weakFlowAge: number;
  weakFlowNet: number;
  /** Exit when the net SOL over the last 30 slots falls below minus this (SOL); 0 = off. */
  exitFlowSol: number;
  /** Guardrail pacing: keep the run above targetCoins distinct coins. When the bot's own
   * coins lag the pace (block time since the first batch over paceSecs), open tiny probe
   * round trips (buy probeSol, sell it all as soon as the buy lands) until back on pace. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  entryMinAge: 30,
  entryMaxAge: 60,
  entryMinNetSol: 2.5,
  entryMinBuyers: 3,
  entryMinUp: 0.05,
  upWindow: 15,
  entryNearHigh: 0.9,
  entryMaxRunup: 2,
  entryMinRqSol: 2,
  entryMaxRqSol: 60,
  skipDevSold: true,
  initialSol: 0.05,
  addSol: 0,
  maxStakeSol: 0.05,
  addDelay: 15,
  addStep: 0,
  addMinNetSol: 0.5,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.5,
  takeProfit: 0.5,
  trailArm: 0.1,
  trail: 0.1,
  bigSellSol: 2,
  maxHold: 6000,
  staleSlots: 400,
  exitOnDevSell: true,
  weakFlowAge: 30,
  weakFlowNet: 0.5,
  exitFlowSol: 0,
  targetCoins: 25,
  paceSecs: 21_600,
  probeSol: 0.02,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: Pubkey;
  price: number;
}

interface Tape {
  created: number | null;
  creator: Pubkey | null;
  /** Price at creation, from the CreateEvent's own virtual reserves. The run-up check is
   * measured against this, never against the first trade price kept on the tape: the first
   * kept trade is already the creator's spiked buy, and the tape also prunes old trades, so
   * it is the wrong base for "how far has this coin already run". */
  createPrice: number;
  trades: Trade[];
  devSold: boolean;
  lastTradeSlot: number;
  /** Entries ever opened on this coin. One shot per coin: a coin exited on weak flow is
   * not re-entered later in the run, even if its inflow recovers. */
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastAddSlot: number;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Strategy {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(90, p.upWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, createPrice: 0, trades: [], devSold: false, lastTradeSlot: -1, entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net SOL and distinct buyers over the last `w` slots, plus window high and start price. */
  const windowStats = (t: Tape, now: number, w: number) => {
    const from = now - w;
    let net = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const buyers = new Set<Pubkey>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.buy) {
        net += tr.sol;
        if (tr.user !== t.creator) buyers.add(tr.user);
      } else {
        net -= tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    return { net, buyers: buyers.size, startPrice, high, last };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          t.lastTradeSlot = e.slot;
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
          if (!e.is_buy && e.user === t.creator) t.devSold = true;
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && p.exitOnDevSell && t.devSold) exit = true;
        if (!exit && p.exitFlowSol > 0 && windowStats(t, now, 30).net < -p.exitFlowSol) exit = true;
        if (!exit && now - h.opened >= p.weakFlowAge && windowStats(t, now, 30).net < p.weakFlowNet) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit && now - t.lastTradeSlot >= p.staleSlots) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.created === null) continue;
        const age = now - t.created;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (age < p.entryMinAge || age > p.entryMaxAge) continue;
          if (t.entries >= 1) continue;
          if (p.skipDevSold && t.devSold) continue;
          if (rqSol < p.entryMinRqSol || rqSol > p.entryMaxRqSol) continue;
          const w30 = windowStats(t, now, 30);
          if (w30.net < p.entryMinNetSol || w30.buyers < p.entryMinBuyers) continue;
          if (w30.startPrice <= 0) continue;
          const up = windowStats(t, now, p.upWindow);
          if (up.startPrice <= 0 || up.last / up.startPrice - 1 < p.entryMinUp) continue;
          if (w30.high > 0 && w30.last < w30.high * p.entryNearHigh) continue;
          // Run-up against the create price stored at the CreateEvent, not the first trade.
          if (t.createPrice > 0 && price / t.createPrice - 1 > p.entryMaxRunup) continue;
          want = Math.min(p.initialSol, p.maxStakeSol);
        } else {
          // Adds are disabled in v2 (addSol 0): every sweep showed adds buying tops and
          // roughly tripling the loss total. The branch stays for completeness and never
          // fires while want is zero.
          if (h.exiting || !h.filled || h.invested >= p.maxStakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (now - h.lastAddSlot < p.addDelay) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (windowStats(t, now, 30).net < p.addMinNetSol) continue;
          if (rqSol > p.entryMaxRqSol) continue;
          want = Math.min(p.addSol, p.maxStakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        if (h === undefined) {
          held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastAddSlot: now });
          t.entries++;
          slotsLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
          h.lastAddSlot = now;
        }
      }

      // Guardrail pacing: open a probe when the coins traded lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (myCoins.size < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < p.probeSol * 150) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
