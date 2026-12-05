// Right-click > Remove worktree on an "Asleep · Restore" row (a lead Orca gave up on): the row finds
// its worktree (rows are `identity:wt2:…`, lost leads carry Orca's `<repoId>::<path>`), a removal
// that runs hides the leads it closes instead of offering them for Restore, and a removal that fails
// says why on a row the person still sees.
import { assert, test } from 'orca/testing'
import { findLostLeads, leadsOfWorktree, markDismissed, type LeadLedger } from './lost-leads.ts'
import { COORDINATORS, LIVE, NEWEST, NOW, OWNERS, RETAINED, RUNS, SHOWN, TASKS } from './lost-leads-fixture.ts'
import { leadInWorktree, pathOfWorktreeId, samePath, worktreeRowOf } from './rank.ts'
import { emptyUi as closedUi, failedStatus, lostMenuPlan, removalFollowers, render } from './view.ts'
/** These tests read sleeping coordinators' rows, so their UI keeps the "Sleeping coordinators" line open. */
const emptyUi = () => ({ ...closedUi(), sleepingOpen: true })
import { lostLeadsOf, lostWhileRemoving, withRemoving, type Removal } from './worker.ts'
import type { AgentInfo, LostLead, Snapshot, WorkspaceRow } from './protocol.ts'

/** Orca's CLI as it answered the morning of the restart (the same fixture src/lost-leads.test.ts replays). */
const fakeOrca = async (args: string[]): Promise<any> => {
  const [, verb] = args
  const flag = (name: string) => args[args.indexOf(name) + 1]
  if (verb === 'run-list') return { runs: RUNS }
  if (verb === 'worker-list') return { workers: (args.includes('--terminal-state') ? RETAINED : NEWEST)[flag('--run')] ?? [], page: { hasMore: false } }
  if (verb === 'worker-show') return SHOWN[flag('--dispatch')] ?? { dispatch: { id: flag('--dispatch'), followUpOf: null }, worker: { state: 'succeeded' } }
  if (verb === 'task-list') return { tasks: TASKS[flag('--run')] ?? [] }
  throw new Error(`unexpected orca ${args.join(' ')}`)
}
const runs = RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle }))
const ctx = (ledger: LeadLedger = {}) => ({ ledger, owners: OWNERS, coordinators: COORDINATORS, runs, live: LIVE })
const lostNow = async (ledger: LeadLedger = {}) => lostLeadsOf(await findLostLeads(fakeOrca, ledger, new Map(), NOW, undefined, () => true), ctx(ledger))

const DES_326 = '/Users/cagatay/orca/workspaces/mono/des-326-edit-courses-through-an-ai-chat-conversation'
const DES_340 = '/Users/cagatay/orca/workspaces/mono/des-340-super-admin-permissions'
const ACME_DIR = '/Users/cagatay/orca/coordinators/acme'

const agent = (paneKey: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ summary: null, paneKey, workingMode: null, coordinator: 'acme', leadPane: null, parentPane: null, orcaSession: null, dispatch: null, terminal: `term_${paneKey}`, question: null, state: 'done', title: paneKey, agentType: 'claude', live: true, ...over } as unknown as AgentInfo)
const row = (id: string, path: string, over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id, name: path.split('/').pop()!, branch: 'me/x', repo: 'mono', path, main: false, agents: [], state: 'done', priority: 'P2', card: null, parentId: null, liveTerminals: 0, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over } as unknown as WorkspaceRow)
/** A worktree as the sidebar keys it: `identity:` and Orca's wt2 key, never the `<repoId>::<path>` of a worker. */
const des326 = (over: Partial<WorkspaceRow> = {}) => row('identity:wt2:local:7f0c2a', DES_326, over)

