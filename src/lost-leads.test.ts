// Leads lost in a restart, replayed from this morning's restart (src/lost-leads-fixture.ts): what is
// found, where each shows, which terminal restores it, what Restore sends, and how the sidebar draws it.
import { assert, test } from 'orca/testing'
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { continuedDispatches, findLostLeads, genericTitle, lostInRestart, markDismissed, markRestored, ownRestored, placeAll, placeLostLead, readRecoveredLeads, rememberLeads, repoOf, restartCandidates, RESTART_ERROR, RESTORE_BODY, restoreFits, restoreLead, senderFor, type LeadLedger } from './lost-leads.ts'
import { COORDINATORS, LIVE, NEWEST, NOW, OWNERS, RECOVERED, RETAINED, RUNS, SHOWN, TASKS } from './lost-leads-fixture.ts'
import { emptyUi, lostMenuPlan, lostTip, render } from './view.ts'
import { lostLeadsOf } from './worker.ts'
import type { AgentInfo, Capacity, LostLead, Snapshot, WorkspaceRow } from './protocol.ts'

const ACME = COORDINATORS.find((c) => c.key === 'acme')!
const recovered = new Map(RECOVERED.map((l) => [l.pane, { title: l.title, agentType: l.agent, orcaSession: l.orcaSession }]))

/** Orca's CLI as it answered this morning; every call is recorded. Unknown dispatches have no follow-up. */
function fakeOrca(calls: string[][] = []) {
  return async (args: string[]): Promise<any> => {
    calls.push(args)
    const [, verb] = args
    const flag = (name: string) => args[args.indexOf(name) + 1]
    if (verb === 'run-list') return { runs: RUNS }
    if (verb === 'worker-list') return { workers: (args.includes('--terminal-state') ? RETAINED : NEWEST)[flag('--run')] ?? [], page: { hasMore: false } }
    if (verb === 'worker-show') return SHOWN[flag('--dispatch')] ?? { dispatch: { id: flag('--dispatch'), followUpOf: null }, worker: { state: 'succeeded' } }
    if (verb === 'task-list') return { tasks: TASKS[flag('--run')] ?? [] }
    throw new Error(`unexpected orca ${args.join(' ')}`)
  }
}

/** A lost lead as the sidebar lists it (a bare one; `worktreeId` is its Orca worktree). */
const lead = (id: string, coordinator: string, sender: string | null = 'term_c'): LostLead => ({ dispatchId: id, runId: 'run', taskId: 't', coordinator, title: id, agentType: 'claude', worktreeId: 'wt', path: null, repo: 'acme', lostAt: 1, sender })

const found = () => findLostLeads(fakeOrca(), {}, recovered, NOW)

test('this morning: the five leads Orca abandoned and nobody continued are found, with recognisable titles, and the one whose tab was closed', async () => {
  const leads = await found()
  assert.deepEqual(leads.map((l) => l.dispatchId).sort(), ['ctx_101c091b0a28', 'ctx_3e275e45d0e5', 'ctx_5155b5a99efb', 'ctx_854b9659323f', 'ctx_9526d848b6a9', 'ctx_a2b1f05b1c5e'],
    'ctx_9f52fe54104f (ACME-3971) is left out: its coordinator already continued it as ctx_f0739aeba70a')
  const by = Object.fromEntries(leads.map((l) => [l.dispatchId, l]))
  // Its terminal closed by the operator (process_exited) just before the restart: offered too, as closed.
  assert.equal(by.ctx_3e275e45d0e5.cause, 'closed')
  for (const id of ['ctx_101c091b0a28', 'ctx_5155b5a99efb', 'ctx_854b9659323f', 'ctx_9526d848b6a9', 'ctx_a2b1f05b1c5e']) assert.equal(by[id].cause, 'restart', id)
  assert.equal(by.ctx_854b9659323f.title, 'DES-326 AI chat course editor prototype', 'the recovery file’s title')
  assert.equal(by.ctx_854b9659323f.agentType, 'claude')
  // "Codex ready" says nothing: the task's title is used instead.
  assert.ok(!genericTitle(by.ctx_5155b5a99efb.title, 'codex'), by.ctx_5155b5a99efb.title)
  assert.equal(by.ctx_5155b5a99efb.agentType, 'codex')
  assert.equal(by.ctx_5155b5a99efb.path, '/Users/cagatay/orca/workspaces/orca-flow/provider-account-failover')
  assert.equal(by.ctx_9526d848b6a9.orcaSession, '9cd4c8b4-7120-4fb0-a732-3ba0a8dabd10', 'its Orca session, matched by its old pane')
  for (const l of leads) assert.equal(l.lostAt, Date.parse(SHOWN[l.dispatchId].worker!.updatedAt!))
})

