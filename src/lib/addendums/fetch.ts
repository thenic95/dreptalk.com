import { blake2b256 } from '../crypto/blake.js';
import { bytesToHex } from '../crypto/hex.js';
import { getGovActionMetadataBody } from '../db/govActionMetadata.js';
import {
  ANCHOR_FETCH_TIMEOUT_MS,
  type AnchorCandidate,
  anchorFetchCandidates,
  type DedicatedGateway,
  MAX_ANCHOR_BYTES,
} from '../governance/metadata.js';
import { readSelfHostedBody, selfHostedRef } from '../governance/selfHostedDocs.js';
import { readBodyLimited } from '../http/bodyLimit.js';
import type { AddendumFetchStatus } from './types.js';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });
const GOV_META_HASH_PARAM_RE = /^[0-9a-f]{64}$/i;
const MAX_TOKEN_REDIRECTS = 3;

export type AnchorFetchOutcome =
  | { ok: true; bytes: Uint8Array; text: string; json: unknown; actualHash: string; source: string }
  | { ok: false; status: Exclude<AddendumFetchStatus, 'pending' | 'ok'>; detail: string };

export interface AnchorFetchDeps {
  db?: D1Database;
  dedicatedGateway?: DedicatedGateway | null;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

type FetchMiss = {
  status: Exclude<
    AddendumFetchStatus,
    'pending' | 'ok' | 'too-large' | 'hash-mismatch' | 'parse-failed'
  >;
  rank: number;
  detail: string;
};

function isAcceptableContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return true;
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return false;
  return (
    mime === 'application/json' ||
    mime === 'application/ld+json' ||
    mime === 'text/plain' ||
    mime === 'application/octet-stream' ||
    mime.endsWith('+json')
  );
}

function verifyBytesAndParse(
  bytes: Uint8Array,
  expectedHash: string | null,
  source: string,
): AnchorFetchOutcome {
  const actualHash = bytesToHex(blake2b256(bytes));
  if (expectedHash && actualHash !== expectedHash.toLowerCase()) {
    return {
      ok: false,
      status: 'hash-mismatch',
      detail: `blake2b-256 mismatch: expected ${expectedHash.toLowerCase()}, got ${actualHash}`,
    };
  }
  const text = TEXT_DECODER.decode(bytes);
  try {
    const json: unknown = JSON.parse(text);
    return { ok: true, bytes, text, json, actualHash, source };
  } catch {
    return {
      ok: false,
      status: 'parse-failed',
      detail: 'Anchor payload is not valid JSON.',
    };
  }
}

async function tryLocalD1Anchor(
  uri: string,
  expectedHash: string | null,
  deps: AnchorFetchDeps,
): Promise<AnchorFetchOutcome | null> {
  // Self-hosted URIs on our own zone never go over HTTP (Cloudflare same-zone
  // subrequests blackhole). Read from D1 when present, or fail fast.
  const selfRef = selfHostedRef(uri);
  if (selfRef) {
    const body = deps.db ? await readSelfHostedBody(deps.db, selfRef) : null;
    if (body === null) {
      return {
        ok: false,
        status: 'fetch-failed',
        detail: 'Self-hosted URL not found in local store.',
      };
    }
    return verifyBytesAndParse(TEXT_ENCODER.encode(body), expectedHash, `self:${selfRef.kind}`);
  }

  if (!deps.db) return null;

  try {
    const url = uri.startsWith('/') ? new URL(uri, 'https://dreptalk.local') : new URL(uri);
    if (url.pathname === '/api/gov-action/metadata') {
      const h = url.searchParams.get('hash');
      if (h && GOV_META_HASH_PARAM_RE.test(h)) {
        const body = await getGovActionMetadataBody(deps.db, h.toLowerCase());
        if (body !== null) {
          return verifyBytesAndParse(
            TEXT_ENCODER.encode(body),
            expectedHash,
            `d1:${h.toLowerCase()}`,
          );
        }
      }
    }
  } catch {
    // Fall through to hash lookup and network candidates.
  }

  if (expectedHash && GOV_META_HASH_PARAM_RE.test(expectedHash)) {
    const body = await getGovActionMetadataBody(deps.db, expectedHash.toLowerCase());
    if (body !== null) {
      return verifyBytesAndParse(
        TEXT_ENCODER.encode(body),
        expectedHash,
        `d1:${expectedHash.toLowerCase()}`,
      );
    }
  }

  return null;
}

