// Opening the panel before the coordinator lineage has loaded: rows the saved state already places draw at once, in
// their final place; an agent only the runs can place is held back, never drawn under You first and then moved.
// Through snapshot() (src/worker.ts), the panel's hold (heldBack) and render (src/view.ts), with saved-state
// fixtures (a coordinator folder with its session, owners.json) in a temp dir and a gated fake Orca CLI.
// Its own file: the worker's lineage and lost-lead state is module-wide.
import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker.ts'
import { assignCoordinators, COORDINATOR_FILE, lineageFiles, resetLineageCache, type CoordinatorInfo, type Lineage, type Owners } from './coordinators.ts'
import { emptyUi, heldBack, render } from './view.ts'
import type { LostLead, Snapshot, WorkspaceRow } from './protocol.ts'

const RUN = 'run_5a1e0c0ffee1'
const today = new Date().toISOString().slice(0, 10)

/** Where render() draws each agent: pane -> the coordinator section it is in ('you' for You's). */
function drawn(snap: Snapshot): Map<string, string> {
  const out = new Map<string, string>()
  const { main: html } = render(snap, { ...emptyUi(), now: Date.now() })
  for (const section of html.split('<section class="coordinator">').slice(1)) {
    const key = /data-menu="coordinator:([^"]+)"/.exec(section)?.[1] ?? 'you'
    for (const m of section.matchAll(/data-menu="agent:([^"]+)"/g)) out.set(m[1], key)
  }
  return out
}

/** pane -> [coordinator, lead pane] in the snapshot's rows. */
const placement = (snap: Snapshot) => new Map(snap.rows.flatMap((r) => r.agents.map((a) => [a.paneKey, [a.coordinator, a.leadPane]] as const)))

