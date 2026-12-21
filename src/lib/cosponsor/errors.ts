// Every error text the CoSponsor API sends. The route answers only with these,
// and the page shows only these, so a changed response cannot put its own
// instructions in the page and a new refusal cannot be hidden by mistake.

// Unconfirmed openings per draft in any 24 hours.
export const PENDING_OPENINGS = 3;
export const ERRORS = {
  unavailable: 'Unavailable',
  rate: 'Too many requests. Please wait.',
  signIn: 'Sign in to open a campaign.',
  signInPublish: 'Sign in to publish metadata.',
  metadata: 'Missing metadata',
  parameters: 'Preprod parameters unavailable.',
  snapshot: 'Unable to verify the published campaign snapshot or script.',
  campaign: 'Unknown campaign.',
  transaction: 'Invalid transaction.',
  forbidden: 'Forbidden',
  size: 'Request too large',
  openings: `This draft already has ${PENDING_OPENINGS} unconfirmed openings. Wait until one is confirmed, or try again tomorrow.`,
  stale: 'This preview is too old. Review the transaction again.',
  chain: 'Preprod chain data unavailable. Try again shortly.',
  refused:
    'Cannot verify this transaction against current Preprod state. Refresh and review again.',
} as const;
export type ErrorKey = keyof typeof ERRORS;
