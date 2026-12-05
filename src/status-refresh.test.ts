// agent.status.changed through the mounted worker (src/worker.ts activate): the event's exact state shows at once with
// no CLI read, a read that began before the event never draws the old state again, a burst refreshes a bounded number
// of times one at a time with the last state winning, and `orca agent installed` is read once, not per refresh.
// Fixtures only: a fake `worktree ps` and a fake CLI; no Orca.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker.ts'
import type { AgentState, Snapshot } from './protocol.ts'

main.hostPolling.run = async () => { throw new Error('no Orca in tests') }
main.hostPolling.on = () => false
main.automationPolling.run = async () => { throw new Error('no Orca in tests') }
main.automationPolling.on = () => false
main.automationPolling.reuseBotsList = false
const scratch = mkdtempSync(join(tmpdir(), 'status-refresh-'))
main.lineageSeam.run = (async () => { throw new Error('no Orca in tests') }) as never
main.lineageSeam.coordinatorRoot = join(scratch, 'coordinators')
main.lineageSeam.ownersFile = join(scratch, 'owners.json')
main.lostSeam.run = (async () => { throw new Error('no Orca in tests') }) as never
main.lostSeam.shownFile = join(scratch, 'shown.json')
main.hostSessionSeam.run = (async () => { throw new Error('no Orca in tests') }) as never
main.hostSessionSeam.file = join(scratch, 'host-sessions.json')

const PANE = 'tabA:leafA'
const OTHER = 'tabB:leafB'
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Orca as the worker reads it: `worktree ps` answers the state as of the call, after `psMs`; the CLI answers
 * `agent installed` and `terminal list`. Records every read and the most `worktree ps` reads at once.
 */
function fakeOrca(psMs = 120) {
  const state: Record<string, AgentState> = { [PANE]: 'working', [OTHER]: 'done' }
  const cli: string[] = []
  let ps = 0
  let inFlight = 0
  let peak = 0
  main.refreshSeam.ps = async () => {
    ps++
    inFlight++
    peak = Math.max(peak, inFlight)
    const read = { ...state }
    try {
      await tick(psMs)
      return [{
        identity: { key: 'wt2:local:a' }, displayName: 'live-preview', repo: 'shop', path: join(scratch, 'shop'), branch: 'refs/heads/me/live-preview', liveTerminalCount: 2,
        agents: [
          { paneKey: PANE, state: read[PANE], agentType: 'claude', conversationName: 'Live preview design', orcaSessionId: 's1', hasLivePty: true },
          { paneKey: OTHER, state: read[OTHER], agentType: 'claude', conversationName: 'Docs pass', orcaSessionId: 's2', hasLivePty: true }
        ]
      }] as main.PsWorktree[]
    } finally { inFlight-- }
  }
  main.refreshSeam.run = (async (args: string[]) => {
    cli.push(args.slice(0, 2).join(' '))
    if (args[0] === 'agent' && args[1] === 'installed') return { agents: [{ id: 'claude', name: 'Claude Code' }] }
    if (args[0] === 'terminal' && args[1] === 'list') return { terminals: [], visualLayouts: [] }
    throw new Error(`no Orca in tests: ${args.join(' ')}`)
  }) as never
  return { state, cli, ps: () => ps, peak: () => peak }
}

const snapshots = (posts: readonly { event: string; payload?: unknown }[]) => posts.filter((p) => p.event === 'sidebar.changed').map((p) => p.payload as Snapshot)
const shown = (snap: Snapshot | undefined, pane = PANE) => {
  const row = snap?.rows.find((r) => r.agents.some((a) => a.paneKey === pane))
  return row && { agent: row.agents.find((a) => a.paneKey === pane)!.state, row: row.state }
}
const event = (state: AgentState, pane = PANE, mainAgent?: AgentState) => ({
  workspaceId: 'identity:wt2:local:a', paneKey: pane, state, receivedAt: Date.now(), ...(mainAgent ? { mainAgent: { state: mainAgent, stateStartedAt: Date.now() } } : {})
})

async function mounted(psMs?: number) {
  const orca = fakeOrca(psMs)
  const host = mockHost({ results: { 'statusBar.update': { ok: true }, 'workspace.list': { workspaces: [], truncated: false } } })
  const worker = await mountWorker(main, { host })
  // The first refresh, and whatever its lineage and memory reads ask for after it, have landed.
  for (let quiet = 0, seen = -1; quiet < 6; await tick(100)) {
    const n = orca.ps()
    quiet = n === seen && n > 0 ? quiet + 1 : 0
    seen = n
  }
  return { orca, host, worker, done: async () => { await worker.deactivate(); main.refreshSeam.ps = null; main.refreshSeam.run = null } }
}

test('a status event shows its exact state at once, with no CLI read; the refresh after it agrees', async () => {
  const { orca, host, worker, done } = await mounted()
  try {
    assert.deepEqual(shown(snapshots(worker.posts).at(-1)), { agent: 'working', row: 'working' })
    const ps = orca.ps()
    const cli = orca.cli.length
    const bars = host.callsOf('statusBar.update').length
    orca.state[PANE] = 'waiting'
    await worker.emit('agent.status.changed', event('waiting'))
    assert.deepEqual(shown(snapshots(worker.posts).at(-1)), { agent: 'waiting', row: 'waiting' }, 'drawn from the event itself')
    assert.equal(orca.ps(), ps, 'no worktree ps read')
    assert.equal(orca.cli.length, cli, 'no CLI read')
    assert.equal(host.callsOf('statusBar.update').length, bars + 1, 'the status bar counts the ask at once')
    assert.equal(shown(snapshots(worker.posts).at(-1), OTHER)?.agent, 'done', 'other agents untouched')
    await tick(700)
    assert.equal(orca.ps(), ps + 1, 'one refresh follows')
    assert.deepEqual(shown(snapshots(worker.posts).at(-1)), { agent: 'waiting', row: 'waiting' })
  } finally { await done() }
})

