/** Bytes a second over the last few seconds, as the computer's screen counts it, so both show the same. */
export class Speed {
  private static readonly SPAN = 8;
  private samples: { at: number; bytes: number }[] = [];

  /** `at` in seconds since the start, `bytes` sent until then. 0 until there is enough to go by. */
  add(at: number, bytes: number): number {
    this.samples.push({ at, bytes });
    while (this.samples.length > 2 && at - this.samples[1].at >= Speed.SPAN) this.samples.shift();
    const first = this.samples[0];
    return at - first.at >= 1 ? Math.max(0, (bytes - first.bytes) / (at - first.at)) : 0;
  }
}