test('detection reads the CLI only, and looks up follow-ups only in a lost lead’s workspace from a later Orca runtime', async () => {
  const calls: string[][] = []
  await findLostLeads(fakeOrca(calls), {}, recovered, NOW)
  assert.ok(calls.every((c) => c[0] === 'orchestration'), 'only orchestration reads')
  const shown = calls.filter((c) => c[1] === 'worker-show').map((c) => c[3])
  // The six candidates, then only the rows started after the restart in their workspaces (not the 60 older ones there).
  assert.ok(shown.length <= 12, `${shown.length} worker-show calls`)
  // ctx_7cc5c0692a4a ran in DES-326's workspace before the restart: it cannot continue the lost lead. (A follow-up, once read, is cached for the worker's life.)
  assert.ok(!shown.includes('ctx_7cc5c0692a4a'), 'older rows in its workspace are not looked up')
})

test('a lead abandoned for another reason, mid-task workers, and ones lost more than three days ago are not offered', async () => {
  // run_af088d1b0388's ctx_08c5466d4fd9 was abandoned by hand (stage "abandoned"), not by the restart.
  assert.deepEqual(restartCandidates(RETAINED.run_af088d1b0388, {}).map((w) => w.dispatchId), [])
  const worker = { ...RETAINED.run_535f116edd5c[0], resource: { ...RETAINED.run_535f116edd5c[0].resource, retainedReason: null } }
  assert.deepEqual(restartCandidates([worker], {}), [], 'not kept open and not a recorded lead: a worker')
  assert.equal(restartCandidates([worker], { [worker.dispatchId!]: {} as never }).length, 1, 'a lead the ledger recorded counts')
  assert.equal((await findLostLeads(fakeOrca(), {}, recovered, NOW + 4 * 86_400_000)).length, 0)
  const s = SHOWN.ctx_854b9659323f
  assert.ok(lostInRestart(s, NOW), 'DES-326 was lost in the restart')
  assert.ok(!lostInRestart({ ...s, worker: { ...s.worker, lastError: 'Terminal closed by operator request.' }, dispatch: { ...s.dispatch, lastFailure: null } }, NOW), 'only Orca’s restart recovery writes RESTART_ERROR')
  assert.equal(s.worker!.lastError, RESTART_ERROR)
})

test('a lead restored here, or continued down a chain of follow-ups, is not lost', async () => {
  assert.deepEqual([...continuedDispatches(new Map([['c', 'b'], ['b', 'a'], ['x', null]]))].sort(), ['a', 'b'])
  const ledger: LeadLedger = { ctx_854b9659323f: { ...({} as LeadLedger[string]), dispatchId: 'ctx_854b9659323f', runId: 'run_535f116edd5c', coordinator: 'acme', restoredAs: 'ctx_new' } as LeadLedger[string] }
  assert.ok(!(await findLostLeads(fakeOrca(), ledger, recovered, NOW)).some((l) => l.dispatchId === 'ctx_854b9659323f'), 'restored here: not lost')
})

