// Set COSPONSOR_LONG=1 for the full audit run. The default is a short sample.
import { expect, it } from 'vitest';
import { CAP, type Credit, readDatum, total } from '../campaign.js';
import { event, freeze } from '../chain.js';
import {
  type Action,
  addr,
  asData,
  type Body,
  build,
  bytes,
  type C,
  type Campaign,
  CBOR,
  type Context,
  c,
  change,
  constr,
  ctx,
  cutoffSlot,
  encode,
  evaluate,
  hex,
  initial,
  keyOf,
  locked,
  outs,
  p,
  pledge,
  preprodMs,
  readySlot,
  type State,
  s,
  set,
  setData,
  slot,
  stateOutput,
  target,
  transition,
  utxos,
  verdict,
  wallet,
} from './helpers.js';

const long = process.env.COSPONSOR_LONG === '1';
// small deterministic generator, so any failure can be replayed
let seedN = Number(process.env.COSPONSOR_SEED ?? 20261220);
const rnd = () => {
  seedN = (seedN * 1664525 + 1013904223) >>> 0;
  return seedN / 2 ** 32;
};
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(xs: readonly T[]) => xs[int(0, xs.length - 1)];
const hx = (n: number) =>
  Array.from({ length: n }, () => int(0, 255).toString(16).padStart(2, '0')).join('');
const edge = [0, 1, 22, 23, 24, 25, 254, 255, 256, 257, 65534, 65535];
const report: Record<string, unknown> = {};
const anyAddr = () => (rnd() < 0.4 ? `60${hx(28)}` : `00${hx(56)}`);

it('D: the builder and body.ak agree', () => {
  const seen = {
    urlLengths: new Set<number>(),
    datumLengths: new Set<number>(),
    credits: new Set<number>(),
    refIndexes: new Set<number>(),
    order: new Set<string>(),
  };
  const amounts = [23n, 24n, 255n, 256n, 65535n, 65536n, 4294967295n, 4294967296n];
  for (let i = 0; i < (long ? 220 : 24); i++) {
    const url = `ipfs://${'a'.repeat(long && i < 105 ? 17 + i : i < 3 ? [17, 120, 121][i] : int(17, 121))}`;
    // Every small count, and the sizes around the cap of 100.
    const n = i % 12 < 8 ? 1 + (i % 8) : [25, 50, 99, 100][(i % 12) - 8];
    const tgt = pick([
      1000000000n,
      4294967295n,
      4294967296n,
      100000000000n,
      200000000n + amounts[i % 8] * 1000n,
    ]);
    const params = { ...p, gov_action_deposit: String(tgt) };
    const seed = `${hx(32)}#${pick(edge)}`;
    const camp = freeze(params, seed, 'audit', url, `m${i}`, cutoffSlot);
    const credits: Credit[] = [];
    let left = tgt;
    const least = tgt / 100n;
    for (let k = 0; k < n; k++) {
      const a =
        k === n - 1
          ? left
          : least + BigInt(int(0, Number((left - least * BigInt(n - k)) / BigInt(n))));
      credits.push({ address: anyAddr(), amount: a });
      left -= a;
    }
    const st: State = { ...initial(), credits };
    const w = {
      funds: {
        ref: `${hx(32)}#${pick(edge)}`,
        address: anyAddr(),
        amount: pick([3000000n, 4294967295n, 4294967296n + 900000n, 10000000000n, 45000000000000n]),
      },
      collateral: {
        ref: `${hx(32)}#${pick(edge)}`,
        address: anyAddr(),
        amount: pick([5000000n, 4294967296n + 1000000n, 10000000n]),
      },
      change: anyAddr(),
    };
    const cur = `${hx(32)}#${pick(edge)}`;
    const context: Context = {
      params,
      registered: true,
      slot: int(slot, cutoffSlot - 1),
      rewards: 0n,
      current: { ref: cur, state: st },
    };
    const tx = build(camp, context, w, { kind: 'submit' });
    expect(
      evaluate(tx.unsigned, utxos(context, camp, w)),
      `case ${i} ${url.length} ${n}`,
    ).toHaveLength(1);
    expect(event(camp, tx.txId, tx.unsigned).state).toEqual(tx.next);
    seen.urlLengths.add(url.length);
    seen.credits.add(n);
    seen.refIndexes.add(Number(cur.slice(65)));
    const d = ((outs(tx.body)[0] as Body).get(2n) as C[])[1] as { value: Uint8Array };
    seen.datumLengths.add(d.value.length);
    seen.order.add(w.funds.ref < cur ? 'funds first' : 'state first');
  }
  report.encoder = {
    cases: 220,
    urlLengths: `${Math.min(...seen.urlLengths)}-${Math.max(...seen.urlLengths)} (${seen.urlLengths.size})`,
    datumLengths: `${Math.min(...seen.datumLengths)}-${Math.max(...seen.datumLengths)} (${seen.datumLengths.size})`,
    credits: [...seen.credits].sort(),
    order: [...seen.order],
    refIndexes: [...seen.refIndexes].sort((a, b) => a - b),
  };
}, 900_000);

