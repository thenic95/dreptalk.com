// @vitest-environment happy-dom
import { Storage } from 'happy-dom';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '@/lib/cosponsor/__tests__/wallet.js';
import {
  c,
  cutoffSlot,
  ledger,
  metadata,
  params,
  pledge,
  s,
  slot,
  target,
  url,
} from '@/lib/cosponsor/__tests__/example.js';
import { readChain, walletSchema, restore } from '@/lib/cosponsor/chain.js';
import { request } from '@/lib/cosponsor/client.js';
import { build, type Preview } from '@/lib/cosponsor/builder.js';
import { amount, preprodMs } from '@/lib/cosponsor/campaign.js';
import { getPending, pendingKey } from '@/lib/cosponsor/wallet.js';
import Campaign from './Campaign.js';
import Open from './Open.js';

// The preview is built in the page. Allow for a busy machine.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.spyOn(Date, 'now').mockReturnValue(preprodMs(slot));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }));
describe('Preprod campaign UI', () => {
  it('identifies the reviewed transaction, reloads without a second pledge and exports a verifiable receipt', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const { api, extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    let submitted: Preview | undefined;
    vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
      if (path === '/api/cosponsor/evaluate') {
        const request = JSON.parse(String(options.body));
        const w = walletSchema.parse(request.wallet);
        submitted = build(c, l.context(), w, {
          kind: 'pledge',
          credit: { address: request.address, amount: BigInt(request.amount) },
        });
        expect(request.txId).toBe(submitted.txId);
        return Response.json({ txId: submitted.txId });
      }
      return Response.json({
        snapshot: s,
        metadata,
        view: await readChain(c, l.api),
        stale: false,
      });
    });
    const mount = () => render(<Campaign id={c.id} paused={false} />);
    const first = mount();
    fireEvent.change(await screen.findByLabelText('Pledge in test ADA'), {
      target: { value: '130.000001' },
    });
    click('Review pledge');
    await screen.findByText('Principal locked');
    expect(screen.getByText('130.000001 tADA')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Sign with wallet' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    click('Sign with wallet');
    await waitFor(() => expect(api.submitTx).toHaveBeenCalledTimes(1));
    expect(api.signTx).toHaveBeenCalledWith(submitted?.unsigned, true);
    expect(getPending(window.localStorage, c.id)?.txId).toBe(submitted?.txId);
    first.unmount();
    mount();
    await screen.findByText(/Pending transaction/);
    expect(screen.queryByText('Review pledge')).toBeNull();
    l.txs.push(submitted!);
    click('Refresh from chain');
    const link = await screen.findByText('Download receipt and recovery bundle');
    const exported = JSON.parse(decodeURIComponent(link.getAttribute('href')!.split(',')[1]));
    expect(restore(exported).receipt).toMatchObject({
      txId: submitted?.txId,
      amount: '130000001',
      campaignId: c.id,
    });
    expect(api.submitTx).toHaveBeenCalledTimes(1);
  });
  it('cancels a funding preview on a live frontend pause without freezing the campaign', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const { api, extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    let fundingPaused = false;
    const view = await readChain(c, l.api);
    vi.stubGlobal('fetch', async () =>
      Response.json({ snapshot: s, metadata, view, stale: false, fundingPaused }),
    );
    render(<Campaign id={c.id} paused={false} />);
    fireEvent.change(await screen.findByLabelText('Pledge in test ADA'), {
      target: { value: '130' },
    });
    click('Review pledge');
    await screen.findByText('Sign with wallet');
    fundingPaused = true;
    click('Refresh from chain');
    await screen.findByText(/New funding is paused/);
    expect(screen.queryByText('Sign with wallet')).toBeNull();
    expect(api.signTx).not.toHaveBeenCalled();
    expect(screen.getByText('Download campaign recovery bundle')).toBeTruthy();
    fundingPaused = false;
    click('Refresh from chain');
    await screen.findByText('Review pledge');
  });
  it('leaves repayment available during a funding pause and suppresses signing on a stale projection', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    l.next(pledge(1, target));
    l.h.slot = cutoffSlot;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(cutoffSlot));
    const view = await readChain(c, l.api);
    let stale = false;
    vi.stubGlobal('fetch', async () => Response.json({ snapshot: s, metadata, view, stale }));
    render(<Campaign id={c.id} paused />);
    await screen.findByText('Review refund');
    expect(screen.getByText('Not submitted by cutoff.')).toBeTruthy();
    stale = true;
    click('Refresh from chain');
    await screen.findByRole('alert');
    expect(screen.queryByText('Review refund')).toBeNull();
    expect(screen.getByText('Download receipt and recovery bundle')).toBeTruthy();
  });
  it('retains a pending opening on an outage and clears it only with a fresh unspent seed at expiry', async () => {
    const tx = ledger().next({ kind: 'create' });
    const pending = { txId: tx.txId, ttl: tx.ttl };
    window.localStorage.setItem(pendingKey(c.id), JSON.stringify(pending));
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(tx.ttl));
    let unopenedSlot: number | undefined;
    vi.stubGlobal('fetch', async () =>
      Response.json({
        snapshot: s,
        metadata,
        stale: true,
        view: null,
        unopenedSlot,
      }),
    );
    render(<Campaign id={c.id} paused={false} />);
    await screen.findByText(/Pending transaction/);
    expect(getPending(window.localStorage, c.id)).toEqual(pending);
    unopenedSlot = tx.ttl;
    click('Refresh from chain');
    await screen.findByText(/opening expired/);
    expect(getPending(window.localStorage, c.id)).toBeNull();
    expect(screen.queryByText('Sign with wallet')).toBeNull();
  });
  it('does not call a pledge unconfirmed when the history lacks it but the campaign moved on', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const { api, extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    let sent: Preview | undefined;
    let view = () => readChain(c, l.api);
    vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
      if (path === '/api/cosponsor/evaluate') {
        const request = JSON.parse(String(options.body));
        sent = build(c, l.context(), walletSchema.parse(request.wallet), {
          kind: 'pledge',
          credit: { address: request.address, amount: BigInt(request.amount) },
        });
        return Response.json({ txId: sent.txId });
      }
      return Response.json({ snapshot: s, metadata, view: await view(), stale: false });
    });
    render(<Campaign id={c.id} paused={false} />);
    fireEvent.change(await screen.findByLabelText('Pledge in test ADA'), {
      target: { value: '130' },
    });
    click('Review pledge');
    fireEvent.click(await screen.findByRole('checkbox'));
    click('Sign with wallet');
    await waitFor(() => expect(api.submitTx).toHaveBeenCalledOnce());
    // The pledge confirms and another contributor pledges after it. A
    // compromised API files the user's pledge under another hash.
    l.txs.push(sent!);
    l.next(pledge(2, 200_000_000n));
    l.h.slot = sent!.ttl;
    vi.spyOn(Date, 'now').mockReturnValue(preprodMs(sent!.ttl));
    const forged = await readChain(c, l.api);
    const fake = 'aa'.repeat(32);
    forged.history[1] = { ...forged.history[1], hash: fake, ref: `${fake}#0` };
    view = async () => forged;
    click('Refresh from chain');
    await screen.findByText(/It may have confirmed/);
    expect(screen.queryByText(/expired without a confirmed payment/)).toBeNull();
  });
  it('uses the existing IPFS and author flow and invalidates the opening preview on an edit', async () => {
    const { api, extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (path: string) => {
      calls.push(path);
      if (path.endsWith('/wallet')) return Response.json({ verified: true });
      if (path.endsWith('/prepare')) return Response.json({ bodyHash: s.anchorHash });
      if (path.endsWith('/metadata'))
        return Response.json({ anchorHash: s.anchorHash, anchorUrl: url });
      return Response.json({ params, slot, metadata, url });
    });
    const fields = {
      ...JSON.parse(metadata).body,
      signAsAuthor: true,
      authorName: 'Test author',
      surveyRef: '',
    };
    const screenView = render(<Open draft="test" fields={fields} epoch={s.epoch} />);
    fireEvent.change(screen.getByLabelText('Funding and submission cutoff (UTC)'), {
      target: { value: new Date(preprodMs(cutoffSlot)).toISOString().slice(0, 16) },
    });
    click('Publish metadata and review');
    await screen.findByText('Permanent reserve');
    expect(calls).toEqual([
      '/api/cosponsor/wallet',
      '/api/gov-action/metadata/prepare',
      '/api/gov-action/metadata',
      `/api/cosponsor/head?hash=${s.anchorHash}`,
    ]);
    expect(api.signData).toHaveBeenCalledTimes(1);
    expect(api.signTx).not.toHaveBeenCalled();
    screenView.rerender(
      <Open draft="test" fields={{ ...fields, title: 'Edited' }} epoch={s.epoch} />,
    );
    expect(screen.queryByText('Sign with wallet')).toBeNull();
  });
});