test('placement: each lead shows under the coordinator that ran it, with or without the ledger and memory', async () => {
  const leads = await found()
  const runs = RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle }))
  const coord = (owners: typeof OWNERS, ledger: LeadLedger = {}) => Object.fromEntries(placeAll(leads, { ledger, owners, coordinators: COORDINATORS, runs, live: LIVE }).map((l) => [l.dispatchId, l.coordinator]))
  const expected = { ctx_101c091b0a28: 'acme', ctx_3e275e45d0e5: 'acme', ctx_5155b5a99efb: 'orca-flow', ctx_854b9659323f: 'acme', ctx_9526d848b6a9: 'acme', ctx_a2b1f05b1c5e: 'acme' }
  assert.deepEqual(coord(OWNERS), expected, 'by the remembered owners of their Orca sessions')
  assert.deepEqual(coord({}), expected, 'no memory: by the coordinator session whose terminal ran their run')
  assert.equal(coord(OWNERS, { ctx_854b9659323f: { coordinator: 'isola' } as LeadLedger[string] }).ctx_854b9659323f, 'isola', 'the ledger wins')
  assert.equal(placeLostLead({ dispatchId: 'x', runId: 'r', path: `${ACME.dir}`, paneKey: null, orcaSession: null }, { ledger: {}, owners: {}, coordinators: COORDINATORS, runHandle: null }), 'acme', 'last: the coordinator folder it ran in')
  assert.equal(placeLostLead({ dispatchId: 'x', runId: 'r', path: '/elsewhere', paneKey: null, orcaSession: null }, { ledger: {}, owners: {}, coordinators: COORDINATORS, runHandle: null }), 'you')
  assert.equal(repoOf('/Users/cagatay/orca/workspaces/mono/des-340-super-admin-permissions', 'acme'), 'mono')
  assert.equal(repoOf(ACME.dir, 'acme'), 'acme')
})

test('sender: the run’s live coordinator, the session back in its pane, or none (asleep)', async () => {
  const leads = await found()
  const runs = RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle }))
  const placed = placeAll(leads, { ledger: {}, owners: OWNERS, coordinators: COORDINATORS, runs, live: LIVE })
  const sender = Object.fromEntries(placed.map((l) => [l.dispatchId, l.sender]))
  // run_c6f68aa34a71's own coordinator terminal is live.
  assert.equal(sender.ctx_5155b5a99efb, 'term_1806655a-a5e0-4461-89a7-e0cf0c4fc75f')
  // run_535f116edd5c is bound to term_f25c19ed (dead); the acme session that held it lives on in term_1ac75815, in the run's coordinator pane.
  for (const id of ['ctx_101c091b0a28', 'ctx_854b9659323f', 'ctx_9526d848b6a9', 'ctx_a2b1f05b1c5e']) assert.equal(sender[id], 'term_1ac75815-8810-40c0-ae1d-0eaa166ff78a')
  // With a ledger, the recorded coordinator pane finds the live terminal in it whatever its handle.
  const ledger = { ctx_854b9659323f: { runId: 'run_535f116edd5c', coordinatorPane: LIVE.get('term_1ac75815-8810-40c0-ae1d-0eaa166ff78a') } as LeadLedger[string] }
  assert.equal(senderFor({ dispatchId: 'ctx_854b9659323f', runId: 'run_535f116edd5c', coordinator: 'nobody' }, { runHandle: 'term_dead', live: LIVE, ledger, coordinators: [] }), 'term_1ac75815-8810-40c0-ae1d-0eaa166ff78a')
  // No live coordinator terminal: asleep.
  assert.ok(placeAll(leads, { ledger: {}, owners: OWNERS, coordinators: COORDINATORS, runs, live: new Map() }).every((l) => l.sender === null), 'no live coordinator: no sender')
})

const capacity = (over: Partial<Capacity> = {}): Capacity => ({ verdict: 'ok', freeGB: 6, marginGB: 2, diskFreeGB: 100, agentGB: 0.8, envGB: 1.5, pressure: 'normal', finishedOpen: 0, ...over })

