// Seeded random numbers for the simulation (mulberry32).
// The sim never calls Math.random, so a run can be replayed exactly.
export function createRng(seed = 1) {
  let s = seed >>> 0;
  return {
    get state() { return s; },
    next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    range(a, b) { return a + (b - a) * this.next(); }
  };
}
