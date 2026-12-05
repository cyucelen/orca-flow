// A paired-host agent that has just started stays out of the sidebar until its owner is verified (src/worker.ts
// heldRemotePanes), through snapshot() and the real wiring. Its own file: the worker's lineage, first-sighting and
// clock state is module-wide, and a mounted worker of another test file still refreshing would read it too.
import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker.ts'
import { COORDINATOR_FILE } from './coordinators.ts'
import type { RemoteHosts } from './hosts.ts'
import { relabelWorktrees } from '../skills/orca-flow/scripts/hosts.mjs'

const RUN = 'run_a889df472bce'
const ENV = '24505fd1-88f7-4957-b5ce-ed901a84fc7b'
const LEAD_DISPATCH = 'ctx_9f6329b22dba'
const LEAD_HANDLE = 'term_25ca8ab2-dfb9-4268-8eae-65ae23bbd0ed'
const LEAD_PANE = 'ccc816d3-ca7c-44ee-bb0f-ba480615d041:e194801e-0798-45ee-88e3-e51f4b45e698'
const CACA_HOST = { id: `runtime:${ENV}`, name: 'caca' }
const LEAD_KEY = `${CACA_HOST.id}|${LEAD_PANE}`
/** caca's own record of the lead's dispatch, as `worker-list --run … --on … --full` returns it */
const hostRecord = (over: object = {}) => ({ dispatchId: LEAD_DISPATCH, taskId: 'task_101173c65eb1', runId: RUN, workerState: 'succeeded', dispatchStatus: 'completed', agentTerminalHandle: LEAD_HANDLE, terminalState: 'retained', projection: { dispatchId: LEAD_DISPATCH, runId: RUN, parent: null, host: { kind: 'local', id: 'local' } }, ...over })
/** this Mac's row for the caca lead: only `server`, no terminal */
const localRemoteRow = () => ({ dispatchId: LEAD_DISPATCH, taskId: 'task_101173c65eb1', runId: RUN, workerState: 'succeeded', dispatchStatus: 'completed', agentTerminalHandle: null, terminalState: null, resource: null, server: { environmentId: ENV, name: 'caca', asOf: '2026-11-28T22:27:43Z' } })
/** caca's `worktree ps`: the lead's standalone workspace (parent is a `peer:` conversation) and four manual claude agents */
const cacaPs = (): main.PsWorktree[] => [
  { hostId: 'local', worktreeId: '529d5f6d::/home/cacaking/orca/rpg-xp-rocket-hideout', path: '/home/cacaking/orca/rpg-xp-rocket-hideout', repo: 'rpg-xp-rocket-hideout', branch: '', displayName: 'rpg-xp-rocket-hideout', parentWorktreeId: null, workspaceLineage: null, liveTerminalCount: 1,
    agents: [{ paneKey: LEAD_PANE, address: LEAD_HANDLE, parentPaneKey: 'peer:peerconv_b754adb319b9', state: 'done', agentType: 'codex', conversationName: 'worker-task_101173c65eb1', orcaSessionId: '16766074' }] } as any,
  { hostId: 'local', worktreeId: '27037b67::/home/cacaking/reputation', path: '/home/cacaking/reputation', repo: 'reputation', branch: 'refs/heads/main', displayName: 'reputation', parentWorktreeId: null, liveTerminalCount: 4,
    agents: ['719a', 'fa07', '3e17', 'b873'].map((p, i) => ({ paneKey: `${p}:pane${i}`, address: `term_manual${i}`, parentPaneKey: null, state: 'done', agentType: 'claude' })) } as any
]
const federation = (opts: { host: () => any }) => async (args: string[]) => {
  if (args[0] === 'terminal' && args[1] === 'list') return { terminals: [{ handle: 'term-coord', tabId: 'p', leafId: 'coord' }] }
  if (args[1] === 'run-list') return { runs: [{ id: RUN, coordinator_handle: 'term-coord' }] }
  if (args[1] === 'worker-list' && args.includes('--on')) return opts.host()
  if (args[1] === 'worker-list') return { workers: [localRemoteRow()] }
  throw new Error(`unexpected ${args.join(' ')}`)
}
const hostsOf = (worktrees: main.PsWorktree[]): RemoteHosts => ({
  hosts: [{ id: CACA_HOST.id, name: CACA_HOST.name, kind: 'paired', state: 'reachable', stale: false, checkedAt: 1, seenAt: 1, version: '1.4.232', reason: null, memory: { totalGB: 128, availableGB: 96, at: 1 }, agents: ['claude'], remoteWorkers: true }],
  worktrees: [{ host: { ...CACA_HOST, stale: false, seenAt: 1 }, worktrees: relabelWorktrees(worktrees, CACA_HOST) }]
})