test('capacity: Restore starts nothing when the leads do not all fit, and says why', () => {
  assert.deepEqual(restoreFits(capacity(), 5), { ok: true })
  const tight = restoreFits(capacity({ freeGB: 1.5 }), 5)
  assert.ok(!tight.ok && /needs about 4 GB; 1.5 GB is free/.test(tight.error), JSON.stringify(tight))
  assert.ok(restoreFits(capacity({ freeGB: 1.5 }), 1).ok, 'one fits')
  assert.ok(!restoreFits(capacity({ pressure: 'critical' }), 1).ok, 'critical pressure refuses')
  assert.ok(restoreFits(null, 5).ok && restoreFits(capacity({ freeGB: null }), 5).ok, 'unknown memory does not block')
})

const lost = (over: Partial<LostLead> = {}): LostLead => ({ dispatchId: 'ctx_854b9659323f', runId: 'run_535f116edd5c', taskId: 'task_a9cbbd1a2d76', coordinator: 'acme', title: 'DES-326 AI chat course editor prototype', agentType: 'claude', worktreeId: 'wt', path: '/w', repo: 'mono', lostAt: NOW, sender: 'term_1ac75815', ...over })

function restoreOrca(receipt: unknown, calls: string[][], fail: Record<string, Error> = {}) {
  return async (args: string[]): Promise<any> => {
    calls.push(args)
    if (fail[args[1]]) throw fail[args[1]]
    if (args[1] === 'send') return receipt
    return { ok: true }
  }
}

test('restore: mails the old dispatch from the coordinator, keeps the follow-up open and marks the old task continued', async () => {
  const calls: string[][] = []
  const out = await restoreLead(restoreOrca({ delivery: 'reopened', followUpOf: 'ctx_854b9659323f', dispatchId: 'ctx_new', taskId: 'task_new', terminal: 'term_new', runId: 'run_535f116edd5c' }, calls), lost(), 'term_1ac75815')
  assert.deepEqual(out, { dispatchId: 'ctx_854b9659323f', ok: true, restored: { dispatchId: 'ctx_new', taskId: 'task_new', terminal: 'term_new', delivery: 'reopened' } })
  assert.deepEqual(calls[0].slice(0, 9), ['orchestration', 'send', '--from', 'term_1ac75815', '--to', 'dispatch:ctx_854b9659323f', '--type', 'dispatch', '--subject'])
  assert.equal(calls[0][calls[0].indexOf('--body') + 1], RESTORE_BODY)
  assert.match(RESTORE_BODY, /lead/)
  assert.match(RESTORE_BODY, /no worker_done until the user says/)
  assert.deepEqual(calls[1], ['orchestration', 'worker-keep-open', '--dispatch', 'ctx_new'])
  assert.deepEqual(calls[2].slice(0, 8), ['orchestration', 'task-update', '--from', 'term_1ac75815', '--id', 'task_a9cbbd1a2d76', '--status', 'failed'])
  assert.match(calls[2][9], /Continued as task_new \(dispatch ctx_new\) after Orca restarted/)
})

