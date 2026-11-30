// Relink: a lead that runs again in a terminal with no Orca dispatch (resumed after worker-stop, a
// closed tab or a restart) is recognised by its provider conversation, relinked once it is idle by
// mailing its dead dispatch from its coordinator, and its row says why when it cannot be.
// The live case these replay: throwaway lead "THROWAWAY relink: A", stopped, hand-resumed with
// `claude --resume`, then relinked (`delivery: follow_up` into the same terminal).
import { assert, test } from 'orca/testing'
import {
  classifyUnlinked, currentDispatch, ledgerEntryOf, linkLedger, linkState, lostCause, markRestored, movedOn, relinkBackoffMs, relinkDecision, relinkLead,
  RELINK_BODY, RELINK_SUBJECT, REOPEN_SUBJECT, rememberLeads, resumeRoute, sameConversation, stoppedCandidates, unlinkedCandidates, unlinkedWords,
  type DispatchFact, type LeadLedger, type LeadRecord, type LiveProbe, type RelinkMemory, type UnlinkedReason
} from './lost-leads.ts'
import { conversationOfAgent, liveProbes, withUnlinked } from './worker.ts'
import { emptyUi, render, unlinkedMark } from './view.ts'
import type { AgentInfo, LostLead, Snapshot, WorkspaceRow } from './protocol.ts'

const TODAY = '2026-11-30'
const CLAUDE = { agent: 'claude', id: 'b8d3ca31-5fe9-4ef0-b81a-f7a3c030e4a1' }
const agent = (paneKey: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ paneKey, workingMode: null, coordinator: 'flow', leadPane: null, parentPane: null, orcaSession: `s-${paneKey}`, dispatch: 'open', terminal: `term_${paneKey}`, question: null, state: 'done', title: 'THROWAWAY relink: A', agentType: 'claude', live: true, summary: null, ...over })
const row = (agents: AgentInfo[], over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id: 'ws', name: 'ws', branch: 'b', repo: 'orca-flow', path: '/w/relink', main: false, agents, state: 'done', priority: null, card: null, parentId: null, liveTerminals: 1, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over })
const record = (dispatchId: string, over: Partial<LeadRecord> = {}): LeadRecord => ({ dispatchId, runId: 'run_1', taskId: `task_${dispatchId}`, coordinator: 'flow', coordinatorHandle: 'term_coord', coordinatorPane: 'tab:coord', title: 'THROWAWAY relink: A', agentType: 'claude', path: '/w/relink', paneKey: 'old', orcaSession: 's-old', seen: TODAY, ...over })
const lineage = (attempts: [string, { dispatchId: string; runId?: string; taskId?: string; keptOpen?: boolean; parentTask?: string | null }][]) => ({
  paneOf: new Map([['term_coord', 'tab:coord']]),
  runs: [{ id: 'run_1', terminal: 'term_coord' }],
  attemptOf: new Map(attempts.map(([pane, a]) => [pane, { runId: 'run_1', taskId: `task_${a.dispatchId}`, keptOpen: true, ...a }]))
})
/** The walk src/umbrella.ts (cyucelen/umbrella-lead-grouping) does, copied verbatim: it must keep working on this ledger. */
function umbrellaCurrentDispatch(id: string, ledger: LeadLedger): string {
  const seen = new Set<string>()
  let at = id
  while (ledger[at]?.restoredAs && !seen.has(at)) { seen.add(at); at = ledger[at].restoredAs! }
  return at
}

// ---------- the link book ----------