test('a lost lead finds its worktree row by path, with the ids Orca really gives', async () => {
  const lost = await lostNow()
  const lead = lost.find((l) => l.dispatchId === 'ctx_854b9659323f')!
  assert.equal(lead.worktreeId, `54d0690a-7615-451a-8a76-8fad845ae9a9::${DES_326}`, 'Orca’s worker worktreeId')
  const rows = [des326(), row('identity:wt2:local:aa11', DES_340), row('identity:wt2:local:main', '/Users/cagatay/orca/workspaces/mono/main', { main: true })]
  assert.notEqual(lead.worktreeId, rows[0].id, 'the two never share an id')
  assert.equal(worktreeRowOf(rows, lead)?.id, 'identity:wt2:local:7f0c2a')
  assert.equal(worktreeRowOf(rows, lost.find((l) => l.dispatchId === 'ctx_101c091b0a28')!)?.id, 'identity:wt2:local:aa11')
  // The menu offers what the row allows: Priority, Open PR, Remove worktree.
  const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'merged', checks: null }
  const plan = lostMenuPlan(lead, lost, 'acme', worktreeRowOf([des326({ pr })], lead))
  assert.deepEqual(plan.workspace, { id: 'identity:wt2:local:7f0c2a', priority: 'P2', pr: { number: 7, url: pr.url }, canRemove: true })
  assert.ok(!('noWorktree' in plan), 'no reason line in the menu')
  // No row of that path (the worktree is not in Orca): said.
  assert.equal(worktreeRowOf([row('identity:wt2:local:aa11', DES_340)], lead), undefined)
  const none = lostMenuPlan(lead, lost, 'acme', undefined)
  assert.equal(none.workspace, null)
  assert.ok(!('noWorktree' in none), 'no reason line when its worktree is not in Orca: just Restore and Dismiss')
  assert.equal(none.dismiss, true)
})

test('the match is by path whichever id or path a lead has, and a coordinator’s folder is no worktree', () => {
  const wt = { id: 'identity:wt2:local:7f0c2a', path: DES_326 }
  assert.equal(pathOfWorktreeId(`d7573291::${DES_326}`), DES_326)
  assert.equal(pathOfWorktreeId(`ledger::${DES_326}`), DES_326, 'the ledger-only form')
  assert.equal(pathOfWorktreeId(''), null)
  assert.equal(pathOfWorktreeId('no-separator'), null)
  assert.ok(samePath('/a/b/', '/a/b'), 'a trailing slash is the same folder')
  assert.ok(!samePath(null, null) && !samePath('/a', null) && !samePath('', ''))
  // Its own path; a worktreeId alone (no path); the path with a slash; a ledger-only lead with ''.
  assert.ok(leadInWorktree({ worktreeId: `r::${DES_326}`, path: DES_326 }, wt))
  assert.ok(leadInWorktree({ worktreeId: `r::${DES_326}`, path: null }, wt))
  assert.ok(leadInWorktree({ worktreeId: '', path: `${DES_326}/` }, wt))
  assert.ok(leadInWorktree({ worktreeId: wt.id, path: null }, { id: wt.id, path: null }), 'an equal id')
  assert.ok(!leadInWorktree({ worktreeId: `r::${DES_340}`, path: DES_340 }, wt))
  assert.ok(!leadInWorktree({ worktreeId: '', path: null }, wt), 'no path and no id: nothing says where it ran')
  assert.ok(!leadInWorktree({ worktreeId: '', path: DES_326 }, { id: 'x', path: null }))
  // A coordinator's folder rows (folderOf) are never a lead's worktree.
  assert.equal(worktreeRowOf([row('folder:acme', ACME_DIR, { folderOf: 'acme' })], { worktreeId: '', path: ACME_DIR }), undefined)
  // A paired host's row on the same path is never it: a lost lead is always this machine's.
  const hosted = row('remote:caca:wt', DES_326, { host: { id: 'runtime:env-caca', name: 'caca', stale: false } })
  assert.equal(worktreeRowOf([hosted], { worktreeId: `r::${DES_326}`, path: DES_326 }), undefined)
  assert.equal(worktreeRowOf([hosted, row(wt.id, DES_326)], { worktreeId: `r::${DES_326}`, path: DES_326 })?.id, wt.id)
})

test('a lead that ran in a coordinator’s folder keeps Dismiss, with no worktree actions and no reason line', async () => {
  const lost = await lostNow()
  const inFolder = lost.find((l) => l.dispatchId === 'ctx_9526d848b6a9')!
  assert.equal(inFolder.path, ACME_DIR)
  assert.equal(inFolder.folder, 'acme', 'the worker knows whose folder it was')
  assert.equal(lost.find((l) => l.dispatchId === 'ctx_854b9659323f')!.folder, undefined, 'a worktree is no folder')
  // Even with a row standing on that folder's path: nothing to act on.
  const folderRow = row('identity:wt2:local:f', ACME_DIR, { folderOf: 'acme' })
  for (const r of [undefined, folderRow, row('identity:wt2:local:g', ACME_DIR)]) {
    const plan = lostMenuPlan(inFolder, lost, 'acme', r)
    assert.equal(plan.workspace, null, 'no Priority, Open PR or Remove worktree')
    assert.ok(!('noWorktree' in plan), 'no reason line for a coordinator’s folder either')
    assert.equal(plan.dismiss, true)
  }
})

