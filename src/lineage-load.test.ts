// Loading the coordinator lineage from Orca's CLI (src/coordinators.ts loadLineage): every page of a run's workers,
// a few runs at a time with results applied in run-list order, and the closed coordinator terminals' folders kept in
// a file so a cold start does not ask again. Its own file: the closed-terminal and quiet-run caches are module-wide.
import { assert, test } from 'orca/testing'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assignCoordinators, lineageFiles, LINEAGE_CONCURRENCY, loadLineage, readTerminalDirs, resetLineageCache } from './coordinators.ts'
import { mapLimit } from './pool.ts'
import type { WorkspaceRow } from './protocol.ts'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A fake `orca` CLI: `answer` per call, each after `delay(args)` ms; records calls and the most in flight at once. */
function fakeCli(answer: (args: string[]) => any, delay: (args: string[]) => number = () => 1) {
  const calls: string[][] = []
  let inFlight = 0
  let peak = 0
  const run = async (args: string[]) => {
    calls.push(args)
    inFlight++
    peak = Math.max(peak, inFlight)
    try {
      await tick(delay(args))
      const out = answer(args)
      if (out instanceof Error) throw out
      return out
    } finally { inFlight-- }
  }
  return { run: run as never, calls, peak: () => peak }
}

/** Runs `fn` with the closed-terminal folders kept in a temp file and the caches fresh, as a new worker. */
async function withCache(fn: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lineage-'))
  const saved = { ...lineageFiles }
  lineageFiles.terminalDirs = join(dir, 'terminal-dirs.json')
  resetLineageCache()
  try { await fn(lineageFiles.terminalDirs) } finally {
    resetLineageCache()
    Object.assign(lineageFiles, saved)
    rmSync(dir, { recursive: true, force: true })
  }
}

const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)

test('mapLimit keeps the input order and never runs more than its limit at once', async () => {
  let inFlight = 0
  let peak = 0
  const out = await mapLimit([50, 10, 40, 5, 30, 1, 20], 3, async (ms, i) => { inFlight++; peak = Math.max(peak, inFlight); await tick(ms); inFlight--; return `${i}:${ms}` })
  assert.deepEqual(out, ['0:50', '1:10', '2:40', '3:5', '4:30', '5:1', '6:20'])
  assert.equal(peak, 3)
  assert.deepEqual(await mapLimit([], 4, async () => 1), [])
})

test('a long run: the lead it started first, on the second page of its workers, keeps its coordinator', async () => withCache(async () => {
  // Orca lists 100 workers a page, newest first: the run's first (still open) lead is on page 2.
  const newer = Array.from({ length: 100 }, (_, i) => ({ terminal: `term-old-${i}`, state: 'succeeded', terminalState: 'released', taskId: `task_${i}`, dispatchId: `ctx_${i}` }))
  const cli = fakeCli((args) => {
    if (args[1] === 'list') return { terminals: [{ handle: 'term-coord', tabId: 'c', leafId: '1' }, { handle: 'term-lead', tabId: 'l', leafId: '1' }] }
    if (args[1] === 'run-list') return { runs: [{ id: 'run_long', coordinator_handle: 'term-coord' }] }
    if (args[1] === 'worker-list') return flag(args, '--cursor') === 'page-2'
      ? { workers: [{ terminal: 'term-lead', state: 'running', terminalState: 'active', taskId: 'task_lead', dispatchId: 'ctx_lead' }], page: { hasMore: false, nextCursor: null } }
      : { workers: newer, page: { hasMore: true, nextCursor: 'page-2' } }
    return new Error(`unexpected ${args.join(' ')}`)
  })
  const lineage = await loadLineage(cli.run, 1_000_000, true)
  assert.equal(lineage.dispatcherOf.get('l:1'), 'term-coord')
  assert.equal(lineage.dispatchIdOf?.get('l:1'), 'ctx_lead')
  assert.deepEqual(cli.calls.filter((c) => c[1] === 'worker-list').map((c) => flag(c, '--cursor') ?? null), [null, 'page-2'])
  const [row] = assignCoordinators([{ id: 'w', name: 'w', repo: 'r', path: '/w', branch: 'b', agents: [{ paneKey: 'l:1', parentPane: null, orcaSession: null }] } as unknown as WorkspaceRow],
    [{ key: 'alpha', name: 'alpha', repos: [], about: '', dir: '/c/alpha', workspaceId: null, sessions: { version: 1, current: 'm', members: [{ id: 'm', workspaceId: 'x', paneKey: 'c:1', orcaSession: null, agentType: null, title: 'alpha', terminals: ['term-coord'] }] } }], lineage)
  assert.equal(row.agents[0].coordinator, 'alpha')
}))

