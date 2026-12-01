import jsonld from 'jsonld';
import type { JsonLdDocument, Options } from 'jsonld';
import type { RemoteDocument } from 'jsonld/jsonld-spec';
import { blake2b256 } from '../crypto/blake.js';
import { bytesToHex } from '../crypto/hex.js';
import { isRecord } from '../util/isRecord.js';
import { CIP185_DOC_TYPE } from './constants.js';
import type { AddendumBindingStatement, AddendumReference } from './types.js';

type CanonizeOptions = Options.Normalize & { safe?: boolean };
type ExpandOptions = Options.Expand & { safe?: boolean };

const canonize = jsonld.canonize as (
  input: JsonLdDocument,
  options: CanonizeOptions,
) => Promise<string>;

const expand = jsonld.expand as (
  input: JsonLdDocument,
  options: ExpandOptions,
) => Promise<unknown[]>;

const TEXT_ENCODER = new TextEncoder();

/**
 * Verbatim `@context` from `CIP-0185/cip-0185.common.jsonld`.
 * Complete for GovernanceActionUpdate: already maps every CIP-0100 term this
 * document type uses (`hashAlgorithm`, `authors`, `comment`, `externalUpdates`).
 */
export const CIP185_COMMON_CONTEXT = {
  CIP100: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#',
  CIP108: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0108/README.md#',
  CIP185: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0185/README.md#',
  GovernanceActionUpdate: 'CIP185:GovernanceActionUpdate',
  hashAlgorithm: 'CIP100:hashAlgorithm',
  body: {
    '@id': 'CIP185:body',
    '@context': {
      governanceActionId: {
        '@id': 'CIP185:governanceActionId',
        '@language': null,
      },
      updateType: {
        '@id': 'CIP185:updateType',
        '@language': null,
      },
      sequenceNumber: 'CIP185:sequenceNumber',
      supersedes: 'CIP185:supersedes',
      updateContext: 'CIP185:updateContext',
      bindingStatements: {
        '@id': 'CIP185:bindingStatements',
        '@container': '@set',
        '@context': {
          field: 'CIP185:bindingStatement-field',
          originalText: 'CIP185:bindingStatement-originalText',
          revisedText: 'CIP185:bindingStatement-revisedText',
          rationale: 'CIP185:bindingStatement-rationale',
        },
      },
      references: {
        '@id': 'CIP185:references',
        '@container': '@set',
        '@context': {
          GovernanceMetadata: 'CIP100:GovernanceMetadataReference',
          Other: 'CIP100:OtherReference',
          label: 'CIP100:reference-label',
          uri: 'CIP100:reference-uri',
          referenceHash: {
            '@id': 'CIP108:referenceHash',
            '@context': {
              hashDigest: 'CIP108:hashDigest',
              hashAlgorithm: 'CIP100:hashAlgorithm',
            },
          },
        },
      },
      comment: 'CIP100:comment',
      externalUpdates: {
        '@id': 'CIP100:externalUpdates',
        '@context': {
          title: 'CIP100:update-title',
          uri: 'CIP100:update-uri',
        },
      },
    },
  },
  authors: {
    '@id': 'CIP100:authors',
    '@container': '@set',
    '@context': {
      did: '@id',
      name: 'http://xmlns.com/foaf/0.1/name',
      witness: {
        '@id': 'CIP100:witness',
        '@context': {
          witnessAlgorithm: 'CIP100:witnessAlgorithm',
          publicKey: 'CIP100:publicKey',
          signature: 'CIP100:signature',
        },
      },
    },
  },
} as const;

/** Document `@context` including `@language: "en-us"`, matching `CIP-0185/examples/update.jsonld`. */
export const CIP185_DOCUMENT_CONTEXT = {
  '@language': 'en-us',
  ...CIP185_COMMON_CONTEXT,
} as const;

const CIP100_COMMON_CONTEXT = {
  hashAlgorithm:
    'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#hashAlgorithm',
  body: {
    '@id': 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#body',
    '@context': {
      references: {
        '@id':
          'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#references',
        '@container': '@set',
        '@context': {
          governanceMetadata:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#GovernanceMetadataReference',
          other:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#OtherReference',
          label:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#reference-label',
          uri: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#reference-uri',
        },
      },
      comment: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#comment',
      externalUpdates: {
        '@id':
          'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#externalUpdates',
        '@context': {
          title:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#update-title',
          uri: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#update-uri',
        },
      },
    },
  },
  authors: {
    '@id': 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#authors',
    '@container': '@set',
    '@context': {
      did: '@id',
      name: 'http://xmlns.com/foaf/0.1/name',
      witness: {
        '@id': 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#witness',
        '@context': {
          witnessAlgorithm:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#witnessAlgorithm',
          publicKey:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#publicKey',
          signature:
            'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#signature',
        },
      },
    },
  },
} as const;