test('before the lineage lands: the agent owners.json places shows at once in its final place; a new dispatched agent and its worker wait, then show under their coordinator', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'placing-'))
  const root = join(dir, 'coordinators')
  mkdirSync(join(root, 'alpha'), { recursive: true })
  // Saved state: alpha's folder with its session, and the owner remembered for the known agent's Orca session.
  writeFileSync(join(root, 'alpha', COORDINATOR_FILE), JSON.stringify({ name: 'alpha', repos: [], about: '', sessions: { version: 1, current: 'c', members: [{ id: 'c', workspaceId: 'identity:alpha', workspacePath: join(root, 'alpha'), orcaSession: 's-coord', agentType: 'claude', paneKey: 'p:coord', title: 'alpha', terminals: ['term-coord'], bindings: [] }] } }))
  writeFileSync(join(dir, 'owners.json'), JSON.stringify({ 's-known': { coordinator: 'alpha', leadSession: null, seen: today } }))
  const savedLineage = { ...main.lineageSeam }
  const savedLost = { ...main.lostSeam }
  const savedFiles = { ...lineageFiles }
  const gates: (() => void)[] = []
  const lostCalls: string[][] = []
  let passed = 0
  main.resetRemoteHold()
  main.resetLostLeads()
  resetLineageCache()
  main.lineageSeam.coordinatorRoot = root
  main.lineageSeam.ownersFile = join(dir, 'owners.json')
  main.lineageSeam.passed = () => { passed++ }
  lineageFiles.terminalDirs = join(dir, 'terminal-dirs.json')
  main.lostSeam.shownFile = join(dir, 'leads-shown.json')
  main.lostSeam.run = (async (args: string[]) => { lostCalls.push(args); return args[1] === 'run-list' ? { runs: [] } : { workers: [] } }) as never
  // Orca's records: alpha's run dispatched the new lead; the lead started its own worker (Orca's parent pane).
  main.lineageSeam.run = (async (args: string[]) => {
    if (args[0] === 'terminal' && args[1] === 'list') {
      await new Promise<void>((r) => gates.push(r))
      return { terminals: ['coord', 'known', 'new', 'child', 'mine'].map((leaf) => ({ handle: `term-${leaf}`, tabId: 'p', leafId: leaf })) }
    }
    if (args[1] === 'run-list') return { runs: [{ id: RUN, coordinator_handle: 'term-coord' }] }
    if (args[1] === 'worker-list') return { workers: [{ terminal: 'term-new', state: 'running', terminalState: 'active', taskId: 'task_new', dispatchId: 'ctx_new' }], page: { hasMore: false } }
    throw new Error(`unexpected orca ${args.join(' ')}`)
  }) as never
  const wt = (key: string, path: string, agents: object[]) => ({ identity: { key }, displayName: key, repo: 'shop', branch: `refs/heads/${key}`, path, liveTerminalCount: agents.length, agents })
  const ps = async () => [
    wt('alpha', join(root, 'alpha'), [{ paneKey: 'p:coord', state: 'working', agentType: 'claude', orcaSessionId: 's-coord' }]),
    // Known: resumed in a new terminal (no parent pane, no dispatch); owners.json remembers it worked for alpha.
    wt('known', '/w/known', [{ paneKey: 'p:known', state: 'working', agentType: 'claude', orcaSessionId: 's-known' }]),
    // Brand new: dispatched by alpha a moment ago; no owner record, no parent pane. Its worker nests under it.
    wt('new', '/w/new', [{ paneKey: 'p:new', state: 'working', agentType: 'claude', orcaSessionId: 's-new' }, { paneKey: 'p:child', state: 'working', agentType: 'claude', orcaSessionId: 's-child', parentPaneKey: 'p:new' }]),
    // A chat of your own: nobody dispatched it.
    wt('mine', '/w/mine', [{ paneKey: 'p:mine', state: 'waiting', agentType: 'claude', orcaSessionId: 's-mine' }])
  ] as main.PsWorktree[]
  const orca = { host: { call: async () => ({ workspaces: [], truncated: false }) }, log: () => {} }
  const snapshot = () => main.snapshot(orca as never, ps, () => {}, false, () => null)
  try {
    const before = await snapshot()
    assert.equal(before.ready, false)
    const flag = new Map(before.rows.flatMap((r) => r.agents.map((a) => [a.paneKey, a.provisional === true])))
    assert.deepEqual(Object.fromEntries(flag), { 'p:known': false, 'p:new': true, 'p:child': true, 'p:mine': true }, 'only what the runs alone can place is provisional')
    assert.ok(!before.rows.some((r) => r.agents.some((a) => a.paneKey === 'p:coord')), 'the coordinator session is placed by its membership, not as a row')
    assert.equal(lostCalls.length, 0, 'the lost-lead scan waits for the first lineage pass')

    // The panel within its wait: the known agent drawn under alpha at once; nothing under You; the held ones absent.
    const held = heldBack(before, true)
    assert.equal(held.held, 3)
    assert.equal(held.empty, false, 'something to draw: no loader')
    const early = drawn(held.snap)
    assert.deepEqual(Object.fromEntries(early), { 'p:known': 'alpha' })
    // After the wait (8 s) with no lineage yet, everything draws as it is, as before this change.
    assert.deepEqual(Object.fromEntries(drawn(heldBack(before, false).snap)), { 'p:known': 'alpha', 'p:new': 'you', 'p:child': 'you', 'p:mine': 'you' })

    gates.forEach((open) => open())
    for (let i = 0; i < 400 && passed < 1; i++) await new Promise((r) => setTimeout(r, 5))
    assert.equal(passed, 1, 'the lineage pass landed')
    const after = await snapshot()
    assert.equal(after.ready, true)
    assert.ok(after.rows.every((r) => r.agents.every((a) => a.provisional === undefined)), 'nothing is provisional once the lineage landed')
    const shown = heldBack(after, true)
    assert.equal(shown.held, 0)
    const final = drawn(shown.snap)
    assert.deepEqual(Object.fromEntries(final), { 'p:known': 'alpha', 'p:new': 'alpha', 'p:child': 'alpha', 'p:mine': 'you' })
    assert.deepEqual(placement(after).get('p:child'), ['alpha', 'p:new'], 'the worker nests under the new lead')
    // Every agent drawn early is drawn in the same place, with the same lead, once the lineage is in.
    for (const [pane, where] of early) {
      assert.equal(final.get(pane), where, `${pane} did not move`)
      assert.deepEqual(placement(after).get(pane), placement(held.snap).get(pane), `${pane} kept its lead`)
    }
    // The lost-lead scan starts with the snapshot after the lineage landed.
    assert.ok(lostCalls.some((c) => c[1] === 'run-list'), 'the lost-lead scan started after the lineage')
  } finally {
    main.resetRemoteHold()
    main.resetLostLeads()
    resetLineageCache()
    Object.assign(main.lineageSeam, savedLineage)
    Object.assign(main.lostSeam, savedLost)
    Object.assign(lineageFiles, savedFiles)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the panel keeps its loader only when every row it has is held back', () => {
  const agent = (paneKey: string, provisional?: boolean) => ({ paneKey, coordinator: 'you', leadPane: null, parentPane: null, orcaSession: null, workingMode: null, state: 'working', dispatch: null, terminal: null, ...(provisional ? { provisional } : {}) })
  const snap = (agents: object[], coordinators: object[] = []) => ({ rows: [{ id: 'w', name: 'w', repo: 'r', path: '/w', branch: 'b', agents }], coordinators, source: 'cli', capacity: null, ready: false }) as unknown as Snapshot
  assert.deepEqual([heldBack(snap([agent('a', true)]), true)].map((h) => [h.held, h.empty, h.snap.rows.length]), [[1, true, 0]], 'all held: the loader')
  assert.deepEqual([heldBack(snap([agent('a', true), agent('b')]), true)].map((h) => [h.held, h.empty, h.snap.rows[0].agents.map((a) => a.paneKey)]), [[1, false, ['b']]])
  assert.equal(heldBack(snap([agent('a', true)], [{ key: 'alpha', name: 'alpha', repos: [], workspaceId: null }]), true).empty, false, 'a coordinator to draw: no loader')
  assert.equal(heldBack(snap([agent('a', true)]), false).held, 0, 'after the wait nothing is held')
  const lost = { ...snap([]), lostLeads: [{ dispatchId: 'd', coordinator: 'you', provisional: true }, { dispatchId: 'e', coordinator: 'alpha' }] } as unknown as Snapshot
  assert.deepEqual(heldBack(lost, true).snap.lostLeads?.map((l) => l.dispatchId), ['e'], 'a lost lead placed under You before the lineage waits too')
})

