// Which of a paired host's agents the sidebar shows (src/worker.ts ownedRemotePanes / ownedRemote): only this Mac's
// (dispatched from here, their descendants, or roots in a worktree Orca records as created by this Mac), never the
// host's own chats. Synthetic hosts, repos and panes only. Its own file: snapshot() keeps lineage, first-sighting and
// verified-link state module-wide.
import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker.ts'
import { COORDINATOR_FILE, type Lineage } from './coordinators.ts'
import { createHostPoller, turnTracker, type HostRun, type RemoteHosts } from './hosts.ts'
import { hostKey, relabelWorktrees } from '../skills/orca-flow/scripts/hosts.mjs'
import { hostsCard, upNextOrder } from './view.ts'
import type { Snapshot } from './protocol.ts'

const STUDIO = { id: 'runtime:env-studio2', name: 'studio-2' }
const LAB = { id: 'runtime:env-lab3', name: 'lab-3' }
/** This Mac's device id on each host (`environment list` → `pairedDeviceId`). */
const HERE = 'dev-here-0001'
const ELSEWHERE = 'dev-other-0002'
const k = (pane: string, host = STUDIO) => hostKey(host.id, pane)
const ask = { toolName: 'AskUserQuestion', toolInput: '{"questions":[{"question":"Merge it?"}]}' }

/**
 * studio-2's inventory:
 * - its main worktree (no creator provenance) holds this Mac's lead (address term_lead, dispatched from here) with its
 *   worker, and the host's own chat (term_chat) with a helper of its own and one worker this Mac dispatched (term_d);
 * - a worktree this Mac created (paired-device, HERE) with a root chat and its child;
 * - a worktree another device created, one the host created, and an idle one (no agents).
 */
const studioPs = (): main.PsWorktree[] => [
  { hostId: 'local', worktreeId: 'atlas::/srv/atlas', path: '/srv/atlas', repo: 'atlas', branch: 'refs/heads/main', displayName: 'atlas', isMainWorktree: true, liveTerminalCount: 5,
    agents: [
      { paneKey: 'tL:lL', address: 'term_lead', parentPaneKey: 'peer:peerconv_1', state: 'working', agentType: 'claude', conversationName: 'lead' },
      { paneKey: 'tW:lW', address: 'term_w', parentPaneKey: 'tL:lL', state: 'waiting', agentType: 'claude', conversationName: 'lead worker', ...ask },
      { paneKey: 'tC:lC', address: 'term_chat', parentPaneKey: null, state: 'waiting', agentType: 'claude', conversationName: 'host chat', ...ask },
      { paneKey: 'tK:lK', address: 'term_k', parentPaneKey: 'tC:lC', state: 'waiting', agentType: 'claude', conversationName: 'host helper', ...ask },
      { paneKey: 'tD:lD', address: 'term_d', parentPaneKey: 'tC:lC', state: 'working', agentType: 'codex', conversationName: 'dispatched under a host chat' }
    ] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-a', path: '/srv/kite-a', repo: 'kite', branch: 'refs/heads/a', displayName: 'kite-a', liveTerminalCount: 2, creatorProvenance: { kind: 'paired-device', deviceId: HERE },
    agents: [
      { paneKey: 'tM:lM', address: 'term_m', parentPaneKey: null, state: 'done', agentType: 'claude', conversationName: 'mine' },
      { paneKey: 'tN:lN', address: 'term_n', parentPaneKey: 'tM:lM', state: 'working', agentType: 'claude', conversationName: 'mine child' }
    ] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-b', path: '/srv/kite-b', repo: 'kite', branch: 'refs/heads/b', displayName: 'kite-b', liveTerminalCount: 1, creatorProvenance: { kind: 'paired-device', deviceId: ELSEWHERE },
    agents: [{ paneKey: 'tO:lO', address: 'term_o', parentPaneKey: null, state: 'waiting', agentType: 'claude', ...ask }] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-c', path: '/srv/kite-c', repo: 'kite', branch: 'refs/heads/c', displayName: 'kite-c', liveTerminalCount: 1, creatorProvenance: { kind: 'host' },
    agents: [{ paneKey: 'tH:lH', address: 'term_h', parentPaneKey: null, state: 'done', agentType: 'claude' }] },
  // Idle worktrees (no agents): one with no provenance, the host's, another device's, and one this Mac created.
  { hostId: 'local', worktreeId: 'kite::/srv/kite-d', path: '/srv/kite-d', repo: 'kite', branch: 'refs/heads/d', displayName: 'kite-d', liveTerminalCount: 0, agents: [] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-f', path: '/srv/kite-f', repo: 'kite', branch: 'refs/heads/f', displayName: 'kite-f', liveTerminalCount: 0, creatorProvenance: { kind: 'host' }, agents: [] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-g', path: '/srv/kite-g', repo: 'kite', branch: 'refs/heads/g', displayName: 'kite-g', liveTerminalCount: 0, creatorProvenance: { kind: 'paired-device', deviceId: ELSEWHERE }, agents: [] },
  { hostId: 'local', worktreeId: 'kite::/srv/kite-e', path: '/srv/kite-e', repo: 'kite', branch: 'refs/heads/e', displayName: 'kite-e', liveTerminalCount: 0, creatorProvenance: { kind: 'paired-device', deviceId: HERE }, agents: [] }
]
const hostView = (h: { id: string; name: string }, worktreeCount: number | null = null) => ({ id: h.id, name: h.name, kind: 'paired' as const, state: 'reachable' as const, stale: false, checkedAt: 1, seenAt: 1, version: '1.5.0', reason: null, memory: { totalGB: 64, availableGB: 40, at: 1 }, agents: ['claude'], remoteWorkers: true, worktreeCount })
const remoteOf = (entries: { host: { id: string; name: string }; ps: main.PsWorktree[]; device?: string | null }[]): RemoteHosts => ({
  hosts: entries.map((e) => hostView(e.host, e.ps.length)),
  worktrees: entries.map((e) => ({ host: { ...e.host, stale: false, seenAt: 1 }, worktrees: relabelWorktrees(e.ps, e.host), pairedDeviceId: e.device === undefined ? HERE : e.device }))
})
const studio = (device: string | null = HERE) => remoteOf([{ host: STUDIO, ps: studioPs(), device }])

