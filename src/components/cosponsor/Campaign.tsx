import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CAP,
  allows,
  amount,
  check,
  fundable,
  pledgeRange,
  returnMs,
  total,
  preprodMs,
  type Action,
} from '@/lib/cosponsor/campaign.js';
import { context, phase, submissionTtl } from '@/lib/cosponsor/chain.js';
import {
  getPending,
  reconcilePending,
  type Pending,
  type WalletName,
} from '@/lib/cosponsor/wallet.js';
import {
  prepare,
  readPublication,
  sign,
  type Publication,
  type Review,
} from '@/lib/cosponsor/client.js';
import {
  address,
  range,
  Download,
  Proposal,
  Terms,
  TransactionReview,
  WalletSelect,
  time,
  tADA,
  useAction,
} from './Shared.js';

export default function Campaign({ id, paused }: { id: string; paused: boolean }) {
  const [data, setData] = useState<Publication>();
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState('');
  const [offline, setOffline] = useState('');
  const [review, setReview] = useState<Review>();
  const [name, choose] = useState<WalletName>('eternl');
  const [input, setInput] = useState('');
  const { run, error, busy, setError } = useAction();
  const sequence = useRef(0);
  // After a cancelled preview, return focus to the actions it replaced.
  const actionsHeading = useRef<HTMLHeadingElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (refocus && !review) {
      actionsHeading.current?.focus();
      setRefocus(false);
    }
  }, [refocus, review]);

  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const p = getPending(window.localStorage, id);
      const result = await readPublication(id, p);
      if (sequence.current !== version) return;
      setData(result);
      setOffline('');
      const { view, stale, unopenedSlot } = result;
      const observed = reconcilePending(
        window.localStorage,
        id,
        view?.history ?? [],
        view?.slot ?? unopenedSlot ?? 0,
        stale && !unopenedSlot,
      );
      if (observed.notice) {
        setNotice(
          unopenedSlot && !observed.pending
            ? 'The opening expired. Its seed is still unspent on Preprod. Check your wallet before opening again.'
            : observed.notice,
        );
        setInput('');
      }
      setPending(observed.pending);
      setReview(old =>
        !result.stale &&
        old?.ref === view?.current.ref &&
        !(old?.action.kind === 'pledge' && result.fundingPaused)
          ? old
          : undefined,
      );
    } catch (e) {
      if (sequence.current !== version) return;
      setOffline(e instanceof Error ? e.message : 'Preprod unavailable.');
      setReview(undefined);
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      ++sequence.current;
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  // Changing the poll interval must not itself trigger another chain read.
  const pollInterval = pending ? 12000 : 45000;
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, pollInterval);
    return () => clearInterval(timer);
  }, [pollInterval, refresh]);
  if (!data)
    return (
      <section className="cs">
        {offline ? (
          <p role="alert">{offline}</p>
        ) : (
          <p role="status">Verifying the campaign on Preprod…</p>
        )}
        <button className="btn btn-secondary" type="button" onClick={() => void refresh()}>
          Refresh
        </button>
      </section>
    );

  const { c, metadata, view, state } = data;
  const fundingPaused = paused || data.fundingPaused;
  const { s } = c;
  const stale = !!offline || data.stale;
  const stage = view && state ? phase(s, state, view.slot) : 'Draft';
  const payable = stage === 'Claimable' || stage === 'Refundable';
  const history = view?.history ?? [];
  const submitted = history.find(x => x.stage === 'Submitted');
  const credited = history.flatMap(e => e.credited).reduce((n, x) => n + BigInt(x.amount), 0n);
  const funded = state ? total(state) : 0n;
  const current = !!view && !!state && !stale && !pending && !busy;
  const freshTerms = view && fundable(s, view.params);
  const waiting = stage === 'Awaiting ledger return';
  const collect =
    waiting &&
    view &&
    preprodMs(view.slot) >= s.earliestReturnMs &&
    BigInt(view.rewards) >= BigInt(s.target);
  const showActions = view && state && stage !== 'Closed' && !stale && !pending;
  const fresh = state ? pledgeRange(s, state, true) : null;
  const top = state ? pledgeRange(s, state, false) : null;
  const reviewOperation = (kind: Exclude<Action['kind'], 'create'>, destination?: string) =>
    run(async () => {
      check(current && view, 'Refresh Preprod state first.');
      const principal = kind === 'pledge' ? amount(input) : undefined;
      if (principal !== undefined)
        check(
          allows(fresh, principal) || allows(top, principal),
          'This amount is not accepted now. Use an amount shown above.',
        );
      setNotice('');
      setReview(await prepare(c, metadata, context(c, view), name, kind, principal, destination));
    });
  const approve = () =>
    run(async () => {
      check(
        current && review && review.ref === view?.current.ref,
        'The state changed. Review again.',
      );
      let relaying = false;
      try {
        await sign(review, p => {
          relaying = true;
          ++sequence.current;
          setPending(p);
          setReview(undefined);
          setNotice('');
        });
      } finally {
        setReview(undefined);
        // Wait for the next block when relay has started. The pending ID is
        // already durable, including if the wallet times out.
        if (!relaying) await refresh();
      }
    });
  return (
    <div className="cs cs-campaign">
      <section className="cs-panel cs-summary">
        <div className="cs-row cs-between">
          <p className="cs-label">Preprod · Test ADA only</p>
          <span className="cs-stage">{stage}</span>
        </div>
        <h1>CoSponsor deposit</h1>
        <p className="cs-value">
          <strong>{tADA(credited)}</strong> of {tADA(s.target)} credited
        </p>
        <progress
          aria-label="Credited toward the deposit"
          max={10000}
          value={Number((credited * 10000n) / BigInt(s.target))}
        />
        <div className="cs-row cs-between">
          <span>{tADA(funded)} outstanding</span>
          <span>{tADA(credited - funded)} repaid</span>
        </div>
        <p>
          Funding and submission close at <strong>{time(s.cutoffMs)}</strong> · slot {s.cutoffSlot}
        </p>
        {view && (
          <p>
            Last observed slot {view.slot} · epoch {view.params.epoch_no}
          </p>
        )}
        {submitted && (
          <>
            <p>
              Submitted · Action ID <code>{submitted.hash}#0</code>
            </p>
            <details>
              <summary>Submission reported by DRepTalk, matches the frozen Info Action</summary>
              <p>
                This page cannot prove that the transaction is on chain. For an independent check,
                run the recovery tool with your own chain sources.
              </p>
              <pre>{view?.submissionCbor}</pre>
            </details>
          </>
        )}
        {!submitted && (payable || stage === 'Closed') && <p>Not submitted by cutoff.</p>}
        {waiting && (
          <p>
            {collect
              ? 'Return credited. Anyone can pay the collection fee to release the principal for claims.'
              : `The ledger returns the deposit after the action has ended${
                  view?.submissionCbor
                    ? `, expected from ${time(returnMs(s, submissionTtl(view.submissionCbor)))}`
                    : ''
                }. Claims open after someone has collected it.`}
          </p>
        )}
        {state && state.excess > 0n && (
          <p>{tADA(state.excess)} in excess rewards or reserve top-ups remain locked separately.</p>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void refresh()}
        >
          Refresh from chain
        </button>
      </section>
      {pending && (
        <p role="status" className="cs-warning">
          Pending transaction <code>{pending.txId}</code>. Checking Preprod. Do not send a second
          payment.
        </p>
      )}
      {stale && (
        <p role="alert" className="cs-warning">
          {offline ||
            (!view
              ? 'No confirmed state available. The campaign may be pending or the indexer may be unavailable.'
              : 'Indexer stale or inconsistent. Showing the last known state.')}{' '}
          Signing is disabled until confirmation.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <Proposal c={c} metadata={metadata} />
      <Terms c={c} />
      {showActions && !review && (
        <section className="cs-panel">
          <h2 ref={actionsHeading} tabIndex={-1}>
            {stage === 'Funding'
              ? 'Make a pledge'
              : stage === 'Funded'
                ? 'Submit the funded action'
                : payable
                  ? 'Release principal'
                  : 'Ledger return'}
          </h2>
          <p>
            Use a Preprod wallet with two plain ADA outputs, including one of at least 5 tADA for
            collateral. You review the fee and collateral before signing.
          </p>
          <WalletSelect name={name} choose={choose} disabled={busy} />
          {!freshTerms && state.stage === 'Funding' && !payable && (
            <p className="cs-warning">
              Protocol parameters changed. Funding and submission are blocked until refunds open.
            </p>
          )}
          {stage === 'Funding' &&
            (fundingPaused ? (
              <p>New funding is paused. Existing entitlements are unchanged.</p>
            ) : (
              <>
                <p>
                  {state.credits.length} of {CAP} payout keys used.{' '}
                  {fresh && `A new address can pledge ${range(fresh)}. `}
                  {top && `A credited address can top up ${range(top)}. `}
                  Top-ups use the same full address.
                </p>
                <div className="cs-row">
                  <label>
                    Pledge in test ADA
                    <input
                      inputMode="decimal"
                      type="text"
                      value={input}
                      onChange={e => setInput(e.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !freshTerms || !input}
                    onClick={() => reviewOperation('pledge')}
                  >
                    Review pledge
                  </button>
                </div>
                <p>{tADA(BigInt(s.target) - funded)} remaining.</p>
              </>
            ))}
          {stage === 'Funded' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !freshTerms}
              onClick={() => reviewOperation('submit')}
            >
              Review submission
            </button>
          )}
          {collect && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => reviewOperation('collect-return')}
            >
              Review collection
            </button>
          )}
          {payable &&
            state.credits.map(x => (
              <div key={x.address} className="cs-item">
                <p>
                  <strong>{tADA(x.amount)}</strong> to <code>{address(x.address)}</code>
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() =>
                    reviewOperation(stage === 'Refundable' ? 'refund' : 'claim', x.address)
                  }
                >
                  {stage === 'Refundable' ? 'Review refund' : 'Review claim'}
                </button>
              </div>
            ))}
        </section>
      )}
      {review && showActions && (
        <TransactionReview
          key={review.tx.txId}
          review={review}
          busy={busy}
          approve={approve}
          cancel={() => {
            setReview(undefined);
            setError('');
            setRefocus(true);
          }}
        />
      )}
      {busy && <p role="status">Checking Preprod and waiting for your wallet…</p>}
      {error && (
        <p role="alert" className="cs-warning">
          {error}
        </p>
      )}
      <section className="cs-panel">
        <h2>Receipts and recovery</h2>
        <p>
          Keep a copy after each confirmed pledge. A claim releases the whole remaining balance for
          that payout key. The bundle contains public data and standalone recovery instructions.
        </p>
        <Download c={c} />
        {history.flatMap(e =>
          e.credited.map(x => (
            <div key={e.hash + x.address} className="cs-item">
              <p>
                <strong>{tADA(x.amount)}</strong> ·{' '}
                {state?.credits.some(y => y.address === x.address) ? 'Outstanding' : 'Paid'}
                <br />
                <code>{address(x.address)}</code>
              </p>
              <p>
                Confirmed pledge <code>{e.hash}</code>
              </p>
              <Download
                c={c}
                receipt={{ campaignId: c.id, address: x.address, amount: x.amount, txId: e.hash }}
              />
            </div>
          )),
        )}
      </section>
      {view && (
        <details className="cs-panel">
          <summary>Confirmed transactions ({history.length})</summary>
          {history.map((e, i) => (
            <div key={e.hash} className="cs-item">
              <strong>
                {!i
                  ? 'Opened'
                  : e.credited.length
                    ? 'Pledged'
                    : e.paid.length
                      ? submitted
                        ? 'Claimed'
                        : 'Refunded'
                      : e.stage === 'Returned'
                        ? 'Collected return'
                        : 'Submitted'}
              </strong>
              <p>
                <code>{e.hash}</code> · fee {tADA(e.fee)}
              </p>
              {e.withdrawn !== '0' && <p>Collected {tADA(e.withdrawn)} from the return account.</p>}
              {e.payoutTopUp !== '0' && (
                <p>Additional output ADA supplied by the fee payer · {tADA(e.payoutTopUp)}</p>
              )}
              {e.paid.map(x => (
                <p key={x.address}>
                  {tADA(x.amount)} to <code>{address(x.address)}</code>
                </p>
              ))}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
