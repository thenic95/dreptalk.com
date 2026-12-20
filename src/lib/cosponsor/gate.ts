// No mainnet fallback, even if a rehearsal variable is accidentally copied.
export function pilot(network: string | undefined, env: { COSPONSOR_PILOT?: string }) {
  return network === 'preprod' && env.COSPONSOR_PILOT === 'rehearsal';
}
