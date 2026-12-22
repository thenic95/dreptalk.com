import { useEffect, useRef, useState } from 'react';
import { CAP, FUNDING_EPOCHS, epochStart, preprodMs } from '@/lib/cosponsor/campaign.js';
import { openReview, sign, type FormFields, type Review } from '@/lib/cosponsor/client.js';
import type { WalletName } from '@/lib/cosponsor/wallet.js';
import { Proposal, Terms, TransactionReview, WalletSelect, time, useAction } from './Shared.js';

export default function Open({
  draft,
  fields,
  epoch,
}: {
  draft: string;
  fields: FormFields;
  epoch: number | undefined;
}) {
  const [name, choose] = useState<WalletName>('eternl');
  const [cutoff, setCutoff] = useState('');
  const [proposal, setProposal] = useState<{ review: Review; form: string }>();
  const [sent, setSent] = useState('');
  const { run, busy, error } = useAction();
  const form = JSON.stringify({ draft, fields, name, cutoff });
  const review = proposal?.form === form ? proposal.review : undefined;
  // After a cancelled preview, return focus to the button it replaced.
  const publish = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (refocus && !review) {
      publish.current?.focus();
      setRefocus(false);
    }
  }, [refocus, review]);
  const end = epoch ? preprodMs(epochStart(epoch + FUNDING_EPOCHS)) : null;
  return (
    <div className="cs">
      <section className="cs-panel">
        <p className="cs-label">CoSponsor · Preprod rehearsal</p>
        <h2>Open deposit funding</h2>
        <p>
          Up to {CAP} distinct payment keys can fund this Info Action. Each pledges at least one
          hundredth of the deposit. Larger pledges leave room for fewer people. You pay for the
          permanent script reserve, stake registration and network fee. Any change to the proposal
          requires a new campaign.
        </p>
        {sent ? (
          <p role="status">
            Opening transaction pending. <a href={`/cosponsor/${sent}/`}>Track confirmation</a>
          </p>
        ) : (
          <>
            <div className="cs-row">
              <WalletSelect name={name} choose={choose} disabled={busy} />
              <label>
                Funding and submission cutoff (UTC)
                <input
                  type="datetime-local"
                  value={cutoff}
                  max={end ? new Date(end).toISOString().slice(0, 16) : undefined}
                  onChange={e => setCutoff(e.target.value)}
                  disabled={busy}
                />
              </label>
            </div>
            <p>
              Choose a time in the current epoch or the next two{end ? `, until ${time(end)}` : ''}.
              Contributors cannot withdraw before the cutoff. Leave time to submit after the final
              pledge.
            </p>
            <p>
              {fields.signAsAuthor ? 'Your wallet first signs the author metadata. ' : ''}The
              proposal is published to IPFS before transaction review. It can remain public even if
              you cancel.
            </p>
            {!review && (
              <button
                ref={publish}
                type="button"
                className="btn btn-primary"
                disabled={busy || !cutoff}
                onClick={() =>
                  run(async () => {
                    setProposal({ review: await openReview(draft, fields, name, cutoff), form });
                  })
                }
              >
                Publish metadata and review
              </button>
            )}
          </>
        )}
      </section>
      {review && !sent && (
        <>
          <Proposal c={review.c} metadata={review.metadata} />
          <Terms c={review.c} />
          <TransactionReview
            key={review.tx.txId}
            review={review}
            busy={busy}
            cancel={() => {
              setProposal(undefined);
              setRefocus(true);
            }}
            approve={() =>
              run(async () => {
                await sign(review, () => setSent(review.c.id));
                window.location.assign(`/cosponsor/${review.c.id}/`);
              })
            }
          />
        </>
      )}
      {busy && <p role="status">Checking Preprod and waiting for your wallet…</p>}
      {error && (
        <p className="cs-warning" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