test('while a worktree is removed, the leads that appear lost in it stay hidden; the ones already shown stay, and other worktrees are untouched', async () => {
  const lost = await lostNow()
  const here = lost.filter((l) => l.path === DES_326)
  const other = lost.filter((l) => l.path !== DES_326)
  assert.ok(here.length && other.length)
  const removal = (shown: string[] = []): Removal => ({ id: 'identity:wt2:local:7f0c2a', path: DES_326, shown: new Set(shown), row: des326() })
  assert.deepEqual(lostWhileRemoving(lost, [removal()]).map((l) => l.dispatchId), other.map((l) => l.dispatchId), 'none of its leads, the others all')
  assert.deepEqual(lostWhileRemoving(lost, []), lost, 'no removal: all')
  // Already on screen when it started: stays, drawing the removal's progress (the panel mirrors it on that row).
  assert.deepEqual(lostWhileRemoving(lost, [removal([here[0].dispatchId])]).filter((l) => l.path === DES_326).map((l) => l.dispatchId), [here[0].dispatchId])
  // By worktreeId alone, too (no path on it).
  const noPath = { ...here[0], path: null }
  assert.deepEqual(lostWhileRemoving([noPath], [removal()]), [])
  // A lead with no worktree at all is no part of any removal.
  assert.deepEqual(lostWhileRemoving([{ ...here[0], worktreeId: '', path: null }], [removal()]).length, 1)
})

test('the row being removed stays on screen as it was, with the agents its closed sessions took, until the removal ends', () => {
  const lead = agent('pane-lead')
  const worker = agent('pane-worker')
  const before = des326({ agents: [lead, worker], liveTerminals: 2 })
  const other = row('identity:wt2:local:aa11', DES_340, { agents: [agent('pane-other')] })
  const closing = { id: before.id, row: before }
  // Sessions closed: Orca lists the worktree with no agents (or not at all). The agents come back, from before.
  const emptied = des326({ agents: [], liveTerminals: 0 })
  const shown = withRemoving([emptied, other], [closing])
  assert.deepEqual(shown.find((r) => r.id === before.id)!.agents.map((a) => a.paneKey), ['pane-lead', 'pane-worker'])
  assert.equal(shown.find((r) => r.id === before.id)!.liveTerminals, 0, 'what Orca says now is kept; only the agents return')
  assert.deepEqual(shown.find((r) => r.id === other.id), other, 'another worktree is as it was')
  assert.deepEqual(withRemoving([other], [closing]).map((r) => r.id), [other.id, before.id], 'a worktree Orca no longer lists: its row from before')
  // One agent closed so far: it comes back, the one still open is not doubled.
  const half = withRemoving([des326({ agents: [worker] })], [closing])[0]
  assert.deepEqual(half.agents.map((a) => a.paneKey).sort(), ['pane-lead', 'pane-worker'])
  // Nothing being removed: the rows themselves.
  const rows = [emptied, other]
  assert.equal(withRemoving(rows, []), rows)
})

test('after a removal, the leads of that path are dismissed: lost ones, live ones the ledger knows, and ledger-only leads with no worktreeId', async () => {
  const rec = (id: string, path: string | null, over: Partial<LeadLedger[string]> = {}): LeadLedger[string] => ({ dispatchId: id, runId: 'run', taskId: 't', coordinator: 'acme', coordinatorHandle: 'term_c', coordinatorPane: 'tab:l', title: id, agentType: 'claude', path, paneKey: 'pk', orcaSession: 's', seen: '2026-11-30', ...over })
  const lost = await lostNow()
  const wt = { id: 'identity:wt2:local:7f0c2a', path: DES_326 }
  const lostHere = lost.filter((l) => l.path === DES_326)
  assert.ok(lostHere.length > 0)
  // A live lead (in the ledger, no lost row yet), and a ledger-only lost lead whose worktreeId is ''.
  const ledgerOnly: LostLead = { ...lostHere[0], dispatchId: 'ledger-only', worktreeId: '', path: `${DES_326}/` }
  const ledger: LeadLedger = { live: rec('live', DES_326), 'ledger-only': rec('ledger-only', DES_326), other: rec('other', DES_340), nowhere: rec('nowhere', null), old: rec('old', DES_326, { dismissedAt: '2026-11-29' }) }
  const found = leadsOfWorktree([...lost, ledgerOnly], ledger, wt)
  assert.deepEqual(found.map((l) => l.dispatchId).sort(), [...lostHere.map((l) => l.dispatchId), 'ledger-only', 'live'].sort(), 'each once; not another path, not an unknown one, not one dismissed before')
  // Dismissed, none of them comes back: the sidebar's lost list (from the same scan) no longer has them.
  const after = markDismissed(ledger, found, '2026-12-02')
  const rescanned = lostLeadsOf(await findLostLeads(fakeOrca, after, new Map(), NOW, undefined, () => true), ctx(after))
  assert.deepEqual(rescanned.filter((l) => l.path === DES_326), [], 'no Asleep row for that worktree remains')
  assert.equal(rescanned.length, lost.length - lostHere.length, 'the others stay')
  assert.equal(after.other.dismissedAt, undefined)
  assert.equal(after.live.dismissedAt, '2026-12-02')
  assert.equal(after['ledger-only'].dismissedAt, '2026-12-02')
})