test('runs are read four at a time, and applied in run-list order whatever order their reads finish in', async () => withCache(async () => {
  // Eight runs; the earlier a run is listed, the slower its read. One pane appears in two runs: settled in the
  // first, open (a follow-up) in the third. Serially the open dispatch wins and the last run that lists it dispatches it.
  const runs = Array.from({ length: 8 }, (_, i) => ({ id: `run_${i}`, coordinator_handle: `term-c${i}` }))
  const workersOf = (id: string) => {
    const i = Number(id.split('_')[1])
    const own = [{ terminal: `term-w${i}`, state: 'running', terminalState: 'active', taskId: `task_${i}`, dispatchId: `ctx_${i}` }]
    if (i === 0) own.push({ terminal: 'term-shared', state: 'succeeded', terminalState: 'retained', taskId: 'task_s0', dispatchId: 'ctx_s0' })
    if (i === 2) own.push({ terminal: 'term-shared', state: 'running', terminalState: 'active', taskId: 'task_s2', dispatchId: 'ctx_s2' })
    if (i === 5) own.push({ terminal: 'term-shared', state: 'succeeded', terminalState: 'retained', taskId: 'task_s5', dispatchId: 'ctx_s5' })
    return own
  }
  const terminals = [...runs.map((r, i) => ({ handle: r.coordinator_handle, tabId: 'c', leafId: `${i}` })), ...runs.map((_, i) => ({ handle: `term-w${i}`, tabId: 'w', leafId: `${i}` })), { handle: 'term-shared', tabId: 's', leafId: '1' }]
  const cli = fakeCli((args) => {
    if (args[1] === 'list') return { terminals }
    if (args[1] === 'run-list') return { runs }
    if (args[1] === 'worker-list') return { workers: workersOf(flag(args, '--run')!), page: { hasMore: false } }
    return new Error(`unexpected ${args.join(' ')}`)
  }, (args) => (args[1] === 'worker-list' ? 40 - 4 * Number(flag(args, '--run')!.split('_')[1]) : 1))
  const lineage = await loadLineage(cli.run, 1_000_000, true)
  assert.ok(cli.peak() <= LINEAGE_CONCURRENCY, `at most ${LINEAGE_CONCURRENCY} at once (saw ${cli.peak()})`)
  assert.equal(cli.peak(), LINEAGE_CONCURRENCY)
  for (let i = 0; i < 8; i++) assert.equal(lineage.dispatcherOf.get(`w:${i}`), `term-c${i}`)
  // As a serial pass: the open dispatch (run 2) holds the pane's dispatch; run 5, listed last, names its dispatcher.
  assert.equal(lineage.dispatchOf?.get('s:1'), 'open')
  assert.equal(lineage.dispatchIdOf?.get('s:1'), 'ctx_s2')
  assert.equal(lineage.attemptOf?.get('s:1')?.runId, 'run_2')
  assert.equal(lineage.dispatcherOf.get('s:1'), 'term-c5')
  assert.deepEqual(lineage.runs?.map((r) => r.id), runs.map((r) => r.id))
}))

