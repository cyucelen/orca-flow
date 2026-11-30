// Umbrella leads (src/umbrella.ts), on the case that asked for them: the "Northwind print feedback
// triage" lead, running in the acme coordinator's folder, asked for worktrees, and the coordinator
// started three build leads (ACME-4354, ACME-4286, ACME-4225). Linked, unlinked, refused, followed
// through Restore, dangling, and carried on the snapshot's agents (AgentInfo.umbrellaPane).
import { assert, test } from 'orca/testing'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LeadLedger } from './lost-leads.ts'
import type { AgentInfo, WorkspaceRow } from './protocol.ts'
import { buildsOf, currentDispatch, describeLead, emptyUmbrellas, link, linkOf, linkPanes, readUmbrellas, refreshUmbrellas, umbrellaPanes, unlink, unlinkPane, UmbrellaError, withUmbrellas, writeUmbrellas, liveLeadsOf, type Umbrellas } from './umbrella.ts'
import { umbrellaRows } from './worker.ts'

const NOW = new Date('2026-11-30T11:00:00Z')
const agent = (paneKey: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ paneKey, workingMode: null, coordinator: 'acme', leadPane: null, parentPane: null, orcaSession: `s-${paneKey}`, dispatch: 'open', terminal: `term_${paneKey}`, question: null, state: 'working', title: paneKey, agentType: 'claude', live: true, summary: null, ...over })
const row = (name: string, agents: AgentInfo[], over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id: name, name, branch: name, repo: 'mono', path: `/w/mono/${name}`, main: false, agents, state: 'working', priority: null, card: null, parentId: null, liveTerminals: 1, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over })

/** The acme folder holds the triage lead; each build lead has its own worktree. */
const ROWS = [
  row('acme', [agent('coord', { dispatch: null }), agent('triage', { title: 'Northwind print feedback triage' })], { path: '/c/acme' }),
  row('acme-4354', [agent('b4354', { title: 'ACME-4354 print margins' })], { pr: { number: 6400, url: 'https://x/6400', state: 'open', checks: 'pending' } }),
  row('acme-4286', [agent('b4286', { title: 'ACME-4286 logo size', state: 'waiting' })]),
  row('acme-4225', [agent('b4225', { title: 'ACME-4225 footer', live: false })])
]
const DISPATCH = new Map([['triage', 'ctx_triage'], ['b4354', 'ctx_4354'], ['b4286', 'ctx_4286'], ['b4225', 'ctx_4225']])
const d = (dispatch: string) => ({ dispatch, session: null })
const ctx = (ledger: LeadLedger = {}) => ({ ledger, by: 'dispatch', now: NOW })

/** The coordinator linked each build lead under the triage lead as it started it. */
const linked = (ledger: LeadLedger = {}): Umbrellas => ['ctx_4354', 'ctx_4286', 'ctx_4225'].reduce((s, id, i) => link(s, d(id), d('ctx_triage'), { ...ctx(ledger), now: new Date(NOW.getTime() + i * 1000) }), emptyUmbrellas())

test('link records the build lead under its umbrella, keyed by its dispatch; linking again moves it, unlink removes it', () => {
  const store = linked()
  assert.deepEqual(Object.keys(store.links), ['ctx_4354', 'ctx_4286', 'ctx_4225'])
  assert.deepEqual(store.links.ctx_4354, { child: d('ctx_4354'), umbrella: d('ctx_triage'), by: 'dispatch', at: '2026-11-30T11:00:00.000Z', seen: '2026-11-30' })
  assert.deepEqual(buildsOf(store, d('ctx_triage'), {}).map((l) => l.child.dispatch), ['ctx_4354', 'ctx_4286', 'ctx_4225'])
  // A lead with no dispatch (the user made it) is named by its Orca session.
  const bySession = link(store, { dispatch: null, session: 's-mine' }, d('ctx_triage'), ctx())
  assert.ok(bySession.links['session:s-mine'])
  // Moved under another lead: one link per child.
  const moved = link(store, d('ctx_4286'), d('ctx_4354'), ctx())
  assert.equal(Object.values(moved.links).filter((l) => l.child.dispatch === 'ctx_4286').length, 1)
  assert.equal(linkOf(moved, d('ctx_4286'), {})![1].umbrella.dispatch, 'ctx_4354')
  const { store: after, removed } = unlink(moved, d('ctx_4286'), {})
  assert.equal(removed!.umbrella.dispatch, 'ctx_4354')
  assert.equal(linkOf(after, d('ctx_4286'), {}), null)
  assert.equal(unlink(after, d('ctx_4286'), {}).removed, null, 'unlinking an unlinked lead changes nothing')
})

