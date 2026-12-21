// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { c, cutoffSlot, metadata, params, s } from '@/lib/cosponsor/__tests__/example.js';
import { freeze } from '@/lib/cosponsor/chain.js';
import { Proposal } from './Shared.js';

afterEach(cleanup);
describe('Frozen proposal text', () => {
  it('shows direction overrides and invisible characters as codes', () => {
    const body = {
      title: 'Fund \u202edlrow olleh',
      abstract: 'addr_test1\u200bqq',
      motivation: '\u202eMotivation',
      rationale: 'Plain',
    };
    const m = JSON.stringify({ body });
    render(
      <Proposal c={freeze(params, s.seed, 'test', s.anchorUrl, m, cutoffSlot)} metadata={m} />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Fund \\u202edlrow olleh');
    expect(screen.getByText(/^addr_test1/).textContent).toBe('addr_test1\\u200bqq');
    const exact = document.querySelector('pre')!.textContent!;
    expect(exact).not.toMatch(/[\u202a-\u202e\u200b]/);
    // The codes are JSON escapes, so the shown metadata still parses to the same proposal.
    expect(JSON.parse(exact)).toEqual({ body });
    expect(screen.getByRole('note').textContent).toBe(
      'This proposal contains invisible or direction-changing characters. They are shown as \\u codes.',
    );
  });
  it('leaves ordinary text, accents and other scripts unchanged', () => {
    render(<Proposal c={c} metadata={metadata} />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(document.querySelector('pre')!.textContent).toBe(metadata);
    cleanup();
    const body = { title: 'Résumé · مرحبا · 日本', abstract: 'a', motivation: 'b', rationale: 'c' };
    const m = JSON.stringify({ body });
    render(
      <Proposal c={freeze(params, s.seed, 'test', s.anchorUrl, m, cutoffSlot)} metadata={m} />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(body.title);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
