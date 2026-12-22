import { useEffect, useRef, useState } from 'react';
import { encodeBech32 } from '@/lib/crypto/bech32.js';
import { hexToBytes } from '@/lib/crypto/hex.js';
import {
  CAP,
  ada,
  preprodMs,
  returnMs,
  type Campaign,
  type PledgeRange,
} from '@/lib/cosponsor/campaign.js';
import { bundle, json, type Receipt } from '@/lib/cosponsor/chain.js';
import { metadataSchema, type Review } from '@/lib/cosponsor/client.js';
import { lockOnce, type WalletName } from '@/lib/cosponsor/wallet.js';
import './cosponsor.css';

export const tADA = (n: bigint | string) => `${ada(BigInt(n))} tADA`;
export const time = (ms: number) =>
  `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
export const address = (raw: string) => encodeBech32('addr_test', hexToBytes(raw));
export const range = (r: NonNullable<PledgeRange>) =>
  r.to === null
    ? `exactly ${tADA(r.exact)}`
    : `${tADA(r.from)} to ${tADA(r.to)}, or exactly ${tADA(r.exact)}`;
// Direction overrides, embeddings, isolates and invisible characters change
// how frozen text reads without changing its bytes. Show them as codes.
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
export const visible = (t: string) =>
  t.replace(new RegExp(HIDDEN, 'g'), ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
export function useAction() {
  const lock = useRef(lockOnce());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function run(action: () => Promise<void>) {
    void lock.current(async () => {
      setBusy(true);
      setError('');
      try {
        await action();
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : 'Wallet unavailable or cancelled. Nothing has been confirmed.',
        );
      } finally {
        setBusy(false);
      }
    });
  }
  return { run, busy, error, setError };
}
export function WalletSelect({
  name,
  choose,
  disabled,
}: {
  name: WalletName;
  choose: (name: WalletName) => void;
  disabled: boolean;
}) {
  return (
    <label>
      Preprod wallet
      <select value={name} onChange={e => choose(e.target.value as WalletName)} disabled={disabled}>
        <option value="eternl">Eternl</option>
        <option value="lace">Lace</option>
      </select>
    </label>
  );
}
export function Download({ c, receipt }: { c: Campaign; receipt?: Receipt }) {
  return (
    <a
      download={
        'cosponsor-' +
        c.id.slice(0, 12) +
        (receipt ? `-${receipt.txId.slice(0, 12)}` : '') +
        '.json'
      }
      href={`data:application/json;charset=utf-8,${encodeURIComponent(json(bundle(c, receipt)))}`}
    >
      {receipt ? 'Download receipt and recovery bundle' : 'Download campaign recovery bundle'}
    </a>
  );
}

// The last date belongs to a submission in the last slot before the cutoff.
function returnDates(c: Campaign) {
  const first = time(c.s.earliestReturnMs);
  const last = time(returnMs(c.s, c.s.cutoffSlot - 1));
  return first === last ? first : `${first} to ${last}, depending on the epoch of submission`;
}
export function Terms({ c }: { c: Campaign }) {
  return (
    <div className="cs-terms">
      <strong>How your principal returns</strong>
      <p>
        Funding and submission end at <b>{time(c.s.cutoffMs)}</b>. Pledges cannot be withdrawn
        early. If the action is still unsubmitted at cutoff, each address can be refunded, even at
        full funding.
      </p>
      <p>
        After submission, the ledger holds the deposit until the action has ended. The later the
        submission, the later the return. Expect collection from {returnDates(c)}, plus confirmation
        time. It requires a credited return. Delays and loss are possible.
      </p>
      <p>
        Anyone may pay network fees to submit, collect or release funds to the original payout
        addresses. Receipts are public records. Only the recorded key controls the payout. Losing a
        key may mean losing access.
      </p>
      <p>
        The pool pays only the governance deposit. No yield, votes or platform fees. Overfunding is
        rejected. Unsolicited transfers and excess rewards are permanently locked. Never send
        directly to the script.
      </p>
    </div>
  );
}
export function Proposal({ c, metadata }: { c: Campaign; metadata: string }) {
  const { body } = metadataSchema.parse(JSON.parse(metadata));
  return (
    <section className="cs-panel">
      <p className="cs-label">Frozen Info Action · v{c.s.version}</p>
      {HIDDEN.test(metadata) && (
        <p role="note" className="cs-warning">
          This proposal contains invisible or direction-changing characters. They are shown as \u
          codes.
        </p>
      )}
      <h2>{visible(body.title)}</h2>
      <p className="cs-pre">{visible(body.abstract)}</p>
      <details>
        <summary>Motivation, rationale and exact metadata</summary>
        <h3>Motivation</h3>
        <p className="cs-pre">{visible(body.motivation)}</p>
        <h3>Rationale</h3>
        <p className="cs-pre">{visible(body.rationale)}</p>
        <pre>{visible(metadata)}</pre>
      </details>
      <dl>
        <dt>Campaign script</dt>
        <dd>
          <code>{c.id}</code>
        </dd>
        <dt>Deposit return</dt>
        <dd>
          <code>{c.reward}</code>
        </dd>
        <dd>
          This account belongs to the campaign. Do not use it for other proposals or send ADA to it.
          Such ADA stays locked.
        </dd>
        <dt>Anchor</dt>
        <dd>
          <code>{c.s.anchorUrl}</code>
        </dd>
        <dt>Metadata hash</dt>
        <dd>
          <code>{c.s.anchorHash}</code>
        </dd>
      </dl>
      <details>
        <summary>Serialized proposal and frozen configuration</summary>
        <pre>{c.procedureHex}</pre>
        <pre>{JSON.stringify(c.s, null, 2)}</pre>
        <p>
          Script template <code>{c.templateHash}</code>
        </p>
      </details>
      <a href={`/t/${c.s.draft}/`}>Read the draft discussion</a>
    </section>
  );
}
const labels = {
  create: 'Open campaign',
  pledge: 'Pledge',
  submit: 'Submit Info Action',
  'collect-return': 'Collect ledger return',
  claim: 'Claim',
  refund: 'Refund',
};
export function TransactionReview({
  review,
  busy,
  approve,
  cancel,
}: {
  review: Review;
  busy: boolean;
  approve: () => void;
  cancel: () => void;
}) {
  const { c, action, tx, session } = review;
  // Read from the transaction itself, so the rows match what is signed.
  const credit =
    action.kind === 'pledge' && tx.next.credits.find(x => x.address === action.credit.address);
  const withdrawals = tx.body.get(5n) as Map<Uint8Array, bigint> | undefined;
  const collected = withdrawals && [...withdrawals.values()].reduce((sum, x) => sum + x, 0n);
  const [accepted, setAccepted] = useState(false);
  // The button that opened the preview is gone. Move keyboard and screen
  // reader focus to the preview itself.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="cs-panel cs-review" aria-label="Transaction preview">
      <p className="cs-label">Review before signing · Preprod only</p>
      <h2 ref={heading} tabIndex={-1}>
        {labels[action.kind]}
      </h2>
      <dl>
        <dt>Wallet</dt>
        <dd>{session.name}</dd>
        <dt>Campaign target</dt>
        <dd>{tADA(c.s.target)}</dd>
        {action.kind === 'create' && (
          <>
            <dt>Permanent reserve</dt>
            <dd>{tADA(c.s.reserve)} for the minimum script output</dd>
            <dt>Stake registration</dt>
            <dd>{tADA(tx.setup - BigInt(c.s.reserve))} locked permanently</dd>
          </>
        )}
        {action.kind === 'pledge' && (
          <>
            <dt>Principal locked</dt>
            <dd>{tADA(tx.contribution)}</dd>
            <dt>Fixed payout</dt>
            <dd>
              <code>{address(action.credit.address)}</code>
            </dd>
            {credit && (
              <>
                <dt>Payout key</dt>
                <dd>
                  {credit.amount > tx.contribution
                    ? `Top-up: new total ${tADA(credit.amount)}`
                    : `New payout key: slot ${tx.next.credits.length} of ${CAP}`}
                </dd>
              </>
            )}
            <dt>Earliest collection</dt>
            <dd>From {returnDates(c)}, if the action is submitted</dd>
          </>
        )}
        {collected !== undefined && (
          <>
            <dt>Collected</dt>
            <dd>
              {tADA(collected)}
              {collected > BigInt(c.s.target) &&
                `, of which ${tADA(collected - BigInt(c.s.target))} stays locked`}
            </dd>
          </>
        )}
        {tx.payouts.map(x => (
          <div className="cs-pair" key={x.address}>
            <dt>Payment from pool</dt>
            <dd>
              {tADA(x.amount)} to <code>{address(x.address)}</code>
            </dd>
          </div>
        ))}
        <dt>Network fee</dt>
        <dd>{tADA(tx.fee)}</dd>
        <dt>Minimum ADA top-up</dt>
        <dd>
          {tADA(tx.topUp)} extra, including {tADA(tx.stateTopUp)} permanently locked
        </dd>
        <dt>Wallet spend</dt>
        <dd>
          <strong>{tADA(tx.fee + tx.contribution + tx.setup + tx.topUp)}</strong> on success
        </dd>
        <dt>Collateral</dt>
        <dd>
          {tADA(tx.collateralInput)} reserved, {tADA(tx.collateral)} at risk if script validation
          fails
        </dd>
        <dt>Change on success</dt>
        <dd>
          {tADA(tx.changeAmount)} to <code>{address(session.wallet.change)}</code>
        </dd>
        <dt>Valid until</dt>
        <dd>{time(preprodMs(tx.ttl))}</dd>
        <dt>Sign within</dt>
        <dd>About a minute and a half, or review again</dd>
        <dt>Transaction ID</dt>
        <dd>
          <code>{tx.txId}</code>
        </dd>
      </dl>
      <details>
        <summary>Wallet inputs and unsigned CBOR</summary>
        <pre>{json(session.wallet)}</pre>
        <pre>{tx.unsigned}</pre>
      </details>
      <label className="cs-ack">
        <input
          type="checkbox"
          checked={accepted}
          disabled={busy}
          onChange={e => setAccepted(e.currentTarget.checked)}
        />
        I have reviewed the frozen action, the amounts and the payout rules. I am using test ADA.
      </label>
      <div className="cs-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={approve}
          disabled={busy || !accepted}
        >
          Sign with wallet
        </button>
        <button type="button" className="btn btn-secondary" onClick={cancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  );
}