/** The coordinator "north" on this Mac: its folder row, and the lineage naming its terminal. */
const coords = () => [{ key: 'north', name: 'north', repos: [], about: '', dir: '/c/north', workspaceId: null, sessions: { version: 1, current: 'c', members: [{ id: 'c', terminals: ['term-coord'], panes: ['p:coord'] }] } }] as any
const localRows = () => main.fromPs([{ identity: { key: 'home' }, displayName: 'north', repo: 'north', path: '/c/north', agents: [{ paneKey: 'p:coord', state: 'working' }] }])
/** The lineage after a pass: studio-2's own records join term_lead and term_d (on `host`) to north's terminal. */
const lineageOf = (handles: string[] = ['term_lead', 'term_d'], host = STUDIO): Lineage => ({
  dispatcherOf: new Map(), paneOf: new Map([['term-coord', 'p:coord']]),
  hostDispatchOf: new Map(handles.map((h) => [hostKey(host.id, h), { dispatcher: 'term-coord', state: 'open' as const }]))
})
const noLineage = (): Lineage => ({ dispatcherOf: new Map(), paneOf: new Map() })
/** What the snapshot does: links from the full inventory, then only this Mac's agents into rows. */
const rowsOf = (remote: RemoteHosts, lineage: Lineage) => {
  const linked = main.hostLinked(remote, lineage)
  return main.remoteRowsOf(main.ownedRemote(remote, linked), localRows(), coords(), lineage, {}, {}, [], linked)
}
const agentsOf = (rows: ReturnType<typeof rowsOf>) => rows.flatMap((r) => r.agents)
const panesOf = (rows: ReturnType<typeof rowsOf>) => agentsOf(rows).map((a) => a.paneKey).sort()

test('a host-created main worktree: this Mac\'s lead shows under its coordinator, its worker nests under it; the host\'s chat and its helper stay hidden', () => {
  const rows = rowsOf(studio(), lineageOf())
  const by = new Map(agentsOf(rows).map((a) => [a.paneKey, a]))
  assert.equal(by.get(k('tL:lL'))?.coordinator, 'north')
  assert.equal(by.get(k('tL:lL'))?.leadPane, null)
  assert.equal(by.get(k('tW:lW'))?.coordinator, 'north') // the lead's worker (child by parentPaneKey)
  assert.equal(by.get(k('tW:lW'))?.leadPane, k('tL:lL'))
  for (const hidden of ['tC:lC', 'tK:lK']) assert.equal(by.has(k(hidden)), false, hidden)
  // A worker dispatched from here under the host's chat still shows, nested under its dispatcher (not the hidden chat).
  assert.equal(by.get(k('tD:lD'))?.coordinator, 'north')
  assert.equal(by.get(k('tD:lD'))?.leadPane, null)
  // Nothing of studio-2 is a standalone under You except the root of the worktree this Mac created.
  assert.deepEqual(agentsOf(rows).filter((a) => a.coordinator === 'you').map((a) => a.paneKey).sort(), [k('tM:lM'), k('tN:lN')].sort())
})

