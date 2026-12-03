// Pacer-only stocks bot: the hello names the universe, each batch carries
// one bar per symbol, and the reply carries orders. No signal is read at
// all: grid buys for every symbol are paced on a fixed bar clock inside a
// capped sleeve, and positions leave only on take-profit, stop-loss, or a
// peak flip.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const MIC = 1_000_000n;
const SLEEVE = 747n * MIC;
const GRID = 35n * MIC;
const RESERVE = 42n * MIC;
const EVERY = 69;
const TP_BPS = 111n;
const SL_BPS = 183n;
const FLIP_BPS = 45n;
const UNTIL_TRADES = 30;
const BUY_SLIP = 60;
const SELL_SLIP = 120;

let filledTrades = 0;
const peakValue = new Map<string, bigint>();

function gainBps(value: bigint, cost: bigint): bigint {
  if (cost <= 0n) return 0n;
  return ((value - cost) * 10_000n) / cost;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const fill of batch.fills) {
    if (fill.status === 'filled') filledTrades += 1;
  }
  if (state.warmingUp) return [];
  const orders: OrderInput[] = [];
  const selling = new Set<string>();
  let deployed = 0n;

  for (const [symbol, pos] of state.positions) {
    if (pos.qty <= 0n) continue;
    const value = state.value(symbol, pos.qty);
    deployed += value;
    const peak = peakValue.get(symbol) ?? 0n;
    if (value > peak) peakValue.set(symbol, value);
    const top = peakValue.get(symbol) ?? value;
    const gain = gainBps(value, pos.cost);
    const peakGain = gainBps(top, pos.cost);
    const retraced = top > 0n ? ((top - value) * 10_000n) / top : 0n;
    const flipOut = peakGain >= FLIP_BPS && retraced >= FLIP_BPS;
    if (gain >= TP_BPS || gain <= -SL_BPS || flipOut) {
      orders.push({
        side: 'sell',
        symbol,
        qty: pos.qty,
        max_slippage_bps: SELL_SLIP,
        client_id: `b299s-${batch.seq}-${symbol}`,
      });
      selling.add(symbol);
      peakValue.delete(symbol);
    }
  }

  const symbols = state.hello.symbols.map((s) => s.symbol);
  const paceBar = batch.seq % EVERY === 0;
  if (paceBar && filledTrades < UNTIL_TRADES) {
    let committed = 0n;
    for (const symbol of symbols) {
      const room = state.weightRoom(symbol);
      const cashRoom =
        state.cash > RESERVE + committed ? state.cash - RESERVE - committed : 0n;
      const sleeveRoom =
        SLEEVE > deployed + committed ? SLEEVE - deployed - committed : 0n;
      let amount = GRID;
      if (room < amount) amount = room;
      if (cashRoom < amount) amount = cashRoom;
      if (sleeveRoom < amount) amount = sleeveRoom;
      if (!selling.has(symbol) && state.latest.has(symbol) && amount >= GRID) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: amount,
          max_slippage_bps: BUY_SLIP,
          client_id: `b299b-${batch.seq}-${symbol}`,
        });
        committed += amount;
      }
    }
  }
  return orders;
}

await runBars({ onBatch });