test('a closed coordinator terminal’s folder is asked once and kept for the next start; a missing or bad file only costs the reads', async () => withCache(async (file) => {
  // Runs coordinated from terminals that have closed since: Orca knows where two ran, no longer knows one (stale, as
  // Orca answers for a handle from before its restart), and one read fails (a timeout on a busy machine).
  const runs = ['a', 'b', 'stale', 'gone'].map((k) => ({ id: `run_${k}`, coordinator_handle: `term-${k}` }))
  const dirs: Record<string, string | null> = { 'term-a': '/c/alpha', 'term-b': '/c/beta', 'term-gone': null }
  const answer = (args: string[]) => {
    if (args[1] === 'list') return { terminals: [{ handle: 'term-w', tabId: 'w', leafId: '1' }] }
    if (args[1] === 'run-list') return { runs }
    if (args[1] === 'worker-list') return { workers: [{ terminal: 'term-w', state: 'running', terminalState: 'active', taskId: 't', dispatchId: `ctx_${flag(args, '--run')}` }], page: { hasMore: false } }
    if (args[1] === 'show') {
      if (flag(args, '--terminal') === 'term-stale') return Object.assign(new Error('terminal_handle_stale'), { code: 'terminal_handle_stale' })
      const d = dirs[flag(args, '--terminal')!]
      return d ? { terminal: { worktreePath: d } } : new Error('orca terminal show timed out')
    }
    return new Error(`unexpected ${args.join(' ')}`)
  }
  const shows = (cli: ReturnType<typeof fakeCli>) => cli.calls.filter((c) => c[1] === 'show').map((c) => flag(c, '--terminal')).sort()

  // No file yet: each closed terminal is asked, a few at a time; Orca's final answers are saved, the failed read is not.
  const cold = fakeCli(answer)
  const first = await loadLineage(cold.run, 1_000_000, true)
  assert.deepEqual(shows(cold), ['term-a', 'term-b', 'term-gone', 'term-stale'])
  assert.ok(cold.peak() <= LINEAGE_CONCURRENCY)
  assert.deepEqual(Object.fromEntries(first.dirOfTerminal!), { 'term-a': '/c/alpha', 'term-b': '/c/beta' })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'term-a': '/c/alpha', 'term-b': '/c/beta', 'term-stale': null })

  // Same worker, next pass: nothing asked again (the failed one included, as before).
  const warm = fakeCli(answer)
  await loadLineage(warm.run, 1_000_000, true)
  assert.deepEqual(shows(warm), [])

  // A fresh worker: the saved answers are used; only the failed read is asked again.
  resetLineageCache()
  const restarted = fakeCli(answer)
  const again = await loadLineage(restarted.run, 1_000_000, true)
  assert.deepEqual(shows(restarted), ['term-gone'])
  assert.deepEqual(again.dirOfTerminal, first.dirOfTerminal)

  // A bad file is ignored (everything asked again, then saved properly).
  for (const bad of ['not json', '[1,2]', '{"term-a": 7, "": "/x"}']) {
    writeFileSync(file, bad)
    resetLineageCache()
    assert.deepEqual([...readTerminalDirs(file)], [])
    const fresh = fakeCli(answer)
    const out = await loadLineage(fresh.run, 1_000_000, true)
    assert.deepEqual(shows(fresh), ['term-a', 'term-b', 'term-gone', 'term-stale'], bad)
    assert.deepEqual(Object.fromEntries(out.dirOfTerminal!), { 'term-a': '/c/alpha', 'term-b': '/c/beta' })
  }
  // A missing file is as if none was saved.
  rmSync(file)
  resetLineageCache()
  const none = fakeCli(answer)
  await loadLineage(none.run, 1_000_000, true)
  assert.deepEqual(shows(none), ['term-a', 'term-b', 'term-gone', 'term-stale'])
  // What the file holds: Orca's final answers only.
  assert.deepEqual(readTerminalDirs(file), new Map<string, string | null>([['term-a', '/c/alpha'], ['term-b', '/c/beta'], ['term-stale', null]]))
}))