test('link refuses a lead under itself and any loop, also through Restore and by Orca session', () => {
  const store = linked()
  assert.throws(() => link(store, d('ctx_triage'), d('ctx_triage'), ctx()), (e: unknown) => e instanceof UmbrellaError && /its own umbrella/.test(e.message))
  // The triage lead under one of its own builds: a loop.
  assert.throws(() => link(store, d('ctx_triage'), d('ctx_4354'), ctx()), /ctx_4354 is already under ctx_triage: linking ctx_triage under it would make a loop/)
  // Two levels down: A under B under C, then C under A.
  const deep = link(store, d('ctx_x'), d('ctx_4354'), ctx())
  assert.throws(() => link(deep, d('ctx_triage'), d('ctx_x'), ctx()), /loop/)
  // The same lead after Restore (a new dispatch) is still itself.
  const ledger = { ctx_triage: { restoredAs: 'ctx_triage2' } } as unknown as LeadLedger
  assert.throws(() => link(store, d('ctx_triage2'), d('ctx_4354'), ctx(ledger)), /loop/)
  assert.throws(() => link(store, d('ctx_triage2'), d('ctx_triage'), ctx(ledger)), /its own umbrella/)
  // And by Orca session.
  const sessions = link(emptyUmbrellas(), { dispatch: 'ctx_a', session: 's-a' }, { dispatch: null, session: 's-b' }, ctx())
  assert.throws(() => link(sessions, { dispatch: null, session: 's-b' }, { dispatch: null, session: 's-a' }, ctx()), /loop/)
  assert.throws(() => link(store, { dispatch: null, session: null }, d('ctx_triage'), ctx()), /no dispatch or Orca session/)
})

test('the snapshot nests each live build lead under its live umbrella; Up next rows keep their own panes', () => {
  const rows = withUmbrellas(ROWS, linked(), DISPATCH, {})
  const by = new Map(rows.flatMap((r) => r.agents).map((a) => [a.paneKey, a]))
  assert.equal(by.get('b4354')!.umbrellaPane, 'triage')
  assert.equal(by.get('b4286')!.umbrellaPane, 'triage')
  assert.equal('umbrellaPane' in by.get('b4225')!, false, 'a closed build lead gets nothing')
  assert.equal('umbrellaPane' in by.get('triage')!, false)
  assert.equal('umbrellaPane' in by.get('coord')!, false)
  assert.equal(withUmbrellas(ROWS, emptyUmbrellas(), DISPATCH, {}), ROWS, 'no links: the rows as they were')
})

test('a link survives Restore: both leads are found under their new dispatches along the restoredAs chain', () => {
  const store = linked()
  // The triage lead was restored twice, ACME-4354 once; each came back in a new pane under a new dispatch.
  const ledger = { ctx_triage: { restoredAs: 'ctx_t2' }, ctx_t2: { restoredAs: 'ctx_t3' }, ctx_4354: { restoredAs: 'ctx_4354b' } } as unknown as LeadLedger
  assert.equal(currentDispatch('ctx_triage', ledger), 'ctx_t3')
  const rows = [row('acme', [agent('triage-new', { orcaSession: 's-triage' })]), row('acme-4354', [agent('b4354-new', { orcaSession: 's-b4354' })])]
  const dispatchIdOf = new Map([['triage-new', 'ctx_t3'], ['b4354-new', 'ctx_4354b']])
  assert.equal(withUmbrellas(rows, store, dispatchIdOf, ledger)[1].agents[0].umbrellaPane, 'triage-new')
  // A loop in the ledger itself does not hang.
  assert.equal(currentDispatch('ctx_a', { ctx_a: { restoredAs: 'ctx_b' }, ctx_b: { restoredAs: 'ctx_a' } } as unknown as LeadLedger), 'ctx_a')
})