const CIP108_COMMON_CONTEXT = {
  CIP100: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#',
  CIP108: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0108/README.md#',
  hashAlgorithm: 'CIP100:hashAlgorithm',
  body: {
    '@id': 'CIP108:body',
    '@context': {
      references: {
        '@id': 'CIP108:references',
        '@container': '@set',
        '@context': {
          GovernanceMetadata: 'CIP100:GovernanceMetadataReference',
          Other: 'CIP100:OtherReference',
          label: 'CIP100:reference-label',
          uri: 'CIP100:reference-uri',
          referenceHash: {
            '@id': 'CIP108:referenceHash',
            '@context': {
              hashDigest: 'CIP108:hashDigest',
              hashAlgorithm: 'CIP100:hashAlgorithm',
            },
          },
        },
      },
      title: 'CIP108:title',
      abstract: 'CIP108:abstract',
      motivation: 'CIP108:motivation',
      rationale: 'CIP108:rationale',
    },
  },
  authors: {
    '@id': 'CIP100:authors',
    '@container': '@set',
    '@context': {
      did: '@id',
      name: 'http://xmlns.com/foaf/0.1/name',
      witness: {
        '@id': 'CIP100:witness',
        '@context': {
          witnessAlgorithm: 'CIP100:witnessAlgorithm',
          publicKey: 'CIP100:publicKey',
          signature: 'CIP100:signature',
        },
      },
    },
  },
} as const;

const CIP169_COMMON_CONTEXT = {
  '@language': 'en',
  CIP100: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#',
  CIP116: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0116/README.md#',
  CIP169: 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0169/README.md#',
  hashAlgorithm: 'CIP100:hashAlgorithm',
  body: {
    '@id': 'CIP100:body',
    '@context': {
      references: {
        '@id': 'CIP100:references',
        '@container': '@set',
        '@context': {
          GovernanceMetadata: 'CIP100:GovernanceMetadataReference',
          Other: 'CIP100:OtherReference',
          label: 'CIP100:reference-label',
          uri: 'CIP100:reference-uri',
        },
      },
      comment: 'CIP100:comment',
      externalUpdates: {
        '@id': 'CIP100:externalUpdates',
        '@context': { title: 'CIP100:update-title', uri: 'CIP100:update-uri' },
      },
      onChain: {
        '@id': 'CIP169:onChain',
        '@context': {
          '@vocab': 'https://github.com/cardano-foundation/CIPs/blob/master/CIP-0116/README.md#',
          deposit: 'CIP116:deposit',
          reward_account: 'CIP116:reward_account',
          coin: 'CIP116:coin',
          tag: 'CIP116:tag',
          policy_hash: 'CIP116:policy_hash',
          drep_credential: {
            '@id': 'CIP116:drep_credential',
            '@context': { tag: 'CIP116:tag', value: 'CIP116:credential_value' },
          },
          committee_cold_credential: {
            '@id': 'CIP116:committee_cold_credential',
            '@context': { tag: 'CIP116:tag', value: 'CIP116:credential_value' },
          },
          gov_action: {
            '@id': 'CIP116:gov_action',
            '@context': {
              tag: 'CIP116:tag',
              gov_action_id: {
                '@id': 'CIP116:gov_action_id',
                '@context': {
                  transaction_id: 'CIP116:transaction_id',
                  gov_action_index: 'CIP116:gov_action_index',
                },
              },
              protocol_version: {
                '@id': 'CIP116:protocol_version',
                '@context': { major: 'CIP116:major', minor: 'CIP116:minor' },
              },
              rewards: {
                '@id': 'CIP116:rewards',
                '@container': '@set',
                '@context': { key: 'CIP116:reward_account', value: 'CIP116:coin' },
              },
              members_to_remove: {
                '@id': 'CIP116:members_to_remove',
                '@container': '@set',
                '@context': { tag: 'CIP116:tag', value: 'CIP116:credential_value' },
              },
              committee: {
                '@id': 'CIP116:committee',
                '@container': '@set',
                '@context': {
                  key: {
                    '@id': 'CIP116:committee_cold_credential',
                    '@context': { tag: 'CIP116:tag', value: 'CIP116:credential_value' },
                  },
                  value: 'CIP116:epoch',
                },
              },
              signature_threshold: {
                '@id': 'CIP116:signature_threshold',
                '@context': { numerator: 'CIP116:numerator', denominator: 'CIP116:denominator' },
              },
              constitution: {
                '@id': 'CIP116:constitution',
                '@context': {
                  anchor: {
                    '@id': 'CIP116:anchor',
                    '@context': { url: 'CIP116:url', data_hash: 'CIP116:data_hash' },
                  },
                  script_hash: 'CIP116:script_hash',
                },
              },
            },
          },
          key: {
            '@id': 'CIP116:voter',
            '@context': {
              tag: 'CIP116:tag',
              credential: {
                '@id': 'CIP116:credential',
                '@context': { tag: 'CIP116:tag', value: 'CIP116:credential_value' },
              },
              pubkey_hash: 'CIP116:pubkey_hash',
            },
          },
          value: {
            '@id': 'CIP116:voting_procedures_value',
            '@container': '@set',
            '@context': {
              key: {
                '@id': 'CIP116:gov_action_id',
                '@context': {
                  transaction_id: 'CIP116:transaction_id',
                  gov_action_index: 'CIP116:gov_action_index',
                },
              },
              value: { '@id': 'CIP116:voting_procedure', '@context': { vote: 'CIP116:vote' } },
            },
          },
        },
      },
    },
  },
  authors: {
    '@id': 'CIP100:authors',
    '@container': '@set',
    '@context': {
      did: '@id',
      name: 'http://xmlns.com/foaf/0.1/name',
      witness: {
        '@id': 'CIP100:witness',
        '@context': {
          witnessAlgorithm: 'CIP100:witnessAlgorithm',
          publicKey: 'CIP100:publicKey',
          signature: 'CIP100:signature',
        },
      },
    },
  },
} as const;