test('the ledger records a live lead’s provider conversation, and a new dispatch of it continues the old one (restoredAs, links)', () => {
  const lead = agent('old')
  const first = rememberLeads([row([lead])], lineage([['old', { dispatchId: 'ctx_a' }]]), {}, TODAY, () => CLAUDE)!
  assert.deepEqual(first.ctx_a.conversation, CLAUDE, 'recorded while live and linked')
  assert.equal(first.ctx_a.links, undefined, 'no history yet: nothing to record')
  // Relinked into a hand-resumed terminal: new pane, new Orca session, same Claude session, new dispatch.
  const resumed = agent('new', { orcaSession: 's-new' })
  const next = rememberLeads([row([resumed])], lineage([['new', { dispatchId: 'ctx_b', keptOpen: false }]]), first, TODAY, () => CLAUDE)!
  assert.equal(next.ctx_a.restoredAs, 'ctx_b', 'the old entry points at the new dispatch')
  assert.deepEqual(next.ctx_a.links, ['ctx_a', 'ctx_b'])
  assert.deepEqual(next.ctx_b.links, ['ctx_a', 'ctx_b'], 'every entry of the conversation carries its history')
  assert.equal(next.ctx_b.restoredAs, undefined)
  assert.deepEqual(next.ctx_b.conversation, CLAUDE)
  assert.equal(next.ctx_b.paneKey, 'new')
  assert.equal(umbrellaCurrentDispatch('ctx_a', next), 'ctx_b', 'the umbrella branch’s walk follows the chain')
  assert.equal(currentDispatch('ctx_a', next), 'ctx_b')
  assert.equal(rememberLeads([row([resumed])], lineage([['new', { dispatchId: 'ctx_b', keptOpen: false }]]), next, TODAY, () => CLAUDE), null, 'nothing new: not written')
  // A third link (Restore after a restart) extends the same history.
  const third = markRestored(next, { dispatchId: 'ctx_b', runId: 'run_1', taskId: 'task_ctx_b', coordinator: 'flow', title: 't', agentType: 'claude', worktreeId: 'w', path: null, repo: 'r', lostAt: 0, sender: null } as LostLead, 'ctx_c', TODAY)
  assert.deepEqual(third.ctx_a.links, ['ctx_a', 'ctx_b', 'ctx_c'])
  assert.equal(umbrellaCurrentDispatch('ctx_a', third), 'ctx_c')
})

test('the ledger stays backward compatible: old entries without conversation or links are read and matched by Orca session, then pane', () => {
  const old: LeadLedger = { ctx_a: record('ctx_a', { orcaSession: 's-x' }) }
  assert.deepEqual(ledgerEntryOf({ conversation: CLAUDE, orcaSession: 's-x', paneKey: 'p' }, old)?.dispatchId, 'ctx_a', 'no provider id recorded: the Orca session decides')
  assert.equal(ledgerEntryOf({ conversation: CLAUDE, orcaSession: 's-y', paneKey: 'old' }, old), null, 'a different Orca session is another conversation')
  assert.equal(ledgerEntryOf({ orcaSession: null, paneKey: 'old' }, { ctx_a: record('ctx_a', { orcaSession: null }) })?.dispatchId, 'ctx_a', 'last: the pane')
  assert.ok(!sameConversation({ conversation: CLAUDE, orcaSession: 's-x' }, { conversation: { agent: 'claude', id: 'other' }, orcaSession: 's-x' }), 'provider ids decide when both have one')
})

test('linkLedger never makes a loop, and keeps an unknown dispatch out', () => {
  const ledger = linkLedger({ ctx_a: record('ctx_a') }, 'ctx_a', { dispatchId: 'ctx_b', taskId: 't_b', paneKey: 'p' }, TODAY)
  assert.equal(linkLedger(ledger, 'ctx_b', { dispatchId: 'ctx_a' }, TODAY), ledger, 'b → a would loop')
  assert.equal(linkLedger(ledger, 'nope', { dispatchId: 'x' }, TODAY), ledger)
  // Orca's lineage still shows the old dispatch on a pane after a relink wrote the new one: nothing is recorded.
  assert.equal(rememberLeads([row([agent('old')])], lineage([['old', { dispatchId: 'ctx_a' }]]), ledger, TODAY, () => CLAUDE), null)
})

