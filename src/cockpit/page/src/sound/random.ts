/**
 * The seeded random generator of .NET (`new System.Random(seed)`), ported so the synthesised sounds get the same noise
 * and the same phases as the cockpit's Synth.cs. This is Knuth's subtractive generator as .NET implements it for seeds.
 */
const MBIG = 2147483647;
const MSEED = 161803398;

export class DotNetRandom {
  private readonly seedArray = new Array<number>(56).fill(0);
  private inext = 0;
  private inextp = 21;

  constructor(seed: number) {
    const subtraction = seed === -2147483648 ? MBIG : Math.abs(seed | 0);
    let mj = MSEED - subtraction;
    this.seedArray[55] = mj;
    let mk = 1;
    let ii = 0;
    for (let i = 1; i < 55; i++) {
      ii += 21;
      if (ii >= 55) ii -= 55;
      this.seedArray[ii] = mk;
      mk = mj - mk;
      if (mk < 0) mk += MBIG;
      mj = this.seedArray[ii];
    }
    for (let k = 1; k < 5; k++) {
      for (let i = 1; i < 56; i++) {
        let n = i + 30;
        if (n >= 55) n -= 55;
        let v = this.seedArray[i] - this.seedArray[1 + n];
        if (v < 0) v += MBIG;
        this.seedArray[i] = v;
      }
    }
  }

  private internalSample(): number {
    let a = this.inext + 1;
    if (a >= 56) a = 1;
    let b = this.inextp + 1;
    if (b >= 56) b = 1;
    let r = this.seedArray[a] - this.seedArray[b];
    if (r === MBIG) r--;
    if (r < 0) r += MBIG;
    this.seedArray[a] = r;
    this.inext = a;
    this.inextp = b;
    return r;
  }

  /** A double in [0, 1), like `Random.NextDouble()`. */
  nextDouble(): number {
    return this.internalSample() * (1.0 / MBIG);
  }
}