test('creator provenance: a root in a worktree this Mac created shows with its child, and an idle worktree this Mac created shows; another device\'s, the host\'s, unrecorded ones and an unknown device id show nothing', () => {
  const rows = rowsOf(studio(), noLineage())
  assert.deepEqual(panesOf(rows), [k('tM:lM'), k('tN:lN')].sort())
  // kite-b (another device), kite-c (the host), atlas (main, no provenance) and the idle kite-d (none), kite-f (the
  // host's) and kite-g (another device's) are left out; the idle kite-e this Mac created stays, with no agents.
  assert.deepEqual(rows.map((r) => r.name), ['kite-a', 'kite-e'])
  assert.deepEqual(rows.find((r) => r.name === 'kite-e')?.agents, [])
  const idle = main.ownedRemote(studio(), noLineage())!.worktrees[0].worktrees.map((w) => w.displayName)
  assert.deepEqual(idle, ['kite-a', 'kite-e'])
  const mine = agentsOf(rows).find((a) => a.paneKey === k('tN:lN'))
  assert.equal(mine?.leadPane, k('tM:lM'))
  // Before this session's `environment list` named this Mac's device id: nothing by provenance.
  assert.deepEqual(rowsOf(studio(null), noLineage()), [])
  // The rule by itself: exactly this Mac's paired-device id, never a missing or host provenance.
  assert.equal(main.createdHere({ creatorProvenance: { kind: 'paired-device', deviceId: HERE } }, HERE), true)
  assert.equal(main.createdHere({ creatorProvenance: { kind: 'paired-device', deviceId: ELSEWHERE } }, HERE), false)
  assert.equal(main.createdHere({ creatorProvenance: { kind: 'host' } }, HERE), false)
  assert.equal(main.createdHere({}, HERE), false)
  assert.equal(main.createdHere({ creatorProvenance: { kind: 'paired-device', deviceId: HERE } }, null), false)
})

test('two hosts with the same address: a link to one host never shows the other host\'s agent', () => {
  const twin = (): main.PsWorktree[] => [{ hostId: 'local', worktreeId: 'atlas::/srv/atlas', path: '/srv/atlas', repo: 'atlas', branch: 'refs/heads/main', displayName: 'atlas', isMainWorktree: true, liveTerminalCount: 1,
    agents: [{ paneKey: 'tL:lL', address: 'term_lead', parentPaneKey: null, state: 'working', agentType: 'claude' }] }]
  const remote = remoteOf([{ host: STUDIO, ps: twin() }, { host: LAB, ps: twin() }])
  const rows = rowsOf(remote, lineageOf(['term_lead'], STUDIO))
  assert.deepEqual(panesOf(rows), [k('tL:lL', STUDIO)])
  assert.equal(agentsOf(rows)[0].coordinator, 'north')
  // And the other way round.
  assert.deepEqual(panesOf(rowsOf(remote, lineageOf(['term_lead'], LAB))), [k('tL:lL', LAB)])
  // Two agents of one host sharing the address: neither is linked, so neither shows.
  const doubled = remoteOf([{ host: STUDIO, ps: [{ ...twin()[0], agents: [...twin()[0].agents!, { paneKey: 'tX:lX', address: 'term_lead', parentPaneKey: null, state: 'done', agentType: 'claude' }] }] }])
  assert.deepEqual(rowsOf(doubled, lineageOf(['term_lead'])), [])
})

