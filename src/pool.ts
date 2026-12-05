/**
 * Runs `fn` over `items` with at most `limit` calls in flight, and returns the results in the order of `items` (not
 * the order they finished in), so a caller that applies them one after another sees exactly what a serial loop saw.
 * Each `orca` CLI read is a process on a busy machine: the limit keeps how many run at once bounded.
 * A rejection rejects the whole map, as the first failing `await` of a serial loop would; callers that tolerate a
 * failed read catch inside `fn`.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return out
}