test('the sidebar rolls links forward to the live dispatch and session, dates them, and forgets old ones', () => {
  const store = linked()
  const ledger = { ctx_triage: { restoredAs: 'ctx_t2' } } as unknown as LeadLedger
  // The triage lead was restored (ledger); ACME-4354 was continued by its coordinator's mail (same session, new dispatch).
  const rows = [row('acme', [agent('triage', { orcaSession: 's-triage' })]), row('acme-4354', [agent('b4354', { orcaSession: 's-4354' })])]
  const first = refreshUmbrellas(store, liveLeadsOf(rows, new Map([['triage', 'ctx_t2'], ['b4354', 'ctx_4354']])), ledger, '2026-12-01')!
  assert.deepEqual(first.links.ctx_4354, { child: { dispatch: 'ctx_4354', session: 's-4354' }, umbrella: { dispatch: 'ctx_t2', session: 's-triage' }, by: 'dispatch', at: '2026-11-30T11:00:00.000Z', seen: '2026-12-01' })
  assert.deepEqual(first.links.ctx_4286.umbrella, { dispatch: 'ctx_t2', session: 's-triage' }, 'a closed child still follows its umbrella forward')
  assert.equal(first.links.ctx_4286.seen, '2026-11-30', 'not seen with both ends live')
  // A follow-up dispatch on the same conversation: found by session, re-keyed to the new dispatch.
  const followUp = refreshUmbrellas(first, liveLeadsOf(rows, new Map([['triage', 'ctx_t2'], ['b4354', 'ctx_4354f']])), {}, '2026-12-02')!
  assert.deepEqual(Object.keys(followUp.links).sort(), ['ctx_4225', 'ctx_4286', 'ctx_4354f'])
  assert.equal(followUp.links.ctx_4354f.child.session, 's-4354')
  assert.equal(refreshUmbrellas(followUp, liveLeadsOf(rows, new Map([['triage', 'ctx_t2'], ['b4354', 'ctx_4354f']])), {}, '2026-12-02'), null, 'unchanged: nothing to write')
  // Thirty days later nobody was seen: every link goes.
  assert.deepEqual(refreshUmbrellas(followUp, [], {}, '2027-01-15')!.links, {})
})