test('a removal that fails is told on rows the person still sees: the clicked row, and the lost rows its closed sessions left', async () => {
  const lost = await lostNow()
  const here = lost.filter((l) => l.path === DES_326)
  const wt = des326()
  const target = 'agent:pane-lead'
  // A lead closed by the removal is not lost yet when the panel asks: the worker names it.
  const keys = removalFollowers(lost, wt, ['live-lead'], target)
  assert.deepEqual(keys.sort(), [...here.map((l) => `agent:lost:${l.dispatchId}`), 'agent:lost:live-lead'].sort())
  assert.ok(!removalFollowers(lost, wt, [], `agent:lost:${here[0].dispatchId}`).includes(`agent:lost:${here[0].dispatchId}`), 'never the row it is already on')
  assert.deepEqual(removalFollowers(lost, row('identity:wt2:local:aa11', DES_340), [], target), lost.filter((l) => l.path === DES_340).map((l) => `agent:lost:${l.dispatchId}`), 'only that worktree’s')
  // The reason, on one of those lost rows, is what the person reads there instead of "Asleep · Restore".
  const snap = { rows: [], source: 'cli', capacity: null, ready: true, lostLeads: lost, coordinators: COORDINATORS.map((c) => ({ key: c.key, name: c.key, repos: [], workspaceId: `folder:${c.key}`, session: null })) } as unknown as Snapshot
  const ui = emptyUi()
  const failed = failedStatus('The archive hook exited with code 1', 'Not removed')
  for (const key of keys) ui.status.set(key, failed)
  const main = render(snap, ui).main
  const rowOf = (id: string) => main.slice(main.indexOf(`data-menu="agent:lost:${id}"`), main.indexOf(`data-menu="agent:lost:${id}"`) + 1500)
  assert.ok(rowOf(here[0].dispatchId).includes('archive hook exited with code 1'), 'the reason is on the lost row')
  assert.ok(!rowOf(here[0].dispatchId).includes('Asleep · Restore'), 'in place of Asleep · Restore')
  // While it runs, the same keys show Removing…, so no row of that worktree offers Restore.
  const pending = emptyUi()
  for (const key of keys) pending.status.set(key, { text: 'Removing…', tone: 'pending' })
  const busy = render(snap, pending).main
  const busyRow = busy.slice(busy.indexOf(`data-menu="agent:lost:${here[0].dispatchId}"`), busy.indexOf(`data-menu="agent:lost:${here[0].dispatchId}"`) + 1500)
  assert.ok(busyRow.includes('Removing…') && !busyRow.includes('Asleep · Restore'))
})

test('the clicked row keeps showing Removing… while its sessions are closed, and no lost row takes its place', () => {
  const before = des326({ agents: [agent('pane-lead', { title: 'DES-326 chat editor' })], liveTerminals: 1 })
  const closed = des326({ agents: [], liveTerminals: 0 })
  const coordinators = COORDINATORS.map((c) => ({ key: c.key, name: c.key, repos: [], workspaceId: `folder:${c.key}`, session: null }))
  const ui = emptyUi()
  ui.status.set('agent:pane-lead', { text: 'Removing…', tone: 'pending' })
  const draw = (rows: WorkspaceRow[]) => render({ rows, source: 'cli', capacity: null, ready: true, coordinators } as unknown as Snapshot, ui).main
  assert.ok(!draw([closed]).includes('DES-326 chat editor'), 'without the hold, the row is gone and the status with it')
  const held = draw(withRemoving([closed], [{ id: before.id, row: before }]))
  assert.ok(held.includes('DES-326 chat editor') && held.includes('Removing…'), 'held: the row and its progress')
})
