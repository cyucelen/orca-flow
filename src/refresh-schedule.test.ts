// src/refresh-schedule.ts: one refresh at a time, a burst folded into one more, a debounce that still fires under a
// steady stream, and a rarely-changing read kept between refreshes. Fake clock; no Orca.
import { assert, test } from 'orca/testing'
import { cachedRead, refreshScheduler, type Timers } from './refresh-schedule.ts'

/** A manual clock: `advance(ms)` runs every timer due by then, in order. */
function clock() {
  let now = 0
  let id = 0
  const due = new Map<number, { at: number; fn: () => void }>()
  const timers: Timers = {
    now: () => now,
    set: (fn, ms) => { due.set(++id, { at: now + ms, fn }); return id },
    clear: (h) => { due.delete(h as number) }
  }
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      due.delete(next[0])
      now = next[1].at
      next[1].fn()
      await settle()
    }
    now = end
    await settle()
  }
  return { timers, advance }
}
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

/** A refresh that finishes when `finish()` is called; records starts and the most at once. */
function fakeRefresh() {
  let n = 0
  let inFlight = 0
  let peak = 0
  const pending: (() => void)[] = []
  const run = () => {
    const mine = ++n
    inFlight++
    peak = Math.max(peak, inFlight)
    return new Promise<number>((resolve) => pending.push(() => { inFlight--; resolve(mine) }))
  }
  return { run, starts: () => n, peak: () => peak, finish: async () => { pending.shift()?.(); await settle() }, open: () => pending.length }
}

test('now(): one refresh at a time; any number asked meanwhile share exactly one more, which starts after the first ends', async () => {
  const f = fakeRefresh()
  const s = refreshScheduler(f.run)
  const first = s.now()
  await settle()
  assert.equal(f.starts(), 1)
  const asked = [s.now(), s.now(), s.now()]
  await settle()
  assert.equal(f.starts(), 1, 'nothing starts while one runs')
  await f.finish()
  assert.equal(await first, 1)
  assert.equal(f.starts(), 2, 'exactly one more')
  await f.finish()
  assert.deepEqual(await Promise.all(asked), [2, 2, 2], 'each caller gets the refresh that started after its call')
  assert.equal(f.peak(), 1)
  assert.equal(f.starts(), 2)
})

test('now(): a failed refresh rejects its callers, and the queued one still runs', async () => {
  let n = 0
  const s = refreshScheduler(async () => { n++; if (n === 1) throw new Error('ps failed'); return n })
  const a = s.now()
  const b = s.now()
  await assert.rejects(a, /ps failed/)
  assert.equal(await b, 2)
})

test('soon(): waits for a 300 ms pause, but a steady stream still refreshes at most a second after its first call', async () => {
  const c = clock()
  const f = fakeRefresh()
  const s = refreshScheduler(f.run, { timers: c.timers })
  // A pause: one refresh 300 ms after the last call.
  s.soon(); await c.advance(100); s.soon(); await c.advance(299)
  assert.equal(f.starts(), 0)
  await c.advance(1)
  assert.equal(f.starts(), 1)
  await f.finish()
  // 20 calls 100 ms apart (faster than 300 ms): the old sliding debounce never fired until the stream ended.
  for (let i = 0; i < 20; i++) { s.soon(); await c.advance(100); if (f.open()) await f.finish() }
  await c.advance(1000)
  if (f.open()) await f.finish()
  assert.equal(f.starts() - 1, 2, 'one at 1 s, one at 2 s; none left after')
  assert.equal(f.peak(), 1)
})

test('soon(): a refresh that starts meanwhile covers the pending timer; dispose() stops it', async () => {
  const c = clock()
  const f = fakeRefresh()
  const s = refreshScheduler(f.run, { timers: c.timers })
  s.soon()
  void s.now()
  await settle()
  await f.finish()
  await c.advance(2000)
  assert.equal(f.starts(), 1, 'the now() refresh started after the soon(): no second one')
  s.soon()
  s.dispose()
  await c.advance(2000)
  assert.equal(f.starts(), 1)
  s.soon()
  await c.advance(2000)
  assert.equal(f.starts(), 1, 'soon() after dispose does nothing')
})

test('soon() while a refresh runs: one more after it, never two at once', async () => {
  const c = clock()
  const f = fakeRefresh()
  const s = refreshScheduler(f.run, { timers: c.timers })
  void s.now()
  await settle()
  s.soon(); await c.advance(300)
  s.soon(); await c.advance(300)
  assert.equal(f.starts(), 1)
  await f.finish()
  assert.equal(f.starts(), 2, 'the queued one runs once the first ends')
  await f.finish()
  await c.advance(2000)
  assert.equal(f.starts(), 2)
  assert.equal(f.peak(), 1)
})

test('cachedRead: read once, kept for the TTL, read again after it or after invalidate(); a failed read keeps the last good value', async () => {
  let now = 0
  let reads = 0
  let answer: string[] | null = ['claude']
  const r = cachedRead(async () => { reads++; return answer }, 5 * 60_000, () => now)
  assert.deepEqual(await Promise.all([r.get(), r.get()]), [['claude'], ['claude']])
  assert.equal(reads, 1, 'two at once share one read')
  now += 60_000
  assert.deepEqual(await r.get(), ['claude'])
  assert.equal(reads, 1)
  r.invalidate()
  answer = ['claude', 'codex']
  assert.deepEqual(await r.get(), ['claude', 'codex'])
  assert.equal(reads, 2)
  now += 5 * 60_000
  answer = null
  assert.deepEqual(await r.get(), ['claude', 'codex'], 'a failed read keeps the last good value')
  assert.equal(reads, 3)
  await r.get()
  assert.equal(reads, 4, 'and is tried again next time')
})

test('cachedRead: nothing read yet and the read fails: null, then read again', async () => {
  let reads = 0
  const r = cachedRead(async () => { reads++; if (reads === 1) throw new Error('not ready'); return ['claude'] }, 60_000)
  assert.equal(await r.get(), null)
  assert.deepEqual(await r.get(), ['claude'])
  assert.equal(reads, 2)
})
