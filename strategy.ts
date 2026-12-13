// Proven-runner pullback strategy for the pump.fun 6h paper replay.
//
// Idea in one line: do not chase launches and do not catch falling knives;
// only buy a young coin that has already proven real demand -- at least 40
// distinct buyers pushing 8-48 SOL of real reserve into the curve within
// its first ~700 slots -- after it has pulled back at least 15% from its
// peak price while heavy net buying (at least 2.5 SOL in the last ~120
// slots, sells at most 70% of buys) is still coming in. Stake is the
// harness cap (1% of real reserve) clipped to 0.5 SOL, at most 5 open
// positions, no add-ons. Exits are mechanical: +80% take-profit, a trailing
// stop once the mark has reached +25% (exit at 75% of the peak mark), a
// -18% hard stop, creator-sell, flow fade, staleness, and a max hold.
// If round-trip pace falls behind the 20-coin minimum bar, entry gates
// loosen in steps so the entry never forfeits the guardrail.
//
// Everything is deterministic: no clock, no randomness, no network. Amounts
// sent to the harness are integer lamports (bigint); ratios are plain IEEE
// numbers derived only from event data, and candidate ties break by mint.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- tunables -------------------------------------------------------------
const STAKE_CEILING = 500_000_000n; // 0.5 SOL stake ceiling
const ADD_CEILING = 350_000_000n; // 0.35 SOL per add-on clip
const POSITION_COST_CEILING = 950_000_000; // lamports, all clips combined
const MIN_STAKE = 15_000_000n; // 0.015 SOL; also keeps round trips >= 0.01
const MIN_RESERVE_SOL = 8;
const MAX_RESERVE_SOL = 48;
const MIN_BUYERS = 40;
const MIN_BUYS = 40;
const MAX_SELL_SHARE = 9; // lifetime churn is not gated: proven runners churn
const MAX_BIGGEST_BUY_SHARE = 9; // whale prints are part of the proven-demand signal
const RECENT_SLOTS = 120; // ~48 seconds of flow
const MIN_RECENT_BUY_SOL = 2.5;
const MAX_RECENT_SELL_SHARE = 0.7;
const MIN_RECENT_RISE = -0.1;
const MAX_RECENT_RISE = 0.5; // already vertical: let someone else chase
const MAX_LAUNCH_MULTIPLE = 99; // reserve band already bounds the run-up
const MIN_AGE_SLOTS = 0;
const MAX_AGE_SLOTS = 700;
const BUY_SLIPPAGE_BPS = 1_500;
const SELL_SLIPPAGE_BPS = 4_000; // exits must land even into a dump
const TAKE_PROFIT_RATIO = 1.8;
const TRAIL_ARM_RATIO = 1.25;
const TRAIL_KEEP = 0.75; // exit when mark falls to 75% of peak ratio
const STOP_RATIO = 0.82;
const MAX_HOLD_SLOTS = 3000;
const STALE_SLOTS = 600;
const ADD_MIN_RATIO = 1.28;
const ADD_COOLDOWN_SLOTS = 250;
const MAX_ADDS = 0; // no add-ons: one clip per coin
const RETRY_COOLDOWN_SLOTS = 300;
const CREATOR_SOLD_BLOCKS = 0; // creator profit-taking does not block a proven runner
const MIN_FROM_PEAK = 0; // entry price / highest price seen so far
const MAX_FROM_PEAK = 0.85;
// The guardrail wants >= 20 round trips of >= 0.01 SOL. If the pace of
// completed-plus-open round trips falls behind a 6h window (~54k slots),
// gates loosen in steps so the entry never forfeits the minimum bar.
const WINDOW_SLOTS = 54_000;
const ROUND_TRIP_TARGET = 20;

interface HistPoint {
  slot: number;
  price: number;
  cumBuy: number;
  cumSell: number;
}