it('D: every changed byte of the submission body is refused', () => {
  const full: State = {
    ...initial(),
    credits: [
      { address: addr(1), amount: 400000000n },
      { address: addr(2), amount: 600000000n },
    ],
  };
  const tx = build(c, ctx(full), wallet, { kind: 'submit' });
  const raw = bytes(tx.unsigned);
  const len = encode(tx.body).length;
  const count = { SCRIPT: 0, OTHER: 0, ACCEPTED: 0 } as Record<string, number>;
  const bad: string[] = [];
  const other: Record<string, number> = {};
  for (let i = 1; i < 1 + len; i++)
    for (const mask of long ? [1, 0x80] : [1]) {
      const m = raw.slice();
      m[i] ^= mask;
      const v = verdict(hex(m), utxos(ctx(full)));
      const k = v.split(' ')[0];
      count[k]++;
      if (k === 'ACCEPTED') bad.push(`${i}^${mask} ${v}`);
      if (k === 'OTHER') {
        const t = v.slice(6, 60);
        other[t] = (other[t] ?? 0) + 1;
      }
    }
  report.byteFlips = { bytes: len, ...count, bad, other };
  // Only the change amount and the fee are read from the transaction. The ledger's balance rule fixes both.
  const free = new Set<number>();
  const ch = (outs(tx.body)[1] as [Uint8Array, bigint])[1];
  for (const [needle, skip] of [
    [hex(encode(ch)), 1],
    [`02${hex(encode(tx.fee))}`, 2],
  ] as const) {
    const i = tx.unsigned.indexOf(needle) / 2;
    for (let k = i + skip; k < i + needle.length / 2; k++) free.add(k);
  }
  expect(new Set(bad.map(x => Number(x.split('^')[0])))).toEqual(free);
  expect(bad).toHaveLength(free.size * (long ? 2 : 1));
}, 300_000);

const LOCK = (st: State) => locked(s, st);
// Independent oracle: written from README.md, not from the validator or transition().
function unsafe(old: State, body: Body, campaign: Campaign): string | null {
  const o = outs(body);
  const mine = o.filter(
    x =>
      x instanceof Map &&
      x.get(0n) instanceof Uint8Array &&
      hex(x.get(0n) as Uint8Array).slice(2, 58) === campaign.id,
  ) as Body[];
  if (mine.length !== 1) return 'state count';
  const [coin, assets] = mine[0].get(1n) as [bigint, Map<Uint8Array, Map<Uint8Array, bigint>>];
  if (hex(mine[0].get(0n) as Uint8Array) !== `70${campaign.id}` || assets.size !== 1)
    return 'state address or assets';
  let st: State;
  try {
    st = readDatum(((mine[0].get(2n) as C[])[1] as { value: Uint8Array }).value, s);
  } catch (e) {
    return `unreadable state: ${(e as Error).message}`;
  }
  if (coin !== LOCK(st)) return 'state value';
  const oldSum = total(old),
    newSum = total(st);
  const lower = body.get(8n) as bigint | undefined,
    upper = body.get(3n) as bigint | undefined;
  if (st.excess < old.excess) return 'excess lowered';
  const gone = old.credits.filter(x => !st.credits.some(y => y.address === x.address));
  const kept = old.credits.filter(x => st.credits.some(y => y.address === x.address));
  if (newSum > oldSum) {
    if (gone.length || old.stage !== 'Funding' || st.stage !== 'Funding')
      return 'pledge in wrong stage or credit lost';
    const up = st.credits.filter(
      x => x.amount !== (old.credits.find(y => y.address === x.address)?.amount ?? 0n),
    );
    if (up.length !== 1) return 'several credits changed';
    const signers = ((body.get(14n) as { value: Uint8Array[] } | undefined)?.value ?? []).map(hex);
    if (!signers.includes(keyOf(up[0].address))) return 'unsigned credit';
    if (upper === undefined || upper > BigInt(cutoffSlot)) return 'late pledge';
    if (newSum - oldSum < 10000000n) return 'pledge below one hundredth of the deposit';
    if (st.credits.length > 100) return 'more than 100 contributors';
    return null;
  }
  if (kept.some(x => st.credits.find(y => y.address === x.address)!.amount !== x.amount))
    return 'kept credit changed';
  if (gone.length) {
    const pool = o
      .filter(x => x !== mine[0])
      .slice(0, -1)
      .map(x => (Array.isArray(x) ? x : [(x as Body).get(0n), (x as Body).get(1n)])) as [
      Uint8Array,
      bigint,
    ][];
    for (const g of gone) {
      const i = pool.findIndex(x => hex(x[0]) === g.address && x[1] >= g.amount);
      if (i < 0) return 'missing payout';
      pool.splice(i, 1);
    }
    if (old.stage === 'Submitted') return 'paid while locked';
    if (old.stage !== 'Returned' && (lower === undefined || lower < BigInt(cutoffSlot)))
      return 'early refund';
    return null;
  }
  const w = body.get(5n) as Map<Uint8Array, bigint> | undefined;
  if (old.stage === 'Submitted' && st.stage === 'Returned') {
    if (w?.size !== 1 || hex([...w.keys()][0]) !== `f0${campaign.id}`) return 'collect account';
    const bal = [...w.values()][0];
    if (bal < target || st.excess < bal - target) return 'collect amount';
    if (lower === undefined || lower < BigInt(readySlot)) return 'early collect';
    return null;
  }
  if (old.stage === 'Funding' && st.stage === 'Submitted')
    return body.has(20n) && oldSum === target ? null : 'bad submit';
  return old.stage === st.stage &&
    hex(CBOR.toCBORBytes(CBOR.fromCBORBytes((mine[0].get(2n) as any)[1].value))) &&
    st.excess > old.excess
    ? null
    : 'state spent without progress';
}