test('dangling links resolve to no umbrella and never break the tree', () => {
  const store = linked()
  // The umbrella is gone for good (closed, no Restore): its builds show under their coordinator.
  const noUmbrella = ROWS.map((r) => ({ ...r, agents: r.agents.filter((a) => a.paneKey !== 'triage') }))
  assert.ok(withUmbrellas(noUmbrella, store, DISPATCH, {}).flatMap((r) => r.agents).every((a) => !a.umbrellaPane))
  // A child gone for good: the others still nest.
  assert.deepEqual([...umbrellaPanes(store, liveLeadsOf(ROWS, DISPATCH), {})], [['b4354', 'triage'], ['b4286', 'triage']])
  // Links to leads nobody knows, a loop written by hand (the newer link is dropped), a lead whose umbrella resolves to its own pane.
  const hand: Umbrellas = { version: 1, links: {
    ctx_ghost: { child: d('ctx_ghost'), umbrella: d('ctx_nobody'), by: 'user', at: '2026-11-01T00:00:00Z', seen: '2026-11-01' },
    ctx_4354: { child: d('ctx_4354'), umbrella: d('ctx_4286'), by: 'user', at: '2026-11-02T00:00:00Z', seen: '2026-11-02' },
    ctx_4286: { child: d('ctx_4286'), umbrella: d('ctx_4354'), by: 'user', at: '2026-11-03T00:00:00Z', seen: '2026-11-03' },
    ctx_triage: { child: d('ctx_triage'), umbrella: { dispatch: null, session: 's-triage' }, by: 'user', at: '2026-11-04T00:00:00Z', seen: '2026-11-04' }
  } }
  const rows = ROWS.map((r) => ({ ...r, agents: r.agents.map((a) => (a.paneKey === 'triage' ? { ...a, orcaSession: 's-triage' } : a)) }))
  assert.deepEqual([...umbrellaPanes(hand, liveLeadsOf(rows, DISPATCH), {})], [['b4354', 'b4286']])
  // A broken file reads as no links.
  const dir = mkdtempSync(join(tmpdir(), 'umbrella-'))
  try {
    writeFileSync(join(dir, 'bad.json'), '{ not json')
    assert.deepEqual(readUmbrellas(join(dir, 'bad.json')), emptyUmbrellas())
    writeFileSync(join(dir, 'odd.json'), JSON.stringify({ links: { a: { child: {}, umbrella: d('ctx_x') }, b: { child: d('ctx_b'), umbrella: d('ctx_x'), at: '2026-11-30T00:00:00Z' } } }))
    assert.deepEqual(readUmbrellas(join(dir, 'odd.json')).links, { b: { child: d('ctx_b'), umbrella: d('ctx_x'), by: 'user', at: '2026-11-30T00:00:00Z', seen: '2026-11-30' } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('snapshot rows carry umbrellaPane; links roll forward on disk only once the lineage is loaded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'umbrella-'))
  const path = join(dir, 'umbrellas.json')
  try {
    // Nothing linked: nothing written.
    assert.equal(umbrellaRows(ROWS, DISPATCH, {}, true, path), ROWS)
    assert.equal(existsSync(path), false)
    writeUmbrellas(linked(), path)
    const before = readFileSync(path, 'utf8')
    const early = umbrellaRows(ROWS, new Map(), {}, false, path)
    assert.equal(readFileSync(path, 'utf8'), before, 'no lineage yet: read only')
    assert.ok(early.flatMap((r) => r.agents).every((a) => !a.umbrellaPane), 'no lineage: no dispatch to match by')
    const rows = umbrellaRows(ROWS, DISPATCH, {}, true, path)
    assert.equal(rows[1].agents[0].umbrellaPane, 'triage')
    assert.equal(rows[2].agents[0].umbrellaPane, 'triage')
    assert.deepEqual(readUmbrellas(path).links.ctx_4354.child, { dispatch: 'ctx_4354', session: 's-b4354' }, 'the live session is remembered')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the sidebar links and unlinks by pane', () => {
  const dir = mkdtempSync(join(tmpdir(), 'umbrella-'))
  const path = join(dir, 'umbrellas.json')
  const c = { rows: ROWS, dispatchIdOf: DISPATCH, ledger: {}, now: NOW }
  try {
    assert.deepEqual(linkPanes(path, 'b4354', 'triage', c), { ok: true })
    assert.deepEqual(readUmbrellas(path).links.ctx_4354.child, { dispatch: 'ctx_4354', session: 's-b4354' })
    assert.equal(readUmbrellas(path).links.ctx_4354.by, 'user')
    assert.deepEqual(linkPanes(path, 'triage', 'b4354', c), { ok: false, error: 'ctx_4354 is already under ctx_triage: linking ctx_triage under it would make a loop. Unlink one first.' })
    assert.deepEqual(linkPanes(path, 'b4354', 'b4354', c), { ok: false, error: 'A lead cannot be its own umbrella.' })
    assert.equal(linkPanes(path, 'b4225', 'triage', c).ok, false, 'a closed lead is not linked from the menu')
    // A lead started before umbrellas existed: Orca's lineage still names its dispatch.
    assert.deepEqual(linkPanes(path, 'b4286', 'triage', c), { ok: true })
    assert.deepEqual(unlinkPane(path, 'b4354', c), { ok: true, removed: true })
    assert.deepEqual(unlinkPane(path, 'b4354', c), { ok: true, removed: false })
    assert.deepEqual(Object.keys(readUmbrellas(path).links), ['ctx_4286'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('describeLead: an open lead from its row, a closed one from the lead ledger', () => {
  assert.deepEqual(describeLead(d('ctx_4354'), ROWS, DISPATCH, {}), { dispatch: 'ctx_4354', title: 'ACME-4354 print margins', state: 'working', pane: 'b4354', worktree: 'mono/acme-4354', pr: { number: 6400, url: 'https://x/6400', state: 'open', checks: 'pending' } })
  const ledger = { ctx_4225: { title: 'ACME-4225 footer', path: '/w/mono/acme-4225' } } as unknown as LeadLedger
  assert.deepEqual(describeLead(d('ctx_4225'), ROWS, DISPATCH, ledger), { dispatch: 'ctx_4225', title: 'ACME-4225 footer', state: 'closed', pane: null, worktree: 'mono/acme-4225', pr: null })
  assert.equal(describeLead(d('ctx_unknown'), ROWS, DISPATCH, {}).title, 'ctx_unknown')
})