test('restore: each way it can fail says what to do', async () => {
  const fenced = Object.assign(new Error('worker-start needs the coordinator bound to the Run, or a worker on an active Dispatch in it.'), { code: 'consumer_fenced' })
  const unbound = await restoreLead(restoreOrca(null, [], { send: fenced }), lost(), 'term_x', 'acme')
  assert.equal(unbound.code, 'unbound')
  assert.match(unbound.error!, /In acme, run `orca-flow resume`/)
  const gone = await restoreLead(restoreOrca(null, [], { send: Object.assign(new Error('gone'), { code: 'worker_workspace_gone' }) }), lost(), 'term_x')
  assert.equal(gone.code, 'workspace')
  const fresh = await restoreLead(restoreOrca({ delivery: 'started_fresh', dispatchId: 'ctx_new', taskId: 't', terminal: 'term_new' }, []), lost(), 'term_x')
  assert.equal(fresh.ok, false)
  assert.equal(fresh.code, 'fresh')
  assert.equal(fresh.restored?.dispatchId, 'ctx_new', 'the fresh lead is reported, not hidden')
  const calls: string[][] = []
  const partial = await restoreLead(restoreOrca({ delivery: 'reopened', dispatchId: 'ctx_new', taskId: 't', terminal: 'term_new' }, calls, { 'task-update': new Error('refused') }), lost(), 'term_x')
  assert.equal(partial.ok, true, 'the lead is back; the old task is a warning')
  assert.match(partial.warnings![0], /still says ready/)
  const stuck = await restoreLead(restoreOrca({ delivery: 'reopened', state: 'starting', stage: 'awaiting_agent', dispatchId: 'ctx_new', taskId: 't', terminal: 'term_new' }, []), lost(), 'term_x')
  assert.equal(stuck.ok, true)
  assert.match(stuck.warnings![0], /did not report ready \(starting, awaiting_agent\): look at its terminal/)
})

test('the ledger records live leads with their run’s coordinator pane, and forgets old ones', () => {
  const a = (paneKey: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ paneKey, workingMode: null, coordinator: 'acme', leadPane: null, parentPane: null, orcaSession: `s-${paneKey}`, dispatch: 'open', terminal: `term_${paneKey}`, question: null, state: 'working', title: `Lead ${paneKey}`, agentType: 'claude', live: true, summary: null, ...over })
  const row = (agents: AgentInfo[]): WorkspaceRow => ({ id: 'ws', name: 'ws', branch: null, repo: 'mono', path: '/w/x', main: false, agents, state: 'working', priority: null, card: null, parentId: null, liveTerminals: 1, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null })
  const lineage = {
    paneOf: new Map([['term_coord', 'tab:leaf']]),
    runs: [{ id: 'run_1', terminal: 'term_coord' }],
    attemptOf: new Map([
      ['lead', { dispatchId: 'ctx_lead', runId: 'run_1', taskId: 'task_lead', keptOpen: true }],
      ['worker', { dispatchId: 'ctx_worker', runId: 'run_1', taskId: 'task_w', keptOpen: false }],
      ['mine', { dispatchId: 'ctx_mine', runId: 'run_1', taskId: 'task_m', keptOpen: true }]
    ])
  }
  const rows = [row([a('lead'), a('worker'), a('mine', { coordinator: 'you' })])]
  const ledger = rememberLeads(rows, lineage, { old: { seen: '2026-10-01' } as LeadLedger[string] }, '2026-11-30')!
  assert.deepEqual(Object.keys(ledger), ['ctx_lead'], 'a worker, a chat of yours and a 60-day-old entry are not kept')
  assert.deepEqual(ledger.ctx_lead, { dispatchId: 'ctx_lead', runId: 'run_1', taskId: 'task_lead', coordinator: 'acme', coordinatorHandle: 'term_coord', coordinatorPane: 'tab:leaf', title: 'Lead lead', agentType: 'claude', path: '/w/x', paneKey: 'lead', orcaSession: 's-lead', seen: '2026-11-30' })
  assert.equal(rememberLeads(rows, lineage, ledger, '2026-11-30'), null, 'nothing new: not written')
  // A worker told it is a lead at spawn counts even when not kept open.
  const told = rememberLeads([row([a('worker', { summary: { role: 'lead' } as AgentInfo['summary'] })])], lineage, {}, '2026-11-30')!
  assert.deepEqual(Object.keys(told), ['ctx_worker'])
  // Restored: the entry points at its follow-up; the reopened pane and session are owned at once.
  const marked = markRestored(ledger, lost({ dispatchId: 'ctx_lead' }), 'ctx_follow', '2026-11-30')
  assert.equal(marked.ctx_lead.restoredAs, 'ctx_follow')
  assert.equal(rememberLeads(rows, lineage, marked, '2026-11-30'), null, 'a later refresh keeps restoredAs')
  assert.deepEqual(ownRestored({}, 'acme', ['tab:new', 's-lead', null], '2026-11-30'), { 'tab:new': { coordinator: 'acme', leadSession: null, seen: '2026-11-30' }, 's-lead': { coordinator: 'acme', leadSession: null, seen: '2026-11-30' } })
})