async function getFollowingRedirects(
  candidate: AnchorCandidate,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<Response | null> {
  const headers = {
    Accept: 'application/ld+json, application/json, text/plain;q=0.5',
    ...candidate.headers,
  };
  if (!candidate.headers) {
    return fetchImpl(candidate.url, { method: 'GET', redirect: 'follow', signal, headers });
  }

  // Dedicated gateway requests carry an access token; follow redirects manually
  // and only within the exact same origin so the token never leaks elsewhere.
  const origin = new URL(candidate.url).origin;
  let url = candidate.url;
  for (let hop = 0; hop <= MAX_TOKEN_REDIRECTS; hop++) {
    const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal, headers });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;
    const next = new URL(location, url);
    if (next.origin !== origin) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    url = next.href;
  }
  return null;
}

async function fetchCandidateBytes(
  candidate: AnchorCandidate,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ bytes: Uint8Array } | FetchMiss | { status: 'too-large'; detail: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await getFollowingRedirects(candidate, fetchImpl, controller.signal);
    if (!res) {
      return {
        status: 'fetch-failed',
        rank: 0,
        detail: `Redirect blocked or exhausted for ${candidate.url}`,
      };
    }
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      return { status: 'rate-limited', rank: 3, detail: `HTTP 429 from ${candidate.url}` };
    }
    if (res.status >= 500) {
      await res.body?.cancel().catch(() => {});
      return {
        status: 'fetch-failed',
        rank: 2,
        detail: `HTTP ${res.status} from ${candidate.url}`,
      };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        status: 'fetch-failed',
        rank: 0,
        detail: `HTTP ${res.status} from ${candidate.url}`,
      };
    }
    if (!isAcceptableContentType(res.headers.get('content-type'))) {
      const ct = res.headers.get('content-type');
      await res.body?.cancel().catch(() => {});
      return { status: 'bad-content-type', rank: 1, detail: `Rejected content-type "${ct}"` };
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return { status: 'too-large', detail: `Content-Length ${declared} exceeds max ${maxBytes}` };
    }
    const read = await readBodyLimited(res.body, maxBytes);
    if (!read.ok) {
      return { status: 'too-large', detail: `Response body exceeded max ${maxBytes} bytes` };
    }
    return { bytes: read.bytes };
  } catch (err) {
    return {
      status: 'fetch-failed',
      rank: 2,
      detail: err instanceof Error ? err.message : 'network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches an off-chain anchor document from a single URI (checking local D1 stores
 * and IPFS/HTTP candidates), enforces raw byte caps and content-type rules,
 * verifies raw-byte `blake2b-256` against `expectedHash`, and parses JSON.
 */
export async function fetchRawAnchorBytes(
  uri: string,
  expectedHash: string | null,
  deps: AnchorFetchDeps = {},
): Promise<AnchorFetchOutcome> {
  const local = await tryLocalD1Anchor(uri, expectedHash, deps);
  if (local) return local;

  const candidates = anchorFetchCandidates(uri, deps.dedicatedGateway ?? null);
  if (candidates.length === 0) {
    return { ok: false, status: 'unsupported-url', detail: `Unsupported anchor URI: ${uri}` };
  }

  const fetchImpl = deps.fetcher ?? fetch;
  const maxBytes = deps.maxBytes ?? MAX_ANCHOR_BYTES;
  const timeoutMs = deps.timeoutMs ?? ANCHOR_FETCH_TIMEOUT_MS;

  let bestMiss: FetchMiss | null = null;
  for (const candidate of candidates) {
    const attempt = await fetchCandidateBytes(candidate, fetchImpl, timeoutMs, maxBytes);
    if ('bytes' in attempt) {
      return verifyBytesAndParse(attempt.bytes, expectedHash, candidate.url);
    }
    if (attempt.status === 'too-large') {
      return { ok: false, status: 'too-large', detail: attempt.detail };
    }
    if (!bestMiss || attempt.rank > bestMiss.rank) {
      bestMiss = attempt;
    }
  }

  return {
    ok: false,
    status: bestMiss?.status ?? 'fetch-failed',
    detail: bestMiss?.detail ?? 'All candidate URLs failed.',
  };
}

/**
 * Tries a prioritized list of URIs for the same logical addendum (all URIs
 * from label 1694 anchors sharing `(gaId, dataHash)`), stopping at the first
 * URI whose bytes match `expectedHash` or fail with a definitive hash mismatch.
 */
export async function fetchAddendumAcrossUris(
  uris: readonly string[],
  expectedHash: string,
  deps: AnchorFetchDeps = {},
): Promise<AnchorFetchOutcome> {
  if (uris.length === 0) {
    return { ok: false, status: 'fetch-failed', detail: 'No anchor URIs recorded.' };
  }
  let lastFailure: AnchorFetchOutcome = {
    ok: false,
    status: 'fetch-failed',
    detail: 'All anchor URIs failed.',
  };
  for (const uri of uris) {
    const res = await fetchRawAnchorBytes(uri, expectedHash, deps);
    if (res.ok) return res;
    if (res.status === 'hash-mismatch' || res.status === 'parse-failed') return res;
    lastFailure = res;
  }
  return lastFailure;
}