it('B: random campaigns follow the model and cheats never pass', () => {
  const count: Record<string, number> = {};
  const cheats = { tried: 0, unchanged: 0, script: 0, other: 0, accepted: 0, acceptedSafe: 0 };
  const harmless: Record<string, number> = {};
  const problems: string[] = [];
  const bump = (k: string) => {
    count[k] = (count[k] ?? 0) + 1;
  };
  const tweakState = (st: State): State => {
    const x: State = { ...st, credits: st.credits.map(y => ({ ...y })) };
    const cr = x.credits;
    switch (int(0, 8)) {
      case 0:
        if (cr.length) pick(cr).amount += pick([-1n, 1n, -2000000n, 2000000n]);
        break;
      case 1:
        if (cr.length > 1) cr.reverse();
        break;
      case 2:
        cr.splice(int(0, Math.max(0, cr.length - 1)), 1);
        break;
      case 3:
        cr.push({ address: addr(int(1, 12)), amount: 2000000n });
        break;
      case 4:
        x.excess += pick([-1n, 1n, 5000000n]);
        break;
      case 5:
        x.stage = pick(['Funding', 'Submitted', 'Returned', 'Refunding', 'Closed'] as const);
        break;
      case 6:
        x.integrity = pick(['', hx(32)]);
        break;
      case 7:
        if (cr.length) pick(cr).address = addr(int(1, 12));
        break;
      case 8:
        if (cr.length > 1) {
          cr[0].amount += 1000000n;
          cr[1].amount -= 1000000n;
        }
        break;
    }
    return x;
  };
  const cheat = (raw: string, old: State, next: State) => {
    const todo = int(1, 3);
    return change(raw, x => {
      for (let i = 0; i < todo; i++) {
        const o = outs(x.body);
        switch (int(0, 10)) {
          case 0:
            o[0] = stateOutput(c, tweakState(next));
            break;
          case 1:
            o[0] = stateOutput(c, old);
            break;
          case 2: {
            const j = int(1, o.length - 1);
            if (Array.isArray(o[j]))
              o[j] = [(o[j] as C[])[0], (o[j] as bigint[])[1] + pick([-1n, 1n, -1000000n])];
            break;
          }
          case 3: {
            const j = int(1, o.length - 1);
            if (Array.isArray(o[j])) o[j] = [bytes(addr(int(1, 12))), (o[j] as C[])[1]];
            break;
          }
          case 4: {
            const a = int(0, o.length - 1),
              b = int(0, o.length - 1);
            [o[a], o[b]] = [o[b], o[a]];
            break;
          }
          case 5:
            o.splice(int(1, o.length), 0, [bytes(addr(int(1, 12))), 3000000n]);
            break;
          case 6:
            if (o.length > 2) o.splice(int(1, o.length - 1), 1);
            break;
          case 7:
            x.body.set(
              8n,
              BigInt(pick([slot, cutoffSlot - 1, cutoffSlot, readySlot - 1, readySlot])),
            );
            x.body.set(3n, (x.body.get(8n) as bigint) + 200n);
            break;
          case 8:
            x.body.set(3n, BigInt(pick([cutoffSlot, cutoffSlot + 1, cutoffSlot + 500])));
            x.body.delete(8n);
            break;
          case 9:
            setData(
              x.redeemers,
              0n,
              asData(
                constr(
                  3,
                  Array.from({ length: int(0, 3) }, () => bytes(keyOf(addr(int(1, 8))))),
                ),
              ),
            );
            break;
          case 10:
            x.body.set(14n, set([bytes(keyOf(addr(int(1, 12))))]));
            break;
        }
      }
    });
  };
  for (let run = 0; run < (long ? 15 : 3); run++) {
    // Every third campaign starts three places below the cap.
    const crowd = run % 3 === 1;
    let st: State = crowd
      ? {
          ...initial(),
          credits: Array.from({ length: CAP - 3 }, (_, k) => ({
            address: addr(k + 1),
            amount: BigInt(s.minimum),
          })),
        }
      : initial();
    let paidIn = total(st),
      paidOut = 0n,
      now = slot,
      guard = 0;
    const submitIt = rnd() < 0.6;
    while (st.stage !== 'Closed' && guard++ < 30) {
      const need = target - total(st);
      let action: Action;
      let rewards = 0n;
      if (st.stage === 'Funding' && now < cutoffSlot && need > 0n && rnd() < 0.93) {
        const i =
          st.credits.length === CAP
            ? 1
            : (!crowd && st.credits.length >= 6) || rnd() < 0.3
              ? int(1, Math.max(1, st.credits.length))
              : st.credits.length + 1;
        const last = (!crowd && rnd() < 0.25) || i === CAP;
        const free = BigInt(CAP - st.credits.length);
        const share = i > st.credits.length ? (need + free - 1n) / free : 0n;
        const least = BigInt(s.minimum);
        const low = share > least ? share : least;
        const max = need - least;
        const n = last || max < low ? need : low + BigInt(Math.floor(rnd() * Number(max - low)));
        action = pledge(i, n);
      } else if (st.stage === 'Funding' && now < cutoffSlot && need === 0n && submitIt)
        action = { kind: 'submit' };
      else if (st.stage === 'Funding' && now < cutoffSlot) {
        now = cutoffSlot;
        if (!st.credits.length) break;
        continue;
      } else if (st.stage === 'Submitted') {
        now = readySlot;
        rewards = target + BigInt(pick([0, 1, 5000000]));
        action = { kind: 'collect-return' };
      } else
        action = {
          kind: st.stage === 'Returned' ? 'claim' : 'refund',
          // At most 40 repayments fit into one transaction next to 100 contributors.
          keys: st.credits
            .filter((_, k) => k === 0 || rnd() < 0.4)
            .slice(0, 40)
            .map(x => keyOf(x.address)),
        };
      const context = ctx(st, { slot: now, rewards });
      const w =
        action.kind === 'pledge'
          ? { ...wallet, funds: { ...wallet.funds, address: action.credit.address } }
          : wallet;
      const tx = build(c, context, w, action);
      const u = utxos(context, c, w);
      expect(evaluate(tx.unsigned, u)).toHaveLength(tx.budget.length);
      bump(action.kind);
      const model = transition(s, st, action, preprodMs(now), rewards);
      expect(tx.next.credits).toEqual(model.credits);
      expect(tx.next.stage).toBe(model.stage);
      const why = unsafe(st, tx.body as Body, c);
      if (why) problems.push(`VALID step flagged: ${action.kind} ${why}`);
      for (let k = 0; k < 14; k++) {
        const bad = cheat(tx.unsigned, st, tx.next);
        cheats.tried++;
        if (bad === tx.unsigned) {
          cheats.unchanged++;
          continue;
        }
        const v = verdict(bad, u);
        if (v.startsWith('SCRIPT')) {
          cheats.script++;
          continue;
        }
        if (v.startsWith('OTHER')) {
          cheats.other++;
          continue;
        }
        cheats.accepted++;
        const body = (CBOR.fromCBORHex(bad) as C[])[0] as Body;
        const r = unsafe(st, body, c);
        if (r) problems.push(`${action.kind}: ${r} :: ${bad.slice(0, 200)}`);
        else {
          cheats.acceptedSafe++;
          harmless[action.kind] = (harmless[action.kind] ?? 0) + 1;
        }
      }
      paidIn += tx.contribution;
      paidOut += tx.payouts.reduce((a, x) => a + x.amount, 0n);
      st = tx.next;
      expect(paidIn).toBe(paidOut + total(st));
    }
    if (st.stage === 'Closed') {
      bump('closed');
      expect(paidIn).toBe(paidOut);
    }
  }
  report.random = {
    steps: count,
    cheats,
    harmless,
    problems: problems.slice(0, 20),
    problemCount: problems.length,
  };
  expect(problems).toEqual([]);
}, 900_000);