test('ownedRemotePanes: host-qualified panes only, parent loops show nothing, a pane once verified stays shown while listed', () => {
  const remote = studio()
  // A pane without that host's prefix (never re-keyed) is never shown, even if a lineage names it.
  const raw: RemoteHosts = { ...remote, worktrees: [{ ...remote.worktrees[0], worktrees: [{ ...studioPs()[1], agents: [{ paneKey: 'tM:lM', parentPaneKey: null, state: 'done' }] }] }] }
  assert.deepEqual([...main.ownedRemotePanes(raw, { dispatcherOf: new Map([['tM:lM', 'term-coord']]) })], [])
  const loop: RemoteHosts = remoteOf([{ host: STUDIO, ps: [{ hostId: 'local', worktreeId: 'w', path: '/w', agents: [{ paneKey: 'a:1', parentPaneKey: 'b:2', state: 'done' }, { paneKey: 'b:2', parentPaneKey: 'a:1', state: 'done' }] }] }])
  assert.deepEqual([...main.ownedRemotePanes(loop, noLineage())], [])
  // A lead whose link a later pass missed (a failed read): still shown while it is verified, and so is its worker.
  const shown = main.ownedRemotePanes(remote, noLineage(), new Set([k('tL:lL')]))
  assert.ok(shown.has(k('tL:lL')) && shown.has(k('tW:lW')))
  assert.ok(!shown.has(k('tC:lC')))
})

// ---------- through snapshot() ----------

const ORCA = { host: { call: async () => ({ workspaces: [], truncated: false }) }, log: () => {} }
const LOCAL_PS: main.PsWorktree[] = [
  { identity: { key: 'home' }, displayName: 'north', repo: 'north', path: '', agents: [{ paneKey: 'p:coord', state: 'working' }] },
  { identity: { key: 'wt:ledger' }, displayName: 'ledger', repo: 'ledger', path: '/u/ledger', branch: 'refs/heads/fix', liveTerminalCount: 1, agents: [{ paneKey: 'p:mine', state: 'waiting', agentType: 'claude', ...ask }] }
]

/** snapshot() over a coordinator folder in a temp dir and a lineage read that answers only when `release` is called. */
async function world(scenario: (w: { snap: (remote: () => RemoteHosts | null) => Promise<Snapshot>; release: () => void; completed: (n: number) => Promise<void>; at: (t: number) => void }) => Promise<void>, hostRecords: object[] = []): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'owned-'))
  mkdirSync(join(root, 'north'))
  writeFileSync(join(root, 'north', COORDINATOR_FILE), JSON.stringify({ name: 'north', repos: [], about: '', sessions: { version: 1, current: 'c', members: [{ id: 'c', terminals: ['term-coord'], panes: ['p:coord'] }] } }))
  const saved = { ...main.remoteHold }
  const savedSeam = { ...main.lineageSeam }
  const gates: (() => void)[] = []
  let passed = 0
  let clock = 1_000_000
  main.resetRemoteHold()
  main.remoteHold.now = () => clock
  main.remoteHold.later = () => () => {}
  main.lineageSeam.coordinatorRoot = root
  main.lineageSeam.passed = () => { passed++ }
  main.lineageSeam.run = (async (args: string[]) => {
    if (args[0] === 'terminal' && args[1] === 'list') { await new Promise<void>((r) => gates.push(r)); return { terminals: [{ handle: 'term-coord', tabId: 'p', leafId: 'coord' }] } }
    if (args[1] === 'run-list') return { runs: [{ id: 'run_1', coordinator_handle: 'term-coord' }] }
    if (args[1] === 'worker-list' && args.includes('--on')) return { workers: hostRecords }
    if (args[1] === 'worker-list') return { workers: hostRecords.map((r: any) => ({ dispatchId: r.dispatchId, taskId: r.taskId, runId: 'run_1', workerState: 'running', agentTerminalHandle: null, terminalState: null, resource: null, server: { environmentId: 'env-studio2', name: 'studio-2' } })) }
    throw new Error(`unexpected ${args.join(' ')}`)
  }) as never
  const local = LOCAL_PS.map((w) => (w.identity?.key === 'home' ? { ...w, path: join(root, 'north') } : w))
  try {
    await scenario({
      snap: (remote) => main.snapshot(ORCA as never, async () => local, () => {}, false, remote),
      release: () => gates.splice(0).forEach((g) => g()),
      completed: async (n) => { for (let i = 0; i < 400 && passed < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(passed >= n, `lineage pass ${n} did not complete`) },
      at: (t) => { clock = t }
    })
  } finally {
    main.resetRemoteHold()
    Object.assign(main.remoteHold, saved)
    Object.assign(main.lineageSeam, savedSeam)
    gates.forEach((g) => g())
    rmSync(root, { recursive: true, force: true })
  }
}
const hostAgents = (s: Snapshot) => s.rows.filter((r) => r.host).flatMap((r) => r.agents.map((a) => a.paneKey)).sort()
/** studio-2's record of the lead's dispatch (worker-list --on): its terminal handle on the host. */
const leadRecord = { dispatchId: 'ctx_lead', taskId: 'task_lead', runId: 'run_1', workerState: 'running', agentTerminalHandle: 'term_lead', terminalState: 'retained', projection: { parent: null } }

