/** Tiny deterministic seeded RNG (mulberry32). Pure and DOM-free. */

export function hashSeed(seed: number): number {
  let t = seed >>> 0;
  if (t === 0) t = 0x6d2b79f5;
  return t;
}

export function createRng(seed: number): () => number {
  let t = hashSeed(seed);
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function nextRngState(state: number): { value: number; next: number } {
  let t = (state + 0x6d2b79f5) >>> 0;
  let r = Math.imul(t ^ (t >>> 15), t | 1);
  r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
  const value = ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  return { value, next: t };
}
