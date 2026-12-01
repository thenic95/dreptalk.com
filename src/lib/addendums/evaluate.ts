import { epochStartUnix, type NetworkConfig } from '../config/network.js';
import { blake2b224 } from '../crypto/blake.js';
import { bytesToHex, hexToBytes } from '../crypto/hex.js';
import { isTerminalStatus } from '../governance/view.js';
import { CIP185_AUTHORITATIVE_TYPES, CIP185_UPDATE_TYPES } from './constants.js';
import { rewardKeyHashFromStakeAddress } from './govActionId.js';
import type {
  AddendumAuthorSet,
  AddendumBannerSummary,
  AddendumTimelineItem,
  AddendumTimelineView,
  AddendumVerificationStatus,
  AddendumWarning,
  StoredAddendum,
  VerifiedAuthorKey,
  VerifiedDocumentSigner,
} from './types.js';

const KNOWN_TYPES = new Set<string>(CIP185_UPDATE_TYPES);

export interface AuthorshipEvalInput {
  fetchStatus: StoredAddendum['fetchStatus'];
  actionMatch: boolean;
  validSigners: VerifiedDocumentSigner[];
  invalidWitnessCount: number;
  totalWitnessCount: number;
  authorSet: AddendumAuthorSet | null;
  returnAddress: string | null;
  extraWarnings?: AddendumWarning[];
}

export interface AuthorshipEvalResult {
  verificationStatus: AddendumVerificationStatus;
  signedOriginalCount: number;
  originalAuthorCount: number | null;
  matchedAuthors: VerifiedAuthorKey[];
  warnings: AddendumWarning[];
}