test('snapshot: local rows are unchanged; hidden host chats leave every derived list (Up next, the waiting count); the host stays listed with its real worktree count', async () => {
  await world(async (w) => {
    main.remoteHold.ms = 0
    const without = await w.snap(() => null)
    const withHost = await w.snap(() => studio())
    assert.deepEqual(withHost.rows.filter((r) => !r.host), without.rows) // this Mac's rows: the same as with no host
    assert.deepEqual(hostAgents(withHost), [k('tM:lM'), k('tN:lN')].sort()) // no lineage yet: only the worktree this Mac created
    // The host's own waiting chats (tC, tK, tO) are not in the queue: only this Mac's ask is.
    assert.equal(main.statusOf(withHost).text, '1 waiting')
    assert.ok(upNextOrder(withHost).every((p) => !p.row.host))
    assert.deepEqual(withHost.hosts?.map((h) => [h.id, h.kind]), [['local', 'local'], [STUDIO.id, 'paired']])
    assert.equal(withHost.hosts?.[1].worktreeCount, 8) // the host's own inventory, not the 2 rows left
    assert.equal(withHost.rows.filter((r) => r.host).length, 2)
    assert.match(hostsCard(withHost, { now: 2 }), /8 worktrees/)
    // A host view without a count (an older snapshot) falls back to counting its rows.
    const noCount = { ...withHost, hosts: withHost.hosts!.map((h) => ({ ...h, worktreeCount: undefined })) }
    assert.match(hostsCard(noCount, { now: 2 }), /2 worktrees/)
  })
})