function cipContextUrls(cipDir: string, fileName: string): string[] {
  return [
    `https://github.com/cardano-foundation/CIPs/blob/master/${cipDir}/${fileName}`,
    `https://github.com/cardano-foundation/CIPs/blob/master/${cipDir}/${fileName}?raw=true`,
    `https://github.com/cardano-foundation/CIPs/raw/master/${cipDir}/${fileName}`,
    `https://raw.githubusercontent.com/cardano-foundation/CIPs/master/${cipDir}/${fileName}`,
    `https://raw.githubusercontent.com/cardano-foundation/CIPs/refs/heads/master/${cipDir}/${fileName}`,
  ];
}

const STATIC_CONTEXTS = new Map<string, Record<string, unknown>>();
for (const u of cipContextUrls('CIP-0100', 'cip-0100.common.jsonld')) {
  STATIC_CONTEXTS.set(u, CIP100_COMMON_CONTEXT as unknown as Record<string, unknown>);
}
for (const u of cipContextUrls('CIP-0108', 'cip-0108.common.jsonld')) {
  STATIC_CONTEXTS.set(u, CIP108_COMMON_CONTEXT as unknown as Record<string, unknown>);
}
for (const u of cipContextUrls('CIP-0169', 'cip-0169.common.jsonld')) {
  STATIC_CONTEXTS.set(u, CIP169_COMMON_CONTEXT as unknown as Record<string, unknown>);
}
for (const u of cipContextUrls('CIP-0185', 'cip-0185.common.jsonld')) {
  STATIC_CONTEXTS.set(u, { '@context': CIP185_COMMON_CONTEXT } as unknown as Record<
    string,
    unknown
  >);
}

/**
 * Offline JSON-LD document loader for CIP governance metadata contexts.
 * Resolves official CIP-0100/0108/0169/0185 context URLs from bundled static
 * definitions and refuses arbitrary remote fetches (SSRF-safe & workerd-safe).
 */
export async function cipDocumentLoader(url: string): Promise<RemoteDocument> {
  const normalized = url.trim();
  const doc = STATIC_CONTEXTS.get(normalized);
  if (!doc) {
    throw new Error(`cipDocumentLoader: refusing to fetch unbundled remote context "${url}"`);
  }
  const wrapped = '@context' in doc ? doc : { '@context': doc };
  return {
    contextUrl: undefined,
    documentUrl: normalized,
    document: wrapped as unknown as RemoteDocument['document'],
  };
}

/**
 * URDNA2015 canonicalization of `{ "@context": doc["@context"], body: doc.body }`
 * per CIP-0100/0108/0185. Defaults to `safe: false` for verification so
 * documents with unmapped fields (such as `[cip-0185, cip-0100]` context arrays)
 * still produce the exact canonical hash that was signed, while `detectUnmappedBodyFields`
 * flags the uncovered fields. Pass `safe: true` when preparing/signing new documents.
 */
export async function canonicalizeCip100Body(
  doc: Record<string, unknown>,
  opts: { safe?: boolean } = {},
): Promise<{ canonicalNQuads: string; bodyHashHex: string }> {
  const input = { '@context': doc['@context'], body: doc.body } as unknown as JsonLdDocument;
  const canonicalNQuads = await canonize(input, {
    algorithm: 'URDNA2015',
    format: 'application/n-quads',
    documentLoader: cipDocumentLoader,
    safe: opts.safe ?? false,
  });
  const bodyHashHex = bytesToHex(blake2b256(TEXT_ENCODER.encode(canonicalNQuads)));
  return { canonicalNQuads, bodyHashHex };
}

