// When the worker reads Orca again (src/worker.ts activate): one full refresh at a time, a burst of requests folded into
// one more, and reads that rarely change kept between refreshes. Pure but for timers; no Orca call of its own.

export type Timers = { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
const realTimers: Timers = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export type RefreshScheduler<T> = {
  /**
   * A refresh that starts after this call: the one starting now when none runs, else the single one queued after the
   * running one (however many ask meanwhile). Never two at once.
   */
  now(): Promise<T>
  /**
   * A refresh soon: `waitMs` after the last call, but no later than `maxWaitMs` after the first call of a burst, so a
   * steady stream of calls still refreshes. A refresh that starts meanwhile (from `now()`) covers it.
   */
  soon(): void
  /** No more `soon()` timers; refreshes already asked for with `now()` still run. */
  dispose(): void
}

export function refreshScheduler<T>(
  run: () => Promise<T>,
  opts: { waitMs?: number; maxWaitMs?: number; timers?: Timers; onError?: (e: unknown) => void } = {}
): RefreshScheduler<T> {
  const waitMs = opts.waitMs ?? 300
  const maxWaitMs = opts.maxWaitMs ?? 1000
  const t = opts.timers ?? realTimers
  let timer: unknown = null
  let burstFrom = 0
  let running = false
  let disposed = false
  // Callers waiting for the next refresh to start: one run serves all of them.
  let waiting: { resolve: (v: T) => void; reject: (e: unknown) => void }[] = []
  const cancel = () => {
    if (timer !== null) t.clear(timer)
    timer = null
  }
  const loop = async () => {
    running = true
    try {
      while (waiting.length) {
        const batch = waiting
        waiting = []
        // This run reads after every request so far: a pending soon() would add nothing.
        cancel()
        try {
          const value = await run()
          for (const w of batch) w.resolve(value)
        } catch (e) {
          for (const w of batch) w.reject(e)
        }
      }
    } finally {
      running = false
    }
  }
  const now = () => new Promise<T>((resolve, reject) => {
    waiting.push({ resolve, reject })
    if (!running) void loop()
  })
  const soon = () => {
    if (disposed) return
    const at = t.now()
    if (timer === null) burstFrom = at
    else t.clear(timer)
    timer = t.set(() => {
      timer = null
      now().catch((e) => opts.onError?.(e))
    }, Math.max(0, Math.min(waitMs, burstFrom + maxWaitMs - at)))
  }
  return { now, soon, dispose: () => { disposed = true; cancel() } }
}

export type CachedRead<T> = {
  /** The last good value while it is younger than `ttlMs`; else a read (one at a time). A failed read (null) keeps the last good value and is tried again next time. */
  get(): Promise<T | null>
  /** The next get() reads again. */
  invalidate(): void
}

/** A read whose answer rarely changes (`orca agent installed`): read once, then at most every `ttlMs`. */
export function cachedRead<T>(read: () => Promise<T | null>, ttlMs: number, now: () => number = Date.now): CachedRead<T> {
  let value: T | null = null
  let at: number | null = null
  let reading: Promise<T | null> | null = null
  let generation = 0
  return {
    get() {
      if (at !== null && now() - at < ttlMs) return Promise.resolve(value)
      if (reading) return reading
      const mine = generation
      const p: Promise<T | null> = read()
        .catch(() => null)
        .then((v) => {
          if (v !== null) {
            value = v
            // An invalidate() during the read: keep the answer, but read again next time.
            if (mine === generation) at = now()
          }
          return v ?? value
        })
        .finally(() => { if (reading === p) reading = null })
      reading = p
      return p
    },
    invalidate() {
      generation++
      at = null
      reading = null
    }
  }
}
