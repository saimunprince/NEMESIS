// The Controls panel has no sample data in Acts.cs: OpenReview() only sets Sounds = _s.Names, which the registry's
// factory already reads from KindContext.sounds(). Passing these props is optional.
export function demoReview(sounds: string[] = []): { Sounds?: string[] } {
  return sounds.length ? { Sounds: sounds } : {};
}