/**
 * Checks whether `doc["@context"]` is an array (forbidden for CIP-0185 + CIP-0100)
 * and detects any properties in `doc.body` that do not expand under `@context`
 * (and therefore are not covered by author signatures).
 */
export async function detectUnmappedBodyFields(
  doc: Record<string, unknown>,
): Promise<{ contextIsArray: boolean; unmappedFields: string[] }> {
  const ctx = doc['@context'];
  const contextIsArray = Array.isArray(ctx);
  if (!isRecord(doc.body)) {
    return { contextIsArray, unmappedFields: [] };
  }

  const fullDoc = { '@context': ctx, body: doc.body } as unknown as JsonLdDocument;
  try {
    await expand(fullDoc, { documentLoader: cipDocumentLoader, safe: true });
    return { contextIsArray, unmappedFields: [] };
  } catch {
    // Identify every top-level body property (excluding JSON-LD keywords) that
    // fails safe-mode expansion so warnings name the exact uncovered fields.
    const unmapped = new Set<string>();
    for (const [key, val] of Object.entries(doc.body)) {
      if (key.startsWith('@') || val === undefined) continue;
      const single = { '@context': ctx, body: { [key]: val } } as unknown as JsonLdDocument;
      try {
        await expand(single, { documentLoader: cipDocumentLoader, safe: true });
      } catch {
        unmapped.add(key);
      }
    }
    return { contextIsArray, unmappedFields: [...unmapped].sort() };
  }
}

export interface Cip185BodyInput {
  governanceActionId: string;
  updateType: string;
  sequenceNumber: number;
  supersedes?: number;
  updateContext: string;
  bindingStatements?: AddendumBindingStatement[];
  references?: AddendumReference[];
  comment?: string;
}

export interface Cip185AuthorEntry {
  name?: string;
  witness: {
    witnessAlgorithm: 'CIP-0008' | 'ed25519';
    publicKey: string;
    signature: string;
  };
}

/**
 * Builds deterministic CIP-0185 JSON-LD bytes with fixed key order and computes
 * its blake2b-256 `dataHash`.
 */
export function buildAddendumDocument(input: {
  body: Cip185BodyInput;
  authors: Cip185AuthorEntry[];
}): { docJson: string; dataHash: string } {
  const bodyObj: Record<string, unknown> = {
    governanceActionId: input.body.governanceActionId,
    updateType: input.body.updateType,
    sequenceNumber: input.body.sequenceNumber,
  };
  if (input.body.supersedes !== undefined) {
    bodyObj.supersedes = input.body.supersedes;
  }
  bodyObj.updateContext = input.body.updateContext;
  if (input.body.bindingStatements && input.body.bindingStatements.length > 0) {
    bodyObj.bindingStatements = input.body.bindingStatements.map(bs => {
      const entry: Record<string, string> = { field: bs.field };
      if (bs.originalText !== undefined && bs.originalText !== '')
        entry.originalText = bs.originalText;
      entry.revisedText = bs.revisedText;
      if (bs.rationale !== undefined && bs.rationale !== '') entry.rationale = bs.rationale;
      return entry;
    });
  }
  if (input.body.references && input.body.references.length > 0) {
    bodyObj.references = input.body.references.map(r => ({
      '@type': r['@type'] ?? 'Other',
      label: r.label,
      uri: r.uri,
      ...(r.referenceHash
        ? {
            referenceHash: {
              hashDigest: r.referenceHash.hashDigest,
              hashAlgorithm: r.referenceHash.hashAlgorithm,
            },
          }
        : {}),
    }));
  }
  if (input.body.comment !== undefined && input.body.comment !== '') {
    bodyObj.comment = input.body.comment;
  }

  const doc = {
    '@context': CIP185_DOCUMENT_CONTEXT,
    '@type': CIP185_DOC_TYPE,
    hashAlgorithm: 'blake2b-256',
    body: bodyObj,
    authors: input.authors.map(a => ({
      ...(a.name ? { name: a.name } : {}),
      witness: {
        witnessAlgorithm: a.witness.witnessAlgorithm,
        publicKey: a.witness.publicKey,
        signature: a.witness.signature,
      },
    })),
  };

  const docJson = JSON.stringify(doc, null, 2);
  const dataHash = bytesToHex(blake2b256(TEXT_ENCODER.encode(docJson)));
  return { docJson, dataHash };
}