test('the hand-saved recovery files are read by pane', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-recovery-'))
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '2026-11-30-lost-leads.json'), JSON.stringify({ leads: RECOVERED.map((l) => ({ ...l, providerSession: { id: 'x' } })) }), {})
    writeFileSync(join(dir, 'notes.json'), '{}', {})
    const read = readRecoveredLeads(dir)
    assert.equal(read.size, 6)
    assert.deepEqual(read.get(RECOVERED[1].pane), { title: RECOVERED[1].title, agentType: 'claude', orcaSession: RECOVERED[1].orcaSession })
    assert.equal(readRecoveredLeads(join(dir, 'missing')).size, 0)
  } finally { rmSync(dir, { recursive: true }) }
})

test('the sidebar: lost leads show asleep under their coordinators, a click restores one, Restore all per coordinator', async () => {
  const runs = RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle }))
  const lostLeads = lostLeadsOf(await found(), { ledger: {}, owners: OWNERS, coordinators: COORDINATORS, runs, live: LIVE }, new Set(['ctx_9526d848b6a9']))
  assert.equal(lostLeads.length, 5, 'a lead restored here is left out until Orca’s next read')
  const snap: Snapshot = {
    rows: [], source: 'cli', capacity: null, ready: true, lostLeads,
    coordinators: COORDINATORS.map((c) => ({ key: c.key, name: c.key, repos: [], workspaceId: `folder:${c.key}`, session: null }))
  }
  const { main } = render(snap, emptyUi())
  const section = (key: string) => main.split('<section class="coordinator">').find((s) => s.includes(`data-coordinator="${key}"`)) ?? ''
  for (const l of lostLeads) {
    assert.ok(section(l.coordinator).includes(`data-restore="${l.dispatchId}"`), `${l.dispatchId} under ${l.coordinator}`)
    assert.ok(section(l.coordinator).includes(l.title.replace(/&/g, '&amp;')), l.title)
  }
  assert.match(section('acme'), /data-restore-all="acme"[^>]*>.*Restore all 4 leads/)
  assert.ok(!section('orca-flow').includes('data-restore-all'), 'one lead: no Restore all')
  assert.ok(!section('isola').includes('data-restore'), 'isola lost none')
  assert.match(section('acme'), /Asleep · Restore/)
  // Its coordinator asleep: the row says so, and the click opens it first.
  const asleep = render({ ...snap, lostLeads: lostLeads.map((l) => ({ ...l, sender: null })) }, emptyUi()).main
  assert.match(asleep, /Asleep · open coordinator/)
  // A lost lead is no live session: no Up next, no remove, no chat shortcut.
  assert.equal(render(snap, emptyUi()).attention.includes('data-restore'), false)
  assert.ok(!main.includes('data-remove="lost:'), 'a lost lead offers no remove')
})

test('right-clicking a lost lead: Restore (or why not), then Restore all N for a coordinator with two or more', () => {
  const all = [lead('a', 'acme'), lead('b', 'acme'), lead('c', 'flow')]
  const awake = lostMenuPlan(all[0], all, 'acme')
  assert.deepEqual(awake.head, { restore: true }, 'its coordinator is awake: Restore, what a click runs')
  assert.deepEqual(awake.restoreAll, { ids: ['a', 'b'], key: 'restore:acme' }, 'only that coordinator’s leads, under the restore-all row’s status key')
  assert.equal(lostMenuPlan(all[2], all, 'flow').restoreAll, null, 'one lead: no Restore all')
  const sleeping = lostMenuPlan(lead('d', 'flow', null), all, 'flow')
  assert.deepEqual(sleeping.head, { cantRestore: "Can't restore yet: flow is asleep", tip: lostTip(lead('d', 'flow', null), 'flow') }, 'its coordinator asleep: why, from the row’s tooltip')
  assert.equal(lostMenuPlan(all[0], all, 'acme').dismiss, true, 'Dismiss is always there')
  assert.equal(sleeping.dismiss, true, 'even when it cannot be restored yet')
})