interface MintStats {
  creator: string;
  createdSlot: number;
  launchPrice: number;
  buyers: Set<string>;
  buyCount: number;
  sellCount: number;
  buyVol: number; // lamports, as a number (well inside safe range)
  sellVol: number;
  biggestBuy: number;
  creatorSold: boolean;
  peakPrice: number;
  lastTradeSlot: number;
  hist: HistPoint[];
  flow: { slot: number; amount: number; isBuy: boolean }[];
  flowHead: number;
  flowBuy: number;
  flowSell: number;
}

interface PositionMeta {
  entrySlot: number;
  peakRatio: number;
  adds: number;
  lastBuySlot: number;
  creatorDumped: boolean;
}

function scaledPrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return (Number(virtualQuote) / Number(virtualToken)) * 1e12;
}

export function createBot() {
  const stats = new Map<string, MintStats>();
  const meta = new Map<string, PositionMeta>();
  const closed = new Set<string>(); // exited once: never re-enter the same coin
  const pendingSell = new Set<string>();
  const lastAttempt = new Map<string, number>();
  const roundTripped = new Set<string>();
  let firstSlot = -1;

  function statsFor(mint: string, slot: number): MintStats {
    let s = stats.get(mint);
    if (s === undefined) {
      s = {
        creator: '',
        createdSlot: slot,
        launchPrice: 0,
        buyers: new Set<string>(),
        buyCount: 0,
        sellCount: 0,
        buyVol: 0,
        sellVol: 0,
        biggestBuy: 0,
        creatorSold: false,
        peakPrice: 0,
        lastTradeSlot: slot,
        hist: [],
        flow: [],
        flowHead: 0,
        flowBuy: 0,
        flowSell: 0,
      };
      stats.set(mint, s);
    }
    return s;
  }

  // Flow and price change over the recent window ending now. Flow sums come
  // from an exact per-mint trade queue pruned to the window, so a coin that
  // trades rarely cannot pass off lifetime volume as fresh inflow.
  function recent(s: MintStats, slot: number, price: number) {
    while (s.flowHead < s.flow.length && s.flow[s.flowHead].slot < slot - RECENT_SLOTS) {
      const old = s.flow[s.flowHead];
      if (old.isBuy) s.flowBuy -= old.amount;
      else s.flowSell -= old.amount;
      s.flowHead += 1;
    }
    if (s.flowHead > 512) {
      s.flow.splice(0, s.flowHead);
      s.flowHead = 0;
    }
    let basePrice = 0;
    for (let i = s.hist.length - 1; i >= 0; i--) {
      if (s.hist[i].slot <= slot - RECENT_SLOTS) {
        if (s.hist[i].slot >= slot - RECENT_SLOTS * 5) basePrice = s.hist[i].price;
        break;
      }
    }
    if (basePrice === 0 && s.hist.length > 0) basePrice = s.hist[0].price;
    return {
      buySol: s.flowBuy / 1e9,
      sellSol: s.flowSell / 1e9,
      rise: basePrice > 0 ? price / basePrice - 1 : 0,
    };
  }

  // Estimated net SOL from selling the whole holding into the curve now:
  // constant-product proceeds, less the ~1.25% protocol+creator fee stack.
  function markRatio(state: BotState, mint: string): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined || pos.cost_lamports === 0n) return 1;
    const tokens = Number(pos.token_amount);
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves);
    if (tokens <= 0 || vt <= 0) return 1;
    const gross = (vq * tokens) / (vt + tokens);
    return (gross * 0.9875) / Number(pos.cost_lamports);
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];
      const tradedNow = new Set<string>();

      // --- ingest events into per-mint statistics ---
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const s = statsFor(e.mint, e.slot);
          s.creator = e.creator;
          s.createdSlot = e.slot;
          s.launchPrice = scaledPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          s.peakPrice = s.launchPrice;
          s.hist.push({ slot: e.slot, price: s.launchPrice, cumBuy: 0, cumSell: 0 });
        } else if (e.event === 'TradeEvent') {
          const s = statsFor(e.mint, e.slot);
          if (s.creator === '') s.creator = e.creator;
          const amount = Number(BigInt(e.quote_amount));
          if (e.is_buy) {
            s.buyCount += 1;
            s.buyVol += amount;
            if (amount > s.biggestBuy) s.biggestBuy = amount;
            if (s.buyers.size < 400) s.buyers.add(e.user);
          } else {
            s.sellCount += 1;
            s.sellVol += amount;
            if (e.user === s.creator || e.user === e.creator) {
              s.creatorSold = true;
              const m = meta.get(e.mint);
              if (m !== undefined) m.creatorDumped = true;
            }
          }
          s.lastTradeSlot = e.slot;
          s.flow.push({ slot: e.slot, amount, isBuy: e.is_buy });
          if (e.is_buy) s.flowBuy += amount;
          else s.flowSell += amount;
          tradedNow.add(e.mint);
          const price = scaledPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (s.launchPrice === 0) s.launchPrice = price;
          if (price > s.peakPrice) s.peakPrice = price;
          s.hist.push({ slot: e.slot, price, cumBuy: s.buyVol, cumSell: s.sellVol });
          // Keep history bounded: drop points far behind the recent window,
          // but always keep one anchor at or before the window edge.
          while (s.hist.length > 2 && s.hist[1].slot < slot - RECENT_SLOTS * 4) s.hist.shift();
        }
      }

      // --- fold fills into bookkeeping ---
      for (const f of batch.fills) {
        if (f.side === 'sell') {
          pendingSell.delete(f.mint);
          if (f.status === 'filled') {
            roundTripped.add(f.mint);
            if (!state.positions.has(f.mint)) {
              meta.delete(f.mint);
              closed.add(f.mint);
            }
          }
        } else if (f.status === 'filled' && !meta.has(f.mint)) {
          meta.set(f.mint, {
            entrySlot: slot,
            peakRatio: 1,
            adds: 0,
            lastBuySlot: slot,
            creatorDumped: false,
          });
        }
      }
      // A position can also appear without us seeing its fill first in this
      // loop order; make sure every holding has metadata.
      for (const mint of state.positions.keys()) {
        if (!meta.has(mint)) {
          meta.set(mint, { entrySlot: slot, peakRatio: 1, adds: 0, lastBuySlot: slot, creatorDumped: false });
        }
      }

      // --- exits first: freeing a slot matters more than a new entry ---
      const heldSorted = [...state.positions.keys()].sort();
      for (const mint of heldSorted) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const m = meta.get(mint)!;
        const ratio = markRatio(state, mint);
        if (ratio > m.peakRatio) m.peakRatio = ratio;
        const s = stats.get(mint);
        const price = scaledPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const flow = s === undefined ? { buySol: 0, sellSol: 0, rise: 0 } : recent(s, slot, price);
        const fade = m.peakRatio >= 1.18 && ratio <= 1.02 && flow.sellSol > flow.buySol;
        const stale = s !== undefined && slot - s.lastTradeSlot >= STALE_SLOTS;
        const exit =
          m.creatorDumped ||
          ratio >= TAKE_PROFIT_RATIO ||
          (m.peakRatio >= TRAIL_ARM_RATIO && ratio <= m.peakRatio * TRAIL_KEEP) ||
          ratio <= STOP_RATIO ||
          slot - m.entrySlot >= MAX_HOLD_SLOTS ||
          stale ||
          fade;
        if (exit) {
          const pos = state.positions.get(mint)!;
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
          });
          pendingSell.add(mint);
        }
      }

      // --- entries and add-ons ---
      const elapsed = slot - firstSlot;
      const paceNeeded = Math.min(ROUND_TRIP_TARGET, Math.floor((ROUND_TRIP_TARGET * elapsed) / WINDOW_SLOTS));
      const behind = roundTripped.size + state.positions.size < paceNeeded;
      const desperate = elapsed > WINDOW_SLOTS * 0.8 && roundTripped.size + state.positions.size < ROUND_TRIP_TARGET;
      const minBuyers = desperate ? 5 : behind ? 8 : MIN_BUYERS;
      const minBuys = desperate ? 7 : behind ? 11 : MIN_BUYS;
      const minReserve = desperate ? 1.0 : behind ? 1.4 : MIN_RESERVE_SOL;
      const minRecentBuy = desperate ? 0.15 : behind ? 0.35 : MIN_RECENT_BUY_SOL;
      const minStake = desperate ? 10_000_000n : behind ? 14_000_000n : MIN_STAKE;

      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      let freeCash = state.freeCashLamports();
      const txFee = state.txFeeLamports();

      interface Candidate {
        mint: string;
        score: number;
        stake: bigint;
        isAdd: boolean;
      }
      const candidates: Candidate[] = [];

      for (const mint of [...tradedNow].sort()) {
        if (closed.has(mint) || pendingSell.has(mint)) continue;
        const s = stats.get(mint);
        const curve = state.curves.get(mint);
        if (s === undefined || curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / 1e9;
        const price = scaledPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const flow = recent(s, slot, price);
        const held = state.positions.get(mint);

        if (held !== undefined) {
          // Add-on: only into a proven winner with live net inflow.
          const m = meta.get(mint)!;
          const ratio = markRatio(state, mint);
          if (
            m.adds >= MAX_ADDS ||
            slot - m.lastBuySlot < ADD_COOLDOWN_SLOTS ||
            ratio < ADD_MIN_RATIO ||
            reserveSol > 55 ||
            flow.buySol < 0.5 ||
            flow.sellSol > 0.4 * flow.buySol ||
            s.creatorSold ||
            Number(held.cost_lamports) >= POSITION_COST_CEILING
          ) {
            continue;
          }
          const cap = state.maxBuyLamports(mint);
          let stake = cap < ADD_CEILING ? cap : ADD_CEILING;
          const room = BigInt(POSITION_COST_CEILING - Number(held.cost_lamports));
          if (stake > room) stake = room;
          if (stake < MIN_STAKE) continue;
          candidates.push({ mint, score: 100 + ratio * 10 + flow.buySol, stake, isAdd: true });
          continue;
        }

        // Fresh entry gates.
        const age = slot - s.createdSlot;
        if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
        if (reserveSol < minReserve || reserveSol > MAX_RESERVE_SOL) continue;
        if (s.buyers.size < minBuyers || s.buyCount < minBuys) continue;
        if (CREATOR_SOLD_BLOCKS === 1 && s.creatorSold) continue;
        if (s.buyVol <= 0 || s.sellVol > MAX_SELL_SHARE * s.buyVol) continue;
        if (s.biggestBuy > MAX_BIGGEST_BUY_SHARE * s.buyVol) continue;
        if (flow.buySol < minRecentBuy) continue;
        if (flow.sellSol > MAX_RECENT_SELL_SHARE * flow.buySol) continue;
        if (flow.rise < MIN_RECENT_RISE || flow.rise > MAX_RECENT_RISE) continue;
        if (s.launchPrice > 0 && price / s.launchPrice > MAX_LAUNCH_MULTIPLE) continue;
        const fromPeak = s.peakPrice > 0 ? price / s.peakPrice : 1;
        if (fromPeak < MIN_FROM_PEAK || fromPeak > MAX_FROM_PEAK) continue;
        const attempted = lastAttempt.get(mint);
        if (attempted !== undefined && slot - attempted < RETRY_COOLDOWN_SLOTS) continue;
        const cap = state.maxBuyLamports(mint);
        const stake = cap < STAKE_CEILING ? cap : STAKE_CEILING;
        if (stake < minStake) continue;
        const score =
          s.buyers.size +
          flow.buySol * 4 +
          flow.rise * 12 +
          reserveSol * 0.4 -
          (s.sellVol / s.buyVol) * 10;
        candidates.push({ mint, score, stake, isAdd: false });
      }

      candidates.sort((a, b) => (b.score - a.score) || (a.mint < b.mint ? -1 : 1));
      for (const c of candidates) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (!c.isAdd && slotsFree <= 0) continue;
        if (freeCash < c.stake + txFee) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: c.stake,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        freeCash -= c.stake + txFee;
        lastAttempt.set(c.mint, slot);
        if (c.isAdd) {
          const m = meta.get(c.mint)!;
          m.adds += 1;
          m.lastBuySlot = slot;
        } else {
          slotsFree -= 1;
        }
      }

      return orders;
    },
  };
}