test('a worker’s kept-open helper is no lead: not recorded, and its old misrecorded entry goes', () => {
  // ctx_3d677b420e90 "Throwaway test lead": worker-start --keep-open from a worker (parent task task_bd909847575e).
  const helper = lineage([['h', { dispatchId: 'ctx_3d677b420e90', parentTask: 'task_bd909847575e' }]])
  assert.equal(rememberLeads([row([agent('h')])], helper, {}, TODAY), null, 'not recorded')
  const cleaned = rememberLeads([row([agent('h')])], helper, { ctx_3d677b420e90: record('ctx_3d677b420e90') }, TODAY)!
  assert.deepEqual(Object.keys(cleaned), [], 'the earlier misrecorded entry goes')
  // A lead the coordinator started (no parent task) is.
  assert.deepEqual(Object.keys(rememberLeads([row([agent('l')])], lineage([['l', { dispatchId: 'ctx_l', parentTask: null }]]), {}, TODAY)!), ['ctx_l'])
  // A stopped or closed helper is not offered for Restore either.
  const listed = (parent: string | null) => ({ dispatchId: 'd', workerState: 'stopped', resource: { retainedReason: 'user_requested' }, projection: { parent: parent ? { taskId: parent } : null } })
  assert.equal(stoppedCandidates([listed('task_bd909847575e')], {}).length, 0)
  assert.equal(stoppedCandidates([listed(null)], {}).length, 1)
})

// ---------- detection ----------

const probe = (paneKey: string, over: Partial<LiveProbe> = {}): LiveProbe => ({ paneKey, terminal: `term_${paneKey}`, orcaSession: `s-${paneKey}`, agentType: 'claude', conversation: CLAUDE, state: 'done', coordinator: 'you', title: 'THROWAWAY relink: A', ...over })