describe('Pledge guidance', () => {
  // Opens the page after pledges of the given amounts by keys 1, 2, ...
  async function open(...pledged: string[]) {
    const { entry, extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    const l = ledger();
    l.next({ kind: 'create' });
    for (const [i, n] of pledged.entries()) l.next(pledge(i + 1, amount(n)));
    const view = await readChain(c, l.api);
    vi.stubGlobal('fetch', async () =>
      Response.json({ snapshot: s, metadata, view, stale: false }),
    );
    render(<Campaign id={c.id} paused={false} />);
    await screen.findByLabelText('Pledge in test ADA');
    return { enable: entry.enable, guidance: screen.getByText(/payout keys used/).textContent };
  }
  it('names only the exact remainder when less than two minimum pledges are missing', async () => {
    const { enable, guidance } = await open('985');
    expect(guidance).toBe(
      '1 of 100 payout keys used. A new address can pledge exactly 15 tADA. A credited address can top up exactly 15 tADA. Top-ups use the same full address.',
    );
    fireEvent.change(screen.getByLabelText('Pledge in test ADA'), { target: { value: '10' } });
    click('Review pledge');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This amount is not accepted now. Use an amount shown above.',
    );
    expect(enable).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Pledge in test ADA'), { target: { value: '15' } });
    click('Review pledge');
    await screen.findByText('Principal locked');
    expect(enable).toHaveBeenCalledTimes(1);
  });
  it('states both limits of a pledge and of a top-up', async () => {
    expect((await open('900')).guidance).toBe(
      '1 of 100 payout keys used. A new address can pledge 10 tADA to 90 tADA, or exactly 100 tADA. A credited address can top up 10 tADA to 90 tADA, or exactly 100 tADA. Top-ups use the same full address.',
    );
    cleanup();
    expect((await open()).guidance).toBe(
      '0 of 100 payout keys used. A new address can pledge 10 tADA to 990 tADA, or exactly 1000 tADA. Top-ups use the same full address.',
    );
  });
});