test('a read that began before the event never draws the old state again', async () => {
  const { orca, worker, done } = await mounted(250)
  try {
    const listed = worker.request('sidebar.list') // a refresh whose ps read starts now, while the agent still works
    await tick(50)
    orca.state[PANE] = 'blocked'
    await worker.emit('agent.status.changed', event('blocked'))
    const before = snapshots(worker.posts).length
    const snap = await listed as Snapshot
    assert.deepEqual(shown(snap), { agent: 'blocked', row: 'blocked' }, 'the event is newer than that read')
    assert.ok(snapshots(worker.posts).slice(before).every((s) => shown(s)?.agent === 'blocked'))
    await tick(900)
    assert.deepEqual(shown(snapshots(worker.posts).at(-1)), { agent: 'blocked', row: 'blocked' })
  } finally { await done() }
})

test('working while the turn itself is done is left to the next read (idle artifact watch); unknown panes change nothing', async () => {
  const { worker, done } = await mounted()
  try {
    const n = snapshots(worker.posts).length
    await worker.emit('agent.status.changed', event('working', OTHER, 'done'))
    await worker.emit('agent.status.changed', event('waiting', 'tabZ:leafZ'))
    assert.equal(snapshots(worker.posts).length, n, 'nothing drawn from either event')
  } finally { await done() }
})

test('20 events 100 ms apart: a couple of refreshes, never two at once, the last state wins; agent installed read once', async () => {
  const { orca, worker, done } = await mounted()
  try {
    const ps = orca.ps()
    const started = Date.now()
    const states: AgentState[] = ['waiting', 'working', 'blocked', 'working', 'done']
    for (let i = 0; i < 20; i++) {
      const s = states[i % states.length]
      orca.state[PANE] = s
      await worker.emit('agent.status.changed', event(s))
      assert.equal(shown(snapshots(worker.posts).at(-1))?.agent, s, `event ${i} shows at once`)
      await tick(100)
    }
    const last = states[19 % states.length]
    await tick(1200)
    const refreshes = orca.ps() - ps
    // Real timers: a loaded machine stretches the burst, so the bound follows the time it really took
    // (the 1 s maximum wait allows one refresh per second, plus the one after the burst), never one per event.
    const most = Math.ceil((Date.now() - started) / 1000) + 1
    assert.ok(refreshes >= 2 && refreshes <= most && refreshes < 20, `refreshes during and after the burst: ${refreshes} (at most ${most})`)
    assert.equal(orca.peak(), 1, 'no two refreshes overlap')
    assert.deepEqual(shown(snapshots(worker.posts).at(-1)), { agent: last, row: last })
    assert.equal(orca.cli.filter((c) => c === 'agent installed').length, 1, 'read once, not per refresh')
  } finally { await done(); rmSync(scratch, { recursive: true, force: true }) }
})

test('withStatus: a coordinator session and its member follow the event; monitoring drops off a non-working state; paired-host rows never change', () => {
  const agent = (paneKey: string, state: AgentState, workingMode: string | null = null) => ({ paneKey, state, workingMode, coordinator: 'you', leadPane: null, parentPane: null, orcaSession: null, dispatch: null, terminal: null, question: null, title: 'x', agentType: 'claude', summary: null })
  const lead = agent(PANE, 'working', 'monitoring')
  const remote = agent(PANE, 'working')
  const session = agent('coord:leaf', 'working')
  const snap = {
    rows: [
      { id: 'a', agents: [lead, agent(OTHER, 'done')], state: 'working' },
      { id: 'r', host: { id: 'runtime:env-one' }, agents: [remote], state: 'working' }
    ],
    coordinators: [{ key: 'c', session, members: [{ id: 'm', agent: session }] }],
    source: 'cli'
  } as unknown as Snapshot
  const waiting = main.withStatus(snap, { paneKey: PANE, state: 'waiting' })
  assert.deepEqual(waiting.rows[0].agents[0], { ...lead, state: 'waiting', workingMode: null })
  assert.equal(waiting.rows[0].state, 'waiting')
  assert.equal(waiting.rows[1], snap.rows[1], 'the paired host row is the same object')
  assert.equal(waiting.coordinators[0], snap.coordinators[0])
  const working = main.withStatus(main.withStatus(snap, { paneKey: PANE, state: 'blocked' }), { paneKey: PANE, state: 'working' })
  assert.equal(working.rows[0].agents[0].workingMode, null, 'working after another state: monitoring is not in the event, so it is not guessed back')
  assert.equal(main.withStatus(snap, { paneKey: PANE, state: 'working' }), snap, 'the same state: nothing to draw')
  const asks = main.withStatus(snap, { paneKey: 'coord:leaf', state: 'waiting' })
  assert.equal(asks.coordinators[0].session?.state, 'waiting')
  assert.equal(asks.coordinators[0].members?.[0].agent?.state, 'waiting')
  assert.deepEqual(asks.rows.map((r) => r.state), ['working', 'working'])
})