test('unlinked detection: a live terminal running a recorded lead’s conversation with no dispatch bound to its pane', () => {
  const ledger: LeadLedger = { ctx_a: record('ctx_a', { conversation: CLAUDE, restoredAs: 'ctx_b' }), ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const found = unlinkedCandidates([probe('new'), probe('chat', { conversation: { agent: 'claude', id: 'mine' }, orcaSession: 's-chat' }), probe('bound')], ledger, new Map([['bound', {}]]))
  assert.deepEqual(found.map((c) => c.agent.paneKey), ['new'], 'another conversation, and a pane with a dispatch, are not candidates')
  assert.equal(found[0].entry.dispatchId, 'ctx_b', 'followed along restoredAs to the dispatch it last ran under')
  assert.equal(found[0].key, `claude:${CLAUDE.id}`)
  assert.deepEqual(unlinkedCandidates([probe('x', { terminal: null })], ledger, new Map()), [], 'no terminal: nothing to relink into')
  // In the scan, probes are live agents with a terminal and no dispatch; their conversation comes from the summary or transcript.
  const rows = [row([agent('new', { coordinator: 'you' }), agent('bound'), agent('gone', { live: false })])]
  assert.deepEqual(liveProbes(rows, new Map([['bound', {}]]), () => CLAUDE).map((p) => p.paneKey), ['new'])
  assert.deepEqual(conversationOfAgent(agent('p', { orcaSession: 'o', summary: { orcaSession: 'o', providerSession: { provider: 'claude', id: 'c1' } } as AgentInfo['summary'] })), { agent: 'claude', id: 'c1' })
  assert.deepEqual(conversationOfAgent(agent('p'), () => ({ provider: 'claude', id: 'c2' })), { agent: 'claude', id: 'c2' }, 'else the transcript source')
  assert.equal(conversationOfAgent(agent('p'), () => ({ provider: 'codex', id: 'c3' })), null, 'never another provider’s id')
})

const fact = (over: Partial<DispatchFact> = {}): DispatchFact => ({ state: 'stopped', stage: 'process_stopped', status: 'failed', assignee: 'term_old', taskId: 'task_ctx_b', runId: 'run_1', lastError: null, latestOfTask: 'ctx_b', ...over })

test('linkState: stopped, closed (process_exited), abandoned, or bound to a gone terminal is dead; live elsewhere is two copies', () => {
  const live = new Set(['term_new', 'term_other'])
  assert.equal(linkState(fact(), 'term_new', live), 'dead', 'worker-stop')
  assert.equal(linkState(fact({ state: 'failed', stage: 'process_exited', lastError: 'Terminal closed by operator request' }), 'term_new', live), 'dead', 'tab closed')
  assert.equal(linkState(fact({ state: 'abandoned', stage: 'terminal_missing' }), 'term_new', live), 'dead', 'restart')
  assert.equal(linkState(fact({ state: 'ready', stage: 'input_accepted', status: 'dispatched', assignee: 'term_new' }), 'term_new', live), 'linked')
  assert.equal(linkState(fact({ state: 'ready', stage: 'input_accepted', status: 'dispatched', assignee: 'term_gone' }), 'term_new', live), 'dead', 'not assigned to this terminal, and that one is gone')
  assert.equal(linkState(fact({ state: 'ready', stage: 'input_accepted', status: 'dispatched', assignee: 'term_other' }), 'term_new', live), 'elsewhere')
  assert.equal(linkState(null, 'term_new', live), null, 'not read yet')
})

test('moved on (the one rule): retried under another dispatch or settled means no relink; blocked or ready with the dead dispatch latest is safe', () => {
  // Orca's answers, from the moved-on test: after worker-stop the task is blocked, after a closed tab ready, dispatch_id null.
  assert.equal(movedOn({ id: 't', status: 'blocked', dispatch_id: null }, 'ctx_d', fact({ latestOfTask: 'ctx_d' })), null)
  assert.equal(movedOn({ id: 't', status: 'ready', dispatchId: null }, 'ctx_d', fact({ latestOfTask: 'ctx_d' })), null)
  assert.equal(movedOn({ id: 't', status: 'dispatched', dispatch_id: 'ctx_457c226885e3' }, 'ctx_d2d3bf81cf04')?.why, 'retried', 'task-list --full names the retry')
  assert.equal(movedOn({ id: 't', status: 'dispatched', dispatchId: 'ctx_457c226885e3' }, 'ctx_d2d3bf81cf04')?.why, 'retried', 'the concise listing too')
  assert.equal(movedOn({ id: 't', status: 'blocked' }, 'ctx_d2d3bf81cf04', fact({ latestOfTask: 'ctx_457c226885e3' }))?.why, 'retried', 'dispatch-show --task returns a newer dispatch')
  assert.equal(movedOn({ id: 't', status: 'completed' }, 'ctx_d')?.why, 'settled')
  assert.equal(movedOn({ id: 't', status: 'failed' }, 'ctx_d')?.why, 'settled')
  assert.equal(movedOn(null, 'ctx_d', fact({ stage: 'settled', latestOfTask: null }))?.why, 'settled', 'its own worker_done settled it')
  assert.equal(movedOn(null, 'ctx_d'), null)
})

// ---------- the relink decision ----------

const decide = (over: Partial<Parameters<typeof relinkDecision>[0]> = {}, now = 1_000_000) => relinkDecision({ running: true, idle: true, link: 'dead', movedOn: null, sender: 'term_coord', memory: null, ...over }, now)
const reason = (d: ReturnType<typeof relinkDecision>): UnlinkedReason | 'relink' => (d.relink ? 'relink' : d.reason)

test('relink decision: idle, not idle, no sender, moved on, not running, two copies, in flight', () => {
  assert.equal(reason(decide()), 'relink', 'idle, dead dispatch, coordinator awake')
  assert.equal(reason(decide({ idle: false })), 'busy', 'mid-turn or at a prompt: waits')
  assert.equal(reason(decide({ sender: null })), 'asleep')
  assert.equal(reason(decide({ movedOn: { why: 'retried', detail: 'x' } })), 'moved_on')
  assert.equal(reason(decide({ running: false })), 'not_running', 'never reopens one that runs nowhere: Resume and Restore do')
  assert.equal(reason(decide({ link: 'elsewhere' })), 'elsewhere')
  assert.equal(reason(decide({ memory: { inFlight: true, failures: 0, at: 0, sender: null, code: '', error: '' } })), 'relinking', 'one attempt in flight per conversation')
  assert.equal(reason(decide({ movedOn: { why: 'settled', detail: 'x' }, idle: false, sender: null })), 'moved_on', 'moved on wins over everything but not running')
})

test('relink decision: after a failure the same sender backs off, a new sender tries at once, and a fenced refusal says so', () => {
  const at = 1_000_000
  const failed = (failures: number, code = 'failed'): RelinkMemory => ({ failures, at, sender: 'term_coord', code, error: 'boom' })
  assert.deepEqual([1, 2, 3, 4, 9].map(relinkBackoffMs), [60_000, 300_000, 1_500_000, 7_200_000, 7_200_000])
  assert.equal(reason(decide({ memory: failed(1) }, at + 30_000)), 'failed', 'no hot loop')
  assert.equal(reason(decide({ memory: failed(1) }, at + 61_000)), 'relink', 'after the wait, once')
  assert.equal(reason(decide({ memory: failed(2) }, at + 61_000)), 'failed', 'a second failure waits longer')
  assert.equal(reason(decide({ memory: failed(3, 'consumer_fenced') }, at + 60_000)), 'fenced', 'the same refusal is not retried every scan')
  assert.equal(reason(decide({ memory: failed(3, 'consumer_fenced'), sender: 'term_coord_new' }, at + 60_000)), 'relink', 'another coordinator terminal may try at once')
})

test('every reason reads in plain words, naming the coordinator and what to do', () => {
  const words = (r: UnlinkedReason) => unlinkedWords(r, { coordinator: 'Orca Flow', error: 'consumer_fenced: not bound', movedOn: { why: 'retried', detail: 'its task was dispatched again (ctx_x)' } })
  assert.match(words('asleep').detail, /Orca Flow is asleep: open it/)
  assert.match(words('fenced').detail, /In Orca Flow, run `orca-flow resume`/)
  assert.match(words('moved_on').detail, /dispatched again \(ctx_x\)\. Orca Flow decides/)
  assert.match(words('failed').detail, /consumer_fenced: not bound/)
  assert.match(words('busy').label, /relinks when idle/)
  for (const r of ['busy', 'relinking', 'asleep', 'fenced', 'moved_on', 'elsewhere', 'failed', 'not_running'] as UnlinkedReason[]) assert.match(words(r).detail, /lost its coordinator link/)
})

test('classifyUnlinked: reads what Orca said, finds the sender, decides, and leaves out what is not read yet', () => {
  const ledger: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const candidates = unlinkedCandidates([probe('new')], ledger, new Map())
  const ctx = (over: Partial<Parameters<typeof classifyUnlinked>[1]> = {}) => ({ facts: new Map([['ctx_b', fact()]]), tasks: new Map([['run_1', [{ id: 'task_ctx_b', status: 'blocked' }]]]), live: new Map([['term_coord', 'tab:coord'], ['term_new', 'tab:new']]), runs: [{ id: 'run_1', terminal: 'term_coord' }], ledger, coordinators: [], memory: new Map(), nameOf: () => 'Orca Flow', ...over })
  const [u] = classifyUnlinked(candidates, ctx())
  assert.deepEqual(u.decision, { relink: true })
  assert.equal(u.sender, 'term_coord')
  assert.equal(u.unlinked.reason, 'relinking')
  assert.equal(u.unlinked.dispatchId, 'ctx_b')
  assert.equal(classifyUnlinked(candidates, ctx({ facts: new Map() })).length, 0, 'its dispatch not read yet')
  assert.equal(classifyUnlinked(candidates, ctx({ tasks: new Map() })).length, 0, 'its tasks not read yet: moved on unknown, no relink')
  assert.equal(classifyUnlinked(candidates, ctx({ facts: new Map([['ctx_b', fact({ state: 'ready', status: 'dispatched', stage: 'input_accepted', assignee: 'term_new' })]]) })).length, 0, 'linked after all')
  assert.equal(classifyUnlinked(candidates, ctx({ live: new Map([['term_new', 'tab:new']]) }))[0].unlinked.reason, 'asleep', 'no live coordinator terminal')
  assert.equal(classifyUnlinked(candidates, ctx({ runs: [{ id: 'run_1', terminal: 'term_new' }] }))[0].unlinked.reason, 'asleep', 'the lead never mails itself')
  assert.equal(classifyUnlinked(candidates, ctx({ tasks: new Map([['run_1', [{ id: 'task_ctx_b', status: 'completed' }]]]) }))[0].unlinked.reason, 'moved_on')
  const busy = unlinkedCandidates([probe('new', { state: 'working' })], ledger, new Map())
  assert.equal(classifyUnlinked(busy, ctx())[0].unlinked.reason, 'busy')
})

// ---------- the mail ----------

function orcaWith(receipt: unknown, calls: string[][], fail: Record<string, Error> = {}) {
  return async (args: string[]): Promise<any> => {
    calls.push(args)
    if (fail[args[1]]) throw fail[args[1]]
    return args[1] === 'send' ? receipt : { ok: true }
  }
}
const target = { dispatchId: 'ctx_81c062f3bbcd', runId: 'run_1', taskId: 'task_aad0f17ea8da', coordinator: 'flow', agentType: 'claude', terminal: 'term_943d8f3e' }

test('relinkLead: mails the dead dispatch from the coordinator; a follow_up into the same terminal is a relink, kept open, the old task marked continued', async () => {
  const calls: string[][] = []
  // The receipt shape of the live repro (REPORT.md Q2).
  const out = await relinkLead(orcaWith({ delivery: 'follow_up', followUpOf: 'ctx_81c062f3bbcd', dispatchId: 'ctx_2522c964dbf4', taskId: 'task_a0814ffe11bd', terminal: 'term_943d8f3e' }, calls), target, 'term_coord')
  assert.deepEqual(out, { dispatchId: 'ctx_81c062f3bbcd', ok: true, restored: { dispatchId: 'ctx_2522c964dbf4', taskId: 'task_a0814ffe11bd', terminal: 'term_943d8f3e', delivery: 'follow_up' } })
  assert.deepEqual(calls[0].slice(0, 9), ['orchestration', 'send', '--from', 'term_coord', '--to', 'dispatch:ctx_81c062f3bbcd', '--type', 'dispatch', '--subject'])
  assert.equal(calls[0][9], RELINK_SUBJECT)
  assert.equal(calls[0][calls[0].indexOf('--body') + 1], RELINK_BODY)
  assert.match(RELINK_BODY, /lost when your terminal process exited/)
  assert.match(RELINK_BODY, /continue unchanged/)
  assert.match(RELINK_BODY, /use the IDs in the preamble above from now on/)
  assert.match(RELINK_BODY, /send no worker_done until the user says/)
  assert.deepEqual(calls[1], ['orchestration', 'worker-keep-open', '--dispatch', 'ctx_2522c964dbf4'])
  assert.deepEqual(calls[2].slice(0, 8), ['orchestration', 'task-update', '--from', 'term_coord', '--id', 'task_aad0f17ea8da', '--status', 'failed'])
  assert.equal(calls[2][9], 'Continued as task_a0814ffe11bd (dispatch ctx_2522c964dbf4) after its link was lost.')
})

test('relinkLead: a reopen or another terminal while the lead runs is two copies, said; a refusal says what to do; no terminal reopens', async () => {
  const twice = await relinkLead(orcaWith({ delivery: 'reopened', dispatchId: 'ctx_n', taskId: 't', terminal: 'term_other' }, []), target, 'term_coord')
  assert.equal(twice.ok, false)
  assert.equal(twice.code, 'elsewhere')
  assert.equal(twice.restored?.terminal, 'term_other', 'what Orca started is reported, so the ledger records it')
  assert.match(twice.error!, /two copies of this lead run now, close one/)
  const fenced = await relinkLead(orcaWith(null, [], { send: Object.assign(new Error('not bound'), { code: 'consumer_fenced' }) }), target, 'term_coord', 'Orca Flow')
  assert.equal(fenced.code, 'unbound')
  assert.match(fenced.error!, /In Orca Flow, run `orca-flow resume`/)
  const calls: string[][] = []
  const reopened = await relinkLead(orcaWith({ delivery: 'reopened', dispatchId: 'ctx_n', taskId: 't', terminal: 'term_fresh' }, calls), { ...target, terminal: null }, 'term_coord')
  assert.equal(reopened.ok, true, 'Resume of a lead that runs nowhere: a reopen is the point')
  assert.equal(calls[0][9], REOPEN_SUBJECT)
})

test('Resume on an Asleep lead row takes the mail path when its dispatch is dead and its coordinator awake; else plain resume, saying why', () => {
  const entry = record('ctx_b', { conversation: CLAUDE })
  const base = { entry, link: 'dead' as const, movedOn: null, sender: 'term_coord', coordinatorName: 'Orca Flow' }
  assert.deepEqual(resumeRoute(base), { mail: true })
  assert.deepEqual(resumeRoute({ ...base, sender: null }), { mail: false, note: 'Resumed without its coordinator link: Orca Flow is asleep. Open it, and the sidebar relinks this lead once it is idle.' })
  assert.match((resumeRoute({ ...base, movedOn: { why: 'settled', detail: 'its task is completed' } }) as { note: string }).note, /its task is completed, so Orca Flow decides/)
  assert.deepEqual(resumeRoute({ ...base, entry: null }), { mail: false, note: null }, 'not a recorded lead: plain resume, nothing to say')
  assert.deepEqual(resumeRoute({ ...base, link: 'linked' }), { mail: false, note: null })
})

test('Restore offers stopped and closed leads its run’s coordinator started, not a helper’s, not one abandoned by hand, not after the window', () => {
  const now = Date.parse('2026-11-30T13:00:00Z')
  const shown = (worker: Record<string, unknown>, dispatch: Record<string, unknown> = {}) => ({ dispatch: { id: 'd', creatorDispatchId: null, ...dispatch }, worker: { updatedAt: '2026-11-30T12:38:47Z', ...worker } })
  assert.equal(lostCause(shown({ state: 'stopped', stage: 'process_stopped' }), now), 'stopped')
  assert.equal(lostCause(shown({ state: 'failed', stage: 'process_exited', lastError: 'Terminal closed by operator request' }), now), 'closed')
  assert.equal(lostCause(shown({ state: 'stopped', stage: 'process_stopped' }, { creatorDispatchId: 'ctx_72d755baec62' }), now), null, 'a worker’s helper')
  assert.equal(lostCause(shown({ state: 'abandoned', stage: 'abandoned' }), now), null, 'abandoned by hand: a decision')
  assert.equal(lostCause(shown({ state: 'succeeded', stage: 'settled' }), now), null, 'it reported done')
  assert.equal(lostCause(shown({ state: 'stopped', stage: 'process_stopped' }), now + 4 * 86_400_000), null)
})

// ---------- the row ----------

test('an unlinked lead’s row says so, with the reason on hover, under its coordinator even when nothing else placed it', () => {
  const ledger: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const live = agent('new', { coordinator: 'you', orcaSession: 's-new' })
  const [u] = classifyUnlinked(unlinkedCandidates([probe('new')], ledger, new Map()), { facts: new Map([['ctx_b', fact()]]), tasks: new Map([['run_1', []]]), live: new Map([['term_new', 'tab:new']]), runs: [], ledger, coordinators: [], memory: new Map(), nameOf: () => 'Orca Flow' })
  const rows = withUnlinked([row([live])], [u])
  const a = rows[0].agents[0]
  assert.equal(a.coordinator, 'flow', 'placed under the coordinator the ledger names')
  assert.equal(a.unlinked?.reason, 'asleep')
  const snap: Snapshot = { rows, source: 'cli', capacity: null, ready: true, coordinators: [{ key: 'flow', name: 'Orca Flow', repos: [], workspaceId: 'folder:flow', session: null }] }
  const { main } = render(snap, emptyUi())
  const section = main.split('<section class="coordinator">').find((s) => s.includes('data-coordinator="flow"')) ?? ''
  assert.ok(section.includes('THROWAWAY relink: A'), 'its row is under Orca Flow')
  assert.ok(section.includes('Unlinked · coordinator asleep'), 'and says why')
  assert.ok(section.includes('Orca Flow is asleep: open it'), 'the whole reason on hover')
  assert.match(unlinkedMark({ reason: 'busy', label: 'Unlinked · relinks when idle', detail: 'd', dispatchId: 'x' }), /class="rstatus unlinked"/, 'waiting for idle is quiet')
  assert.match(unlinkedMark({ reason: 'fenced', label: 'l', detail: 'd', dispatchId: 'x' }), /class="rstatus unlinked warn"/, 'someone must act: warns')
})