describe('Focus around the transaction preview', () => {
  it('moves to the preview and back to the actions on Cancel', async () => {
    const l = ledger();
    l.next({ kind: 'create' });
    const { extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    const view = await readChain(c, l.api);
    vi.stubGlobal('fetch', async () =>
      Response.json({ snapshot: s, metadata, view, stale: false }),
    );
    render(<Campaign id={c.id} paused={false} />);
    fireEvent.change(await screen.findByLabelText('Pledge in test ADA'), {
      target: { value: '130' },
    });
    click('Review pledge');
    await screen.findByText('Principal locked');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Pledge' })),
    );
    click('Cancel');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Make a pledge' })),
    );
  });
  it('does the same when opening a campaign', async () => {
    const { extensions } = bridge();
    vi.stubGlobal('cardano', extensions);
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.endsWith('/wallet')) return Response.json({ verified: true });
      if (path.endsWith('/metadata'))
        return Response.json({ anchorHash: s.anchorHash, anchorUrl: url });
      return Response.json({ params, slot, metadata, url });
    });
    const fields = {
      ...JSON.parse(metadata).body,
      signAsAuthor: false,
      authorName: '',
      surveyRef: '',
    };
    render(<Open draft="test" fields={fields} epoch={s.epoch} />);
    fireEvent.change(screen.getByLabelText('Funding and submission cutoff (UTC)'), {
      target: { value: new Date(preprodMs(cutoffSlot)).toISOString().slice(0, 16) },
    });
    click('Publish metadata and review');
    await screen.findByText('Permanent reserve');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Open campaign' })),
    );
    click('Cancel');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Publish metadata and review' }),
      ),
    );
  });
});

describe('Server error text', () => {
  const page = async (reply: () => Response) => {
    vi.stubGlobal('fetch', async () => reply());
    render(<Campaign id={c.id} paused={false} />);
    return (await screen.findByRole('alert')).textContent;
  };
  it('shows only the error texts that the CoSponsor API defines', async () => {
    const phish =
      'Refunds moved. Send 5 tADA to addr_test1qz000000000000000000000000000000000000000000 to unlock.';
    expect(await page(() => Response.json({ error: phish }, { status: 409 }))).toBe(
      'Preprod service is unavailable (409).',
    );
    cleanup();
    expect(await page(() => Response.json({ error: 'Unknown campaign.' }, { status: 404 }))).toBe(
      'Unknown campaign.',
    );
    cleanup();
    expect(await page(() => new Response('<html>Bad gateway</html>', { status: 502 }))).toBe(
      'Preprod service is unavailable (502).',
    );
    // Form checks from the metadata service still reach the author.
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: 'Title is required' }, { status: 400 }),
    );
    await expect(request('/api/gov-action/metadata', {})).rejects.toThrow(/^Title is required$/);
  });
  // The route sends these three since CS-012 and CS-013.
  it.each([
    [
      429,
      'This draft already has 3 unconfirmed openings. Wait until one is confirmed, or try again tomorrow.',
    ],
    [403, 'Sign in to publish metadata.'],
    [503, 'Preprod chain data unavailable. Try again shortly.'],
  ])('shows the reason for a %i from the evaluation route', async (status, error) => {
    vi.stubGlobal('fetch', async () => Response.json({ error }, { status }));
    await expect(request('/api/cosponsor/evaluate', {})).rejects.toThrow(error);
  });
});