/** Runs `scenario` with a fake clock and scheduler, a gated lineage read over a coordinator folder in a temp dir, and snapshot(). */
async function heldFlow(workers: object[], scenario: (f: {
  at: (t: number) => void
  snap: (withLead?: boolean) => Promise<import('./protocol.ts').Snapshot>
  passes: () => number
  release: (i: number) => void
  completed: (n: number) => Promise<void>
  loaded: () => number
  timers: { ms: number; fire: () => void; live: boolean }[]
}) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'held-'))
  mkdirSync(join(root, 'alpha'))
  writeFileSync(join(root, 'alpha', COORDINATOR_FILE), JSON.stringify({ name: 'alpha', repos: [], about: '', sessions: { version: 1, current: 'c', members: [{ id: 'c', terminals: ['term-coord'], panes: ['p:coord'] }] } }))
  const saved = { ...main.remoteHold }
  const savedSeam = { ...main.lineageSeam }
  let clock = 0
  const gates: (() => void)[] = []
  const timers: { ms: number; fire: () => void; live: boolean }[] = []
  let loaded = 0
  let passed = 0
  const base = federation({ host: () => ({ workers }) })
  main.resetRemoteHold()
  main.remoteHold.now = () => clock
  main.remoteHold.later = (fn, ms) => { const t = { ms, fire: () => { if (t.live) { t.live = false; fn() } }, live: true }; timers.push(t); return () => { t.live = false } }
  main.lineageSeam.coordinatorRoot = root
  main.lineageSeam.passed = () => { passed++ }
  main.lineageSeam.run = (async (args: string[]) => {
    if (args[0] === 'terminal' && args[1] === 'list') await new Promise<void>((r) => gates.push(r))
    return base(args)
  }) as never
  const orca = { host: { call: async () => ({ workspaces: [], truncated: false }) }, log: () => {} }
  const local = [{ identity: { key: 'home' }, displayName: 'alpha', repo: 'alpha', path: join(root, 'alpha'), agents: [{ paneKey: 'p:coord', state: 'working' }] }] as main.PsWorktree[]
  // caca's inventory without the lead until it "starts"; the lead's own workspace is the first one in cacaPs()
  const remote = (withLead: boolean) => hostsOf(withLead ? cacaPs() : cacaPs().slice(1))
  try {
    await scenario({
      at: (t) => { clock = t },
      snap: (withLead = true) => main.snapshot(orca as never, async () => local, () => { loaded++ }, false, () => remote(withLead)),
      passes: () => gates.length,
      release: (i) => gates[i](),
      completed: async (n) => { for (let i = 0; i < 400 && passed < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(passed >= n, `lineage pass ${n} did not complete`) },
      loaded: () => loaded,
      timers
    })
  } finally {
    main.resetRemoteHold()
    Object.assign(main.remoteHold, saved)
    Object.assign(main.lineageSeam, savedSeam)
    gates.forEach((g) => g())
    rmSync(root, { recursive: true, force: true })
  }
}
/** Well past the 60 s a lineage read is not repeated within, so the first snapshot starts a pass. */
const T = 1_000_000
const leadIn = (snap: import('./protocol.ts').Snapshot) => snap.rows.flatMap((r) => r.agents).find((a) => a.paneKey === LEAD_KEY)
const manualIn = (snap: import('./protocol.ts').Snapshot) => snap.rows.flatMap((r) => r.agents).filter((a) => a.paneKey.startsWith(`${CACA_HOST.id}|`) && a.paneKey !== LEAD_KEY)

