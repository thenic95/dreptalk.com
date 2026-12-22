// Preview is confined to this opt-in evaluation harness. The site, wallet
// connection and independent recovery program only accept Preprod bundles.
import { strict as assert } from 'node:assert';
import { z } from 'zod';
import { buildAt, paramsSchema } from '../../src/lib/cosponsor/builder.ts';
import {
  RESERVE,
  minimumPledge,
  digest,
  HASH,
  instantiate,
  snapshotSchema,
  utf8,
} from '../../src/lib/cosponsor/campaign.ts';
import { runExamples } from './synthetic-evaluation.mjs';

const endpoint = 'https://preview.koios.rest/api/v1';
// https://book.world.dev.cardano.org/environments/preview/shelley-genesis.json
const genesis = {
  networkid: 'Testnet',
  networkmagic: '2',
  systemstart: 1666656000,
  epochlength: '86400',
  slotlength: '1',
};
const epochStart = e => e * Number(genesis.epochlength);
const milliseconds = slot => (genesis.systemstart + slot) * 1000;

async function api(path, body) {
  assert(
    body
      ? path === 'ogmios' && body.method === 'evaluateTransaction'
      : ['genesis', 'tip', 'epoch_params?limit=1'].includes(path),
  );
  const res = await fetch(`${endpoint}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert(res.ok, `Preview Koios ${path} returned ${res.status}`);
  return res.json();
}
async function readHead() {
  const [configuration, tips, epochs] = await Promise.all([
    api('genesis'),
    api('tip'),
    api('epoch_params?limit=1'),
  ]);
  assert.equal(configuration.length, 1);
  for (const [k, v] of Object.entries(genesis))
    assert.equal(configuration[0][k], v, `Unexpected Preview genesis ${k}`);
  const positive = z.number().int().positive();
  const [tip] = z
    .array(
      z.object({
        abs_slot: positive,
        epoch_no: positive,
        hash: z.string().regex(HASH),
        block_height: positive,
        block_time: positive,
      }),
    )
    .length(1)
    .parse(tips);
  const [params] = z.array(paramsSchema).length(1).parse(epochs);
  assert.equal(tip.block_time * 1000, milliseconds(tip.abs_slot));
  const age = Date.now() - milliseconds(tip.abs_slot);
  assert(age >= -30000 && age <= 180000, 'Preview tip is stale.');
  return { tip, params, slot: tip.abs_slot };
}
function makeCampaign(p, seed, draft, anchorUrl, metadata, cutoffSlot) {
  const s = {
    version: '0.2.0',
    network: 'preview',
    magic: 2,
    action: 'InfoAction',
    draft,
    seed,
    anchorUrl,
    anchorHash: digest(utf8(metadata)),
    epoch: p.epoch_no,
    lifetime: p.gov_action_lifetime,
    cutoffSlot,
    cutoffMs: milliseconds(cutoffSlot),
    earliestReturnMs: milliseconds(epochStart(p.epoch_no + p.gov_action_lifetime + 2)),
    target: p.gov_action_deposit,
    reserve: String(RESERVE),
    minimum: String(minimumPledge(p.gov_action_deposit)),
  };
  assert(cutoffSlot > epochStart(s.epoch) && cutoffSlot <= epochStart(s.epoch + 1));
  assert.equal(
    snapshotSchema.safeParse(s).success,
    false,
    'The Preprod pilot must reject Preview snapshots.',
  );
  return instantiate(s);
}
await runExamples({
  network: 'Preview',
  endpoint,
  api,
  readHead,
  epochStart,
  makeCampaign,
  build: (c, ctx, w, action) => buildAt(c, ctx, w, action, milliseconds(ctx.slot)),
  details: ({ s }) => ({
    network: s.network,
    magic: s.magic,
    epochLengthSeconds: Number(genesis.epochlength),
    lifetimeEpochs: s.lifetime,
    depositLovelace: s.target,
    earliestCollectionUTC: new Date(s.earliestReturnMs).toISOString(),
  }),
});