test('lost leads placed under You are provisional only while the lineage is pending', () => {
  const l = (coordinator: string): LostLead => ({ dispatchId: coordinator, runId: 'r', taskId: 't', coordinator, title: 't', agentType: 'claude', worktreeId: '', path: null, repo: 'r', lostAt: 1, sender: null })
  assert.deepEqual(main.withProvisionalLost([l('you'), l('alpha')], true).map((x) => x.provisional ?? false), [true, false])
  assert.deepEqual(main.withProvisionalLost([l('you')], false).map((x) => x.provisional ?? false), [false])
})

test('provisional is the pending lineage\'s unplaced you: without owners.json, through a held lead, and never once the lineage loaded', () => {
  const alpha: CoordinatorInfo = { key: 'alpha', name: 'alpha', repos: [], about: '', dir: '/c/alpha', workspaceId: null, sessions: { version: 1, current: null, members: [] } }
  const a = (paneKey: string, orcaSession: string, parentPane: string | null = null) => ({ paneKey, orcaSession, parentPane, agentType: 'claude' })
  const rows = [
    { id: 'w1', path: '/w/1', agents: [a('p:lead', 's-lead'), a('p:worker', 's-worker')] },
    { id: 'w2', path: '/c/alpha', agents: [a('p:infolder', 's-infolder')] },
    { id: 'w3', path: '/w/3', agents: [a('p:sub', 's-sub', 'p:worker')] }
  ] as unknown as WorkspaceRow[]
  const pending: Lineage = { dispatcherOf: new Map(), paneOf: new Map(), pending: true }
  const flags = (owners: Owners, lineage = pending) => Object.fromEntries(assignCoordinators(rows, [alpha], lineage, owners).flatMap((r) => r.agents.map((x) => [x.paneKey, `${x.coordinator}${x.leadPane ? `>${x.leadPane}` : ''}${x.provisional ? ' (provisional)' : ''}`])))
  // No owners.json: only the folder places anything before the lineage; a sub-agent of an unplaced parent waits with it.
  assert.deepEqual(flags({}), { 'p:lead': 'you (provisional)', 'p:worker': 'you (provisional)', 'p:infolder': 'alpha', 'p:sub': 'you>p:worker (provisional)' })
  // The worker is remembered under the lead, which is not: it waits for its lead rather than show as a root and then move.
  const owners: Owners = { 's-worker': { coordinator: 'alpha', leadSession: 's-lead' } }
  assert.deepEqual(flags(owners), { 'p:lead': 'you (provisional)', 'p:worker': 'alpha>p:lead (provisional)', 'p:infolder': 'alpha', 'p:sub': 'alpha>p:worker (provisional)' })
  // Both remembered: everything is placed at once.
  assert.deepEqual(flags({ ...owners, 's-lead': { coordinator: 'alpha', leadSession: null } }), { 'p:lead': 'alpha', 'p:worker': 'alpha>p:lead', 'p:infolder': 'alpha', 'p:sub': 'alpha>p:worker' })
  // The lineage loaded: 'you' is final, nothing is provisional.
  assert.deepEqual(flags({}, { dispatcherOf: new Map(), paneOf: new Map() }), { 'p:lead': 'you', 'p:worker': 'you', 'p:infolder': 'alpha', 'p:sub': 'you>p:worker' })
})