function dedupeWarnings(warnings: AddendumWarning[]): AddendumWarning[] {
  const seen = new Set<string>();
  const out: AddendumWarning[] = [];
  for (const w of warnings) {
    const key = `${w.code}:${w.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

function pubKeyHashHex(pubKeyHex: string): string | null {
  try {
    return bytesToHex(blake2b224(hexToBytes(pubKeyHex)));
  } catch {
    return null;
  }
}

/**
 * Classifies an addendum's authorship & integrity status according to CIP-0185:
 * - Hash mismatch / fetch failed -> non-verified error states
 * - Action mismatch -> action-mismatch (never verified for either action)
 * - Missing or invalid witnesses -> unverified
 * - Verified original metadata with non-empty O -> author-complete / author-partial / unverified
 * - Verified original metadata with empty O -> deposit-account (key cred only) / unverified
 * - Unverified/missing original metadata -> deposit-account-authors-unknown (with warning) / unverified
 */
export function classifyAddendumAuthorship(input: AuthorshipEvalInput): AuthorshipEvalResult {
  const warnings: AddendumWarning[] = [...(input.extraWarnings ?? [])];

  if (input.authorSet?.status === 'verified' && input.authorSet.onchainMismatch) {
    warnings.push({
      code: 'original-onchain-mismatch',
      message:
        input.authorSet.onchainMismatchReason ??
        'Original proposal CIP-0169 onChain metadata does not match the on-chain governance action; author signatures may be copied.',
    });
  }

  if (input.fetchStatus === 'hash-mismatch') {
    warnings.push({
      code: 'hash-mismatch',
      message: 'Fetched document bytes do not match the on-chain anchor dataHash.',
    });
    return {
      verificationStatus: 'hash-mismatch',
      signedOriginalCount: 0,
      originalAuthorCount:
        input.authorSet?.status === 'verified' ? input.authorSet.authorKeys.length : null,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  if (input.fetchStatus !== 'ok') {
    if (input.fetchStatus !== 'pending') {
      warnings.push({
        code: 'fetch-failed',
        message: `Document could not be retrieved or parsed (${input.fetchStatus}).`,
      });
    }
    return {
      verificationStatus: input.fetchStatus === 'pending' ? 'pending' : 'fetch-failed',
      signedOriginalCount: 0,
      originalAuthorCount:
        input.authorSet?.status === 'verified' ? input.authorSet.authorKeys.length : null,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  if (!input.actionMatch) {
    return {
      verificationStatus: 'action-mismatch',
      signedOriginalCount: 0,
      originalAuthorCount:
        input.authorSet?.status === 'verified' ? input.authorSet.authorKeys.length : null,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  if (input.totalWitnessCount === 0 || input.validSigners.length === 0) {
    warnings.push({
      code: 'missing-witness',
      message: 'This update carries no valid cryptographic witness.',
    });
    return {
      verificationStatus: 'unverified',
      signedOriginalCount: 0,
      originalAuthorCount:
        input.authorSet?.status === 'verified' ? input.authorSet.authorKeys.length : null,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  if (input.invalidWitnessCount > 0) {
    warnings.push({
      code: 'invalid-witness',
      message: `${input.invalidWitnessCount} witness signature(s) failed verification.`,
    });
    return {
      verificationStatus: 'unverified',
      signedOriginalCount: 0,
      originalAuthorCount:
        input.authorSet?.status === 'verified' ? input.authorSet.authorKeys.length : null,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  const returnKeyHash = rewardKeyHashFromStakeAddress(input.returnAddress);
  const signersMatchReturnKey =
    returnKeyHash !== null &&
    input.validSigners.length > 0 &&
    input.validSigners.every(s => pubKeyHashHex(s.pubKeyHex) === returnKeyHash);

  // Case A: Original proposal metadata was verified against its on-chain anchor hash.
  if (input.authorSet?.status === 'verified') {
    const origKeys = input.authorSet.authorKeys;
    const origMap = new Map(origKeys.map(k => [k.pubKeyHex.toLowerCase(), k]));

    if (origMap.size > 0) {
      const matched: VerifiedAuthorKey[] = [];
      let hasNonAuthor = false;
      for (const signer of input.validSigners) {
        const orig = origMap.get(signer.pubKeyHex.toLowerCase());
        if (!orig) {
          hasNonAuthor = true;
          break;
        }
        matched.push({ pubKeyHex: orig.pubKeyHex, name: orig.name ?? signer.name });
      }

      if (hasNonAuthor) {
        warnings.push({
          code: 'non-author-witness',
          message:
            'Update claims to be an author update, but includes a signer not in the original proposal authors.',
        });
        return {
          verificationStatus: 'unverified',
          signedOriginalCount: 0,
          originalAuthorCount: origMap.size,
          matchedAuthors: [],
          warnings: dedupeWarnings(warnings),
        };
      }

      const complete = matched.length === origMap.size;
      return {
        verificationStatus: complete ? 'author-complete' : 'author-partial',
        signedOriginalCount: matched.length,
        originalAuthorCount: origMap.size,
        matchedAuthors: matched,
        warnings: dedupeWarnings(warnings),
      };
    }

    // O is empty -> deposit return account fallback only when key credential matches.
    if (signersMatchReturnKey) {
      return {
        verificationStatus: 'deposit-account',
        signedOriginalCount: 0,
        originalAuthorCount: 0,
        matchedAuthors: input.validSigners.map(s => ({ pubKeyHex: s.pubKeyHex, name: s.name })),
        warnings: dedupeWarnings(warnings),
      };
    }

    warnings.push({
      code: 'non-author-witness',
      message:
        'Original proposal has no signed authors, and this update is not signed by a key-based deposit return account.',
    });
    return {
      verificationStatus: 'unverified',
      signedOriginalCount: 0,
      originalAuthorCount: 0,
      matchedAuthors: [],
      warnings: dedupeWarnings(warnings),
    };
  }

  // Case B: Original proposal metadata could not be retrieved or verified (O is unknown).
  warnings.push({
    code: 'authors-unknown',
    message:
      'Original proposal metadata could not be verified, so the original author set is unknown.',
  });
  if (signersMatchReturnKey) {
    return {
      verificationStatus: 'deposit-account-authors-unknown',
      signedOriginalCount: 0,
      originalAuthorCount: null,
      matchedAuthors: input.validSigners.map(s => ({ pubKeyHex: s.pubKeyHex, name: s.name })),
      warnings: dedupeWarnings(warnings),
    };
  }

  return {
    verificationStatus: 'unverified',
    signedOriginalCount: 0,
    originalAuthorCount: null,
    matchedAuthors: [],
    warnings: dedupeWarnings(warnings),
  };
}

function authorshipLabelFor(item: StoredAddendum): string {
  switch (item.verificationStatus) {
    case 'author-complete':
      return `Signed by ${item.signedOriginalCount} of ${item.originalAuthorCount ?? item.signedOriginalCount} original ${item.originalAuthorCount === 1 ? 'author' : 'authors'} · Author-complete`;
    case 'author-partial':
      return `Signed by ${item.signedOriginalCount} of ${item.originalAuthorCount ?? '?'} original authors · Partial`;
    case 'deposit-account':
      return 'Signed by the deposit return account (original proposal had no author signatures)';
    case 'deposit-account-authors-unknown':
      return 'Signed by the deposit return account (original authors unknown)';
    case 'action-mismatch':
      return 'Action mismatch — signed for a different governance action';
    case 'hash-mismatch':
      return 'Integrity failure — document hash mismatch';
    case 'fetch-failed':
      return 'Document unavailable — could not be retrieved';
    case 'pending':
      return 'Verification pending';
    default:
      return 'Unverified — not signed by original authors';
  }
}

function isQualifyingAuthorEndorsed(item: StoredAddendum, hasInvalidSupersede: boolean): boolean {
  if (item.verificationStatus !== 'author-complete') return false;
  if (!item.updateType || !CIP185_AUTHORITATIVE_TYPES.has(item.updateType)) return false;
  if (hasInvalidSupersede) return false;
  const disqualifying = new Set([
    'context-array-conflict',
    'unmapped-body-fields',
    'original-onchain-mismatch',
    'unrecognized-update-type',
    'unexpected-doc-type',
  ]);
  return !item.warnings.some(w => disqualifying.has(w.code));
}

function buildBannerSummary(
  items: AddendumTimelineItem[],
  originalOnchainMismatch: boolean,
): AddendumBannerSummary | null {
  if (items.length === 0) return null;

  const verifiedItems = items.filter(
    i => i.verificationStatus === 'author-complete' || i.verificationStatus === 'author-partial',
  );
  const depositItems = items.filter(i => i.verificationStatus === 'deposit-account');
  const trustedOrFallback = [...verifiedItems, ...depositItems];
  const hasWithdrawal = items.some(
    i =>
      i.updateType === 'Withdrawal' &&
      (i.verificationStatus === 'author-complete' || i.verificationStatus === 'author-partial'),
  );
  const warningOnly = trustedOrFallback.length === 0;

  if (hasWithdrawal) {
    return {
      totalCount: items.length,
      verifiedCount: verifiedItems.length,
      warningOnly: false,
      hasWithdrawal: true,
      tone: 'danger',
      headline: 'Proposer withdrawal notice published',
      detail:
        items.length === 1
          ? 'An author-signed Withdrawal addendum disavows this governance action.'
          : `${items.length} addendums published, including a Withdrawal notice from the proposal authors.`,
    };
  }

  if (warningOnly || originalOnchainMismatch) {
    return {
      totalCount: items.length,
      verifiedCount: verifiedItems.length,
      warningOnly,
      hasWithdrawal: false,
      tone: 'warning',
      headline: `${items.length} governance action ${items.length === 1 ? 'addendum' : 'addendums'} with verification warnings`,
      detail: warningOnly
        ? 'Anchored update(s) found on chain, but none passed full author or deposit-account verification.'
        : 'Original proposal metadata triggered a CIP-0169 onChain mismatch warning; inspect addendums carefully.',
    };
  }

  const latest = trustedOrFallback[trustedOrFallback.length - 1];
  const latestType = latest.updateType ?? 'Update';
  const countText =
    items.length === 1
      ? `1 ${latestType} addendum published`
      : `${items.length} addendums published (latest: ${latestType})`;

  return {
    totalCount: items.length,
    verifiedCount: verifiedItems.length,
    warningOnly: false,
    hasWithdrawal: false,
    tone: 'info',
    headline: countText,
    detail: latest.authorshipLabel,
  };
}

/**
 * Pure presentation & rule engine over stored addendums for a governance action.
 * Applies:
 * - Sequence ordering + canonical chain tie-breaking (abs_slot, tx_index, tx_hash)
 * - Sequence conflict detection (excluding re-anchored duplicates of the same dataHash)
 * - Scope constraints on `supersedes` (partial/deposit updates cannot supersede author-complete)
 * - Late-update detection (published on/after terminal epoch start)
 * - Authoritative vs informational labeling per CIP-0185
 */
export function buildAddendumTimelineView(input: {
  addendums: StoredAddendum[];
  authorSet: AddendumAuthorSet | null;
  action: {
    status: string;
    ratifiedEpoch: number | null;
    decidedEpoch: number | null;
    expiryEpoch: number | null;
  };
  cfg: NetworkConfig;
}): AddendumTimelineView {
  const sorted = [...input.addendums].sort((a, b) => {
    const seqA = a.sequenceNumber ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.sequenceNumber ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    if (a.firstAbsSlot !== b.firstAbsSlot) return a.firstAbsSlot - b.firstAbsSlot;
    if (a.firstTxIndex !== b.firstTxIndex) return a.firstTxIndex - b.firstTxIndex;
    return a.firstTxHash.localeCompare(b.firstTxHash);
  });

  // Sequence conflicts: multiple valid updates sharing the same sequenceNumber.
  const seqCounts = new Map<number, number>();
  for (const row of sorted) {
    if (
      row.sequenceNumber != null &&
      row.fetchStatus === 'ok' &&
      row.actionMatch &&
      row.verificationStatus !== 'unverified'
    ) {
      seqCounts.set(row.sequenceNumber, (seqCounts.get(row.sequenceNumber) ?? 0) + 1);
    }
  }

  // Late update cutoff: start of ratified/decided/expiry epoch when terminal.
  const terminalEpoch = isTerminalStatus(input.action.status)
    ? (input.action.ratifiedEpoch ?? input.action.decidedEpoch ?? input.action.expiryEpoch)
    : null;
  const terminalCutoffUnix =
    terminalEpoch != null ? epochStartUnix(terminalEpoch, input.cfg) : null;

  // Evaluate supersedes relationships cleanly in sequence/chain order.
  const supersededBy = new Map<string, number>();
  const invalidSupersedeHashes = new Set<string>();
  const candidateTargets = new Map<number, StoredAddendum[]>();
  for (const row of sorted) {
    if (row.sequenceNumber != null && row.fetchStatus === 'ok' && row.actionMatch) {
      const list = candidateTargets.get(row.sequenceNumber) ?? [];
      list.push(row);
      candidateTargets.set(row.sequenceNumber, list);
    }
  }

  for (const row of sorted) {
    if (row.supersedes == null || row.fetchStatus !== 'ok' || !row.actionMatch) continue;
    if (row.sequenceNumber != null && row.supersedes >= row.sequenceNumber) {
      invalidSupersedeHashes.add(row.dataHash);
      continue;
    }
    const targets = candidateTargets.get(row.supersedes) ?? [];
    for (const target of targets) {
      if (target.dataHash === row.dataHash) continue;
      const targetIsAuthorComplete = target.verificationStatus === 'author-complete';
      const rowIsAuthorComplete = row.verificationStatus === 'author-complete';
      if (targetIsAuthorComplete && !rowIsAuthorComplete) {
        // CIP-0185 Scope constraints: partially-signed or fallback updates MUST NOT
        // displace a prior author-complete update.
        invalidSupersedeHashes.add(row.dataHash);
        continue;
      }
      if (
        row.verificationStatus === 'author-complete' ||
        row.verificationStatus === 'author-partial' ||
        row.verificationStatus === 'deposit-account'
      ) {
        supersededBy.set(target.dataHash, row.sequenceNumber ?? row.supersedes);
      }
    }
  }

  const items: AddendumTimelineItem[] = sorted.map(row => {
    const warnings = [...row.warnings];
    const hasSequenceConflict =
      row.sequenceNumber != null &&
      row.fetchStatus === 'ok' &&
      row.actionMatch &&
      row.verificationStatus !== 'unverified' &&
      (seqCounts.get(row.sequenceNumber) ?? 0) > 1;
    if (hasSequenceConflict) {
      warnings.push({
        code: 'sequence-conflict',
        message: `Multiple updates share sequence number #${row.sequenceNumber}; ordered by chain position.`,
      });
    }

    const hasInvalidSupersede = invalidSupersedeHashes.has(row.dataHash);
    if (hasInvalidSupersede) {
      warnings.push({
        code: 'invalid-supersede',
        message:
          'Supersedes reference ignored: an author-complete update can only be superseded by a later author-complete update.',
      });
    }

    const isLateUpdate = terminalCutoffUnix != null && row.firstBlockTime >= terminalCutoffUnix;
    if (isLateUpdate) {
      warnings.push({
        code: 'late-update',
        message: `Published after the governance action reached its terminal state (${input.action.status}).`,
      });
    }

    const endorsed = isQualifyingAuthorEndorsed(row, hasInvalidSupersede);
    let authorityBadge: AddendumTimelineItem['authorityBadge'];
    let authorityLabel: string;
    if (endorsed) {
      authorityBadge = 'author-endorsed';
      authorityLabel = 'Author-endorsed — not yet ratified as binding';
    } else if (
      row.verificationStatus === 'author-complete' ||
      row.verificationStatus === 'author-partial' ||
      row.verificationStatus === 'deposit-account'
    ) {
      authorityBadge = 'informational';
      authorityLabel =
        row.verificationStatus === 'deposit-account'
          ? 'Informational — signed by deposit return account (never authoritative)'
          : 'Informational';
    } else {
      authorityBadge = 'warning';
      authorityLabel = 'Unverified — treat with caution';
    }

    return {
      dataHash: row.dataHash,
      firstTxHash: row.firstTxHash,
      firstUri: row.firstUri,
      firstBlockHeight: row.firstBlockHeight,
      firstAbsSlot: row.firstAbsSlot,
      firstTxIndex: row.firstTxIndex,
      firstBlockTime: row.firstBlockTime,
      anchorCount: row.anchorCount,
      fetchStatus: row.fetchStatus,
      fetchAttempts: row.fetchAttempts,
      docType: row.docType,
      signedGovActionId: row.signedGovActionId,
      actionMatch: row.actionMatch,
      updateType: row.updateType,
      isKnownUpdateType: Boolean(row.updateType && KNOWN_TYPES.has(row.updateType)),
      sequenceNumber: row.sequenceNumber,
      supersedes: row.supersedes,
      updateContextHtml: row.updateContextHtml,
      bindingStatements: row.bindingStatements,
      references: row.references,
      comment: row.comment,
      externalUpdates: row.externalUpdates,
      validSigners: row.validSigners,
      matchedAuthors: row.matchedAuthors,
      verificationStatus: row.verificationStatus,
      signedOriginalCount: row.signedOriginalCount,
      originalAuthorCount: row.originalAuthorCount,
      authorityBadge,
      authorityLabel,
      authorshipLabel: authorshipLabelFor(row),
      isLateUpdate,
      hasSequenceConflict,
      supersededBySeq: supersededBy.get(row.dataHash) ?? null,
      warnings: dedupeWarnings(warnings),
    };
  });

  const originalOnchainMismatch = Boolean(
    input.authorSet?.status === 'verified' && input.authorSet.onchainMismatch,
  );

  return {
    items,
    banner: buildBannerSummary(items, originalOnchainMismatch),
    originalOnchainMismatch,
    originalOnchainMismatchReason: input.authorSet?.onchainMismatchReason ?? null,
  };
}