test('a lost lead’s menu takes Priority, Open PR and Remove worktree from its worktree’s real row', () => {
  const l = lead('a', 'acme')
  const all = [l]
  const row = (over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id: 'wt', name: 'wt', branch: 'b', repo: 'mono', path: '/w/wt', main: false, agents: [], state: 'done', priority: 'P1', card: null, parentId: null, liveTerminals: 0, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over })
  // The worktree has no row (it is gone): only Restore and Dismiss.
  for (const none of [undefined, null]) {
    const plan = lostMenuPlan(l, all, 'acme', none)
    assert.equal(plan.workspace, null)
    assert.deepEqual(plan.head, { restore: true })
    assert.equal(plan.dismiss, true)
  }
  // A row without a PR: priority and remove, no Open PR.
  assert.deepEqual(lostMenuPlan(l, all, 'acme', row()).workspace, { id: 'wt', priority: 'P1', pr: null, canRemove: true })
  // With a PR: its number and link.
  const pr = { number: 42, url: 'https://github.com/o/r/pull/42', state: 'open', checks: null }
  assert.deepEqual(lostMenuPlan(l, all, 'acme', row({ pr, priority: null })).workspace, { id: 'wt', priority: null, pr: { number: 42, url: pr.url }, canRemove: true })
  // Gated like a sleeping lead's: never the main checkout, a coordinator's folder, or a worktree with an agent mid-turn.
  assert.equal(lostMenuPlan(l, all, 'acme', row({ main: true })).workspace?.canRemove, false)
  assert.equal(lostMenuPlan(l, all, 'acme', row({ folderOf: 'acme' })).workspace?.canRemove, false)
  const working = { paneKey: 'p', state: 'working' } as AgentInfo
  assert.equal(lostMenuPlan(l, all, 'acme', row({ agents: [working] })).workspace?.canRemove, false)
  // With a sender or without, and with Restore all: the worktree part does not change.
  const many = [l, lead('b', 'acme', null)]
  const asleep = lostMenuPlan(many[1], many, 'acme', row({ pr }))
  assert.equal('cantRestore' in asleep.head, true)
  assert.deepEqual(asleep.restoreAll, { ids: ['a', 'b'], key: 'restore:acme' })
  assert.equal(asleep.workspace?.pr?.number, 42)
  // The panel builds the menu from the real row of l.worktreeId, in this order.
  const app = readFileSync(new URL('./panel/app.ts', import.meta.url).pathname, 'utf8')
  assert.match(app, /snap\.lostLeads\?\.find\(\(l\) => `lost:\$\{l\.dispatchId\}` === id\)/, 'the contextmenu handler finds the lead by its pane key')
  const menu = app.slice(app.indexOf('function lostMenu('), app.indexOf('/** The menu a button opens with a click'))
  assert.match(menu, /snap\?\.rows\.find\(\(r\) => r\.id === l\.worktreeId\)/)
  const order = ['restoreLeads([l.dispatchId])', 'restoreLeads(restoreAll.ids', "'separator'", "chips: 'Priority'", 'Open PR #', "label: 'Dismiss'", 'Remove worktree'].map((t) => menu.indexOf(t))
  assert.ok(order.every((i) => i >= 0) && order.every((i, k) => k === 0 || i > order[k - 1]), `menu order: ${order}`)
  assert.match(menu, /sidebar\.dismissLead/)
  assert.ok(!/Sleep/.test(menu), 'nothing to sleep: it has no terminal')
})