test('snapshot: a caca lead seen before any lineage pass read its run stays out of the tree, then shows under the coordinator that owns its run', async () => {
  await heldFlow([hostRecord({ workerState: 'running' })], async (f) => {
    // Every new paired-host agent waits for a pass: caca's manual agents are first seen at +500 (pass 0 starts then)...
    f.at(T + 500)
    const none = await f.snap(false)
    assert.equal(manualIn(none).length, 0)
    f.at(T + 1_000)
    const first = await f.snap() // ...and the lead appears at +1000, while pass 0 is still reading
    assert.equal(leadIn(first), undefined) // never under You first
    assert.equal(manualIn(first).length, 0)
    // Pass 0 started before the lead was seen: completing it releases nothing. The manual agents are caca's own chats
    // (its main worktree, no creator provenance, no dispatch of ours): never shown; the lead is still held.
    f.at(T + 1_100)
    f.release(0)
    await f.completed(1)
    const mid = await f.snap()
    assert.equal(manualIn(mid).length, 0)
    assert.equal(leadIn(mid), undefined)
    assert.ok(mid.rows.flatMap((r) => r.agents).every((a) => a.paneKey !== LEAD_KEY))
    // The next pass (an unseen pane: 10 s later) starts after it was seen; until it completes the lead is still held.
    f.at(T + 11_200)
    assert.equal(leadIn(await f.snap()), undefined)
    assert.equal(f.passes(), 2)
    f.release(1)
    await f.completed(2)
    assert.ok(f.loaded() >= 2) // the sidebar was told to redraw
    f.at(T + 11_300)
    const after = await f.snap()
    assert.equal(leadIn(after)?.coordinator, 'alpha')
    assert.equal(manualIn(after).length, 0) // caca's own chats stay hidden, never under You
    assert.ok(after.rows.filter((r) => r.host).every((r) => r.agents.every((a) => a.paneKey === LEAD_KEY)))
    assert.equal(after.hosts?.find((h) => h.id === CACA_HOST.id)?.name, 'caca') // the host stays listed
  })
})

test('snapshot: a chat on caca that no dispatch of ours links is held, then stays hidden once a pass that started after it was seen completes', async () => {
  await heldFlow([], async (f) => {
    f.at(T + 1_000)
    assert.equal(leadIn(await f.snap()), undefined)
    assert.equal(f.passes(), 1) // started with the first sighting
    f.release(0)
    await f.completed(1)
    f.at(T + 1_100)
    const after = await f.snap()
    assert.equal(leadIn(after), undefined) // never a standalone row under You
    assert.equal(after.rows.filter((r) => r.host).length, 0)
  })
})

test('snapshot: the 30 s cap with no lineage pass completed does not show an agent only a dispatch link could show; the redraw is still scheduled for that deadline', async () => {
  await heldFlow([], async (f) => {
    f.at(T + 1_000)
    assert.equal(leadIn(await f.snap()), undefined)
    f.at(T + 5_000)
    assert.equal(leadIn(await f.snap()), undefined)
    const live = f.timers.filter((t) => t.live)
    assert.equal(live.length, 1) // one redraw timer, not one per snapshot
    assert.equal(live[0].ms, 30_000) // set at the first sighting: due 30 s later
    f.at(T + 30_999)
    assert.equal(leadIn(await f.snap()), undefined)
    const before = f.loaded()
    f.at(T + 31_000)
    live[0].fire() // the timer runs at the cap deadline
    assert.equal(f.loaded(), before + 1) // sidebar redraw requested
    const capped = await f.snap()
    assert.equal(leadIn(capped), undefined) // not linked yet: stays hidden, never under You
    assert.equal(manualIn(capped).length, 0)
    assert.equal(f.timers.filter((t) => t.live).length, 0) // nothing held: no timer left
  })
})