test('snapshot: after a restart from saved rows, nothing of the host draws before a lineage pass or the device id; the lead appears once lineage links it', async () => {
  // hosts.json as the last session left it: stale rows, no device id (never saved), and no answer from Orca yet.
  const dir = mkdtempSync(join(tmpdir(), 'owned-saved-'))
  const file = join(dir, 'hosts.json')
  writeFileSync(file, JSON.stringify({ version: 1, hosts: [{ id: STUDIO.id, name: STUDIO.name, environmentId: 'env-studio2', seenAt: 5, version: '1.5.0', capabilities: [], agents: ['claude'], memory: null, rowsAt: 5, worktrees: relabelWorktrees(studioPs(), STUDIO) }] }))
  let envAnswers = false
  const run: HostRun = async (args) => {
    if (args[0] === 'environment') { if (!envAnswers) throw new Error('not yet'); return { environments: [{ id: 'env-studio2', name: STUDIO.name, pairedDeviceId: HERE, endpoints: [{ url: 'ws://192.0.2.1:1' }] }] } }
    if (args[0] === 'status') return { runtime: { reachable: true, connectionState: 'connected', appVersion: '1.5.0', capabilities: [] } }
    if (args[0] === 'worktree') return { worktrees: studioPs() }
    if (args[0] === 'agent') return { agents: [{ id: 'claude' }] }
    return { host: { totalMemory: 64 * 1024 ** 3, availableMemory: 40 * 1024 ** 3 } }
  }
  const poller = createHostPoller({ run, file, now: () => 10 })
  try {
    await world(async (w) => {
      // First frame after the restart: every host pane is just seen, so it is held (the default 30 s hold)...
      assert.deepEqual(hostAgents(await w.snap(() => poller.view())), [])
      // ...and even with the hold run out and no lineage pass: no host chat, no lead (only a link could show it),
      // and no worktree this Mac created (its device id is not known until `environment list` answers).
      main.remoteHold.ms = 0
      const first = await w.snap(() => poller.view())
      assert.deepEqual(hostAgents(first), [])
      assert.equal(first.hosts?.find((h) => h.id === STUDIO.id)?.worktreeCount, 8) // listed, with its count
      // `environment list` answers: the worktree this Mac created shows; the lead still waits for lineage.
      envAnswers = true
      poller.tick()
      await poller.idle()
      assert.deepEqual(hostAgents(await w.snap(() => poller.view())), [k('tM:lM'), k('tN:lN')].sort())
      // A lineage pass completes with studio-2's record of the lead: the lead and its worker appear under north.
      w.release()
      await w.completed(1)
      const after = await w.snap(() => poller.view())
      assert.deepEqual(hostAgents(after), [k('tL:lL'), k('tW:lW'), k('tM:lM'), k('tN:lN')].sort())
      assert.equal(after.rows.flatMap((r) => r.agents).find((a) => a.paneKey === k('tL:lL'))?.coordinator, 'north')
      // The device id stays in memory: hosts.json and the rows never carry it.
      assert.ok(!JSON.stringify(after.rows).includes(HERE))
    }, [leadRecord])
  } finally {
    poller.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  // (Read after the poller wrote it.)
})

test('the poller keeps the device id in memory only: onRows and view() carry it, hosts.json does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'owned-poll-'))
  const file = join(dir, 'hosts.json')
  const seen: { pairedDeviceId: string | null }[] = []
  const run: HostRun = async (args) => {
    if (args[0] === 'environment') return { environments: [{ id: 'env-studio2', name: STUDIO.name, pairedDeviceId: HERE }] }
    if (args[0] === 'status') return { runtime: { reachable: true, connectionState: 'connected', appVersion: '1.5.0', capabilities: [] } }
    if (args[0] === 'worktree') return { worktrees: studioPs() }
    if (args[0] === 'agent') return { agents: [{ id: 'claude' }] }
    return { host: { totalMemory: 64 * 1024 ** 3, availableMemory: 40 * 1024 ** 3 } }
  }
  const poller = createHostPoller({ run, file, now: () => 10, onRows: (host) => { seen.push(host) } })
  try {
    poller.tick()
    await poller.idle()
    assert.equal(seen[0]?.pairedDeviceId, HERE)
    assert.equal(poller.view()?.worktrees[0].pairedDeviceId, HERE)
    assert.equal(poller.view()?.hosts[0].worktreeCount, 8)
    assert.deepEqual(Object.keys(poller.view()!.worktrees[0].host).sort(), ['id', 'name', 'seenAt', 'stale'])
    // hosts.json keeps the host's own rows as its ps gave them (a worktree's creatorProvenance included), but never
    // the poller's pairedDeviceId: only the identity and last good data of each host.
    const { readFileSync } = await import('node:fs')
    const { worktrees: _rows, ...saved } = JSON.parse(readFileSync(file, 'utf8')).hosts[0]
    assert.deepEqual(Object.keys(saved).sort(), ['agents', 'capabilities', 'environmentId', 'id', 'memory', 'name', 'rowsAt', 'seenAt', 'version'])
    assert.ok(!JSON.stringify(saved).includes(HERE))
  } finally {
    poller.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('summaries: a hidden host pane\'s finished turn is neither summarized nor recorded; once the pane shows, the next probe takes it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owned-turns-'))
  try {
    const turns = turnTracker({ file: join(dir, 'remote-turns.json') })
    const ps = relabelWorktrees(studioPs().map((w) => ({ ...w, agents: (w.agents ?? []).map((a) => ({ ...a, state: 'done', lastAssistantMessage: `final of ${a.paneKey}`, prompt: 'p' })) })), STUDIO)
    const host = { id: STUDIO.id, name: STUDIO.name, pairedDeviceId: HERE }
    // Before lineage: only the worktree this Mac created.
    let shown = main.shownRemoteTurnPanes(host, ps, noLineage())
    assert.deepEqual(turns.take(STUDIO.id, ps, 1, (p) => shown.has(p)).map((t) => t.pane).sort(), [k('tM:lM'), k('tN:lN')].sort())
    assert.deepEqual(Object.keys(turns.seen()).sort(), [k('tM:lM'), k('tN:lN')].sort()) // the host's chats are not recorded
    // Lineage links the lead: its turn (and its worker's), skipped while hidden, is taken by the next probe.
    shown = main.shownRemoteTurnPanes(host, ps, lineageOf())
    assert.deepEqual(turns.take(STUDIO.id, ps, 2, (p) => shown.has(p)).map((t) => t.pane).sort(), [k('tL:lL'), k('tW:lW'), k('tD:lD')].sort())
    // The host's own chats never: not now, not on later probes.
    assert.deepEqual(turns.take(STUDIO.id, ps, 3, (p) => shown.has(p)), [])
    for (const p of ['tC:lC', 'tK:lK', 'tO:lO', 'tH:lH']) assert.equal(k(p) in turns.seen(), false, p)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