test('Dismiss is kept in the ledger: the lead leaves the snapshot, and no pruning or later write brings it back', async () => {
  const runs = RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle }))
  const ctx = (ledger: LeadLedger) => ({ ledger, owners: OWNERS, coordinators: COORDINATORS, runs, live: LIVE })
  const all = lostLeadsOf(await found(), ctx({}))
  const gone = all.find((l) => l.dispatchId === 'ctx_9526d848b6a9')!
  const ledger = markDismissed({}, [gone], '2026-11-30')
  assert.equal(ledger[gone.dispatchId].dismissedAt, '2026-11-30')
  assert.equal(ledger[gone.dispatchId].seen, '2026-11-30', 'stamped today, so it outlives the 3-day window')
  assert.equal(ledger[gone.dispatchId].title, gone.title, 'a lead never seen live still gets a full entry')
  // The snapshot skips it, and Restore all N no longer counts it.
  const after = lostLeadsOf(await found(), ctx(ledger))
  assert.equal(after.length, all.length - 1)
  assert.ok(!after.some((l) => l.dispatchId === gone.dispatchId))
  const sibling = after.find((l) => l.coordinator === gone.coordinator)
  if (sibling) assert.equal(lostMenuPlan(sibling, after, 'x').restoreAll?.ids.includes(gone.dispatchId) ?? false, false)
  const acme = (leads: LostLead[]) => leads.filter((l) => l.coordinator === gone.coordinator).length
  assert.equal(acme(after), acme(all) - 1, 'Restore all counts one fewer')
  // A fresh read of Orca (a worker restart) honours the ledger too.
  assert.ok(!(await findLostLeads(fakeOrca(), ledger, recovered, NOW)).some((f) => f.dispatchId === gone.dispatchId))
  // Pruning: three days on the entry is still there (and still dismissed); a refresh with live leads keeps it.
  const kept = rememberLeads([], { paneOf: new Map(), runs: [], attemptOf: new Map() }, ledger, '2026-12-03')
  assert.equal(kept, null, 'nothing to prune within the window: the ledger is unchanged')
  // Only after 30 days is it forgotten (long past the window, so it cannot resurface).
  const pruned = rememberLeads([], { paneOf: new Map(), runs: [], attemptOf: new Map() }, ledger, '2027-01-05')!
  assert.deepEqual(Object.keys(pruned), [])
  // A live-lead refresh rewriting an entry keeps dismissedAt.
  const withEntry = { ...ledger, [gone.dispatchId]: { ...ledger[gone.dispatchId], paneKey: 'p' } }
  assert.equal(rememberLeads([], { paneOf: new Map(), runs: [], attemptOf: new Map() }, withEntry, '2026-11-30'), null)
  // Dismissing an already known lead keeps what the ledger knows of it.
  const known: LeadLedger = { x: { dispatchId: 'x', runId: 'r', taskId: 't', coordinator: 'acme', coordinatorHandle: 'term_c', coordinatorPane: 'tab:l', title: 'T', agentType: 'claude', path: '/p', paneKey: 'pk', orcaSession: 's', seen: '2026-11-20' } }
  assert.deepEqual(markDismissed(known, [lead('x', 'acme')], '2026-11-30').x, { ...known.x, seen: '2026-11-30', dismissedAt: '2026-11-30' })
  // The sidebar request is wired in the worker, and Remove worktree drops the leads lost in that worktree.
  const worker = readFileSync(new URL('./worker.ts', import.meta.url).pathname, 'utf8')
  assert.match(worker, /orca\.panels\.handle\('sidebar\.dismissLead'/)
  const removal = worker.slice(worker.indexOf("handle('sidebar.removeWorktree'"), worker.indexOf("handle('sidebar.removeWorktree'") + 900)
  assert.match(removal, /result\.removed[\s\S]*l\.worktreeId === workspaceId/)
})
