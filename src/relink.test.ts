// Relink: a lead that runs again in a terminal with no Orca dispatch (resumed after worker-stop, a
// closed tab or a restart) is recognised by its provider conversation, relinked once it is idle by
// mailing its dead dispatch from its coordinator, and its row says why when it cannot be.
// The live case these replay: throwaway lead "THROWAWAY relink: A", stopped, hand-resumed with
// `claude --resume`, then relinked (`delivery: follow_up` into the same terminal).
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import {
  classifyUnlinked, clearUnconfirmed, currentDispatch, factOf, findLostLeads, ledgerEntryOf, linkedCandidates, linkLedger, linkState, lostCause, markRestored, markUnconfirmed, movedOn, relinkBackoffMs, relinkDecision, relinkLead,
  reattachNote, reattachPlan, RELINK_BODY, RELINK_SUBJECT, REOPEN_SUBJECT, rememberLeads, resumeRoute, sameConversation, sendReattachNote, stoppedCandidates, unlinkedCandidates, unlinkedWords,
  type DispatchFact, type LeadLedger, type LeadRecord, type LiveProbe, type RelinkMemory, type UnlinkedReason
} from './lost-leads.ts'
import { conversationOfAgent, liveProbes, withUnlinked } from './worker.ts'
import { buildsOf, currentDispatch as umbrellaCurrentDispatch, emptyUmbrellas, link, linkOf, liveLeadOf } from './umbrella.ts'
import { emptyUi as closedUi, lostMenuPlan, lostTip, reattachMenuHead, render, unlinkedMark } from './view.ts'
/** These tests read sleeping coordinators' rows, so their UI keeps the "Sleeping coordinators" line open. */
const emptyUi = () => ({ ...closedUi(), sleepingOpen: true })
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
  assert.equal(umbrellaCurrentDispatch('ctx_a', next), 'ctx_b', 'src/umbrella.ts follows the chain')
  assert.equal(currentDispatch('ctx_a', next), 'ctx_b')
  assert.equal(rememberLeads([row([resumed])], lineage([['new', { dispatchId: 'ctx_b', keptOpen: false }]]), next, TODAY, () => CLAUDE), null, 'nothing new: not written')
  // A third link (Restore after a restart) extends the same history.
  const third = markRestored(next, { dispatchId: 'ctx_b', runId: 'run_1', taskId: 'task_ctx_b', coordinator: 'flow', title: 't', agentType: 'claude', worktreeId: 'w', path: null, repo: 'r', lostAt: 0, sender: null } as LostLead, 'ctx_c', TODAY)
  assert.deepEqual(third.ctx_a.links, ['ctx_a', 'ctx_b', 'ctx_c'])
  assert.equal(umbrellaCurrentDispatch('ctx_a', third), 'ctx_c')
  assert.equal(umbrellaCurrentDispatch, currentDispatch, 'one walk: src/umbrella.ts uses the ledger’s own')
})

test('a relink keeps an umbrella link pointing at the lead’s newest dispatch (src/umbrella.ts on a ledger after linkLedger)', () => {
  // A build lead (ctx_build) linked under its umbrella (ctx_umb) while both ran under their first dispatches.
  let ledger: LeadLedger = { ctx_build: record('ctx_build', { conversation: CLAUDE }), ctx_umb: record('ctx_umb', { conversation: { agent: 'claude', id: 'umb' }, orcaSession: 's-umb', paneKey: 'umb' }) }
  const store = link(emptyUmbrellas(), { dispatch: 'ctx_build', session: 's-old' }, { dispatch: 'ctx_umb', session: 's-umb' }, { ledger, by: 'test', now: new Date('2026-11-30T12:00:00Z') })
  // The build's process exits; it is hand-resumed in a new terminal (new Orca session) and relinked, then relinked again.
  ledger = linkLedger(ledger, 'ctx_build', { dispatchId: 'ctx_build2', taskId: 't2', paneKey: 'p2', orcaSession: 's-new', conversation: CLAUDE }, TODAY)
  ledger = linkLedger(ledger, 'ctx_build2', { dispatchId: 'ctx_build3', taskId: 't3', paneKey: 'p3', orcaSession: 's-newer', conversation: CLAUDE }, TODAY)
  assert.equal(umbrellaCurrentDispatch('ctx_build', ledger), 'ctx_build3')
  const live = [{ pane: 'p3', dispatch: 'ctx_build3', session: 's-newer' }, { pane: 'umb', dispatch: 'ctx_umb', session: 's-umb' }]
  const [, l] = linkOf(store, { dispatch: 'ctx_build3', session: 's-newer' }, ledger)!
  assert.equal(liveLeadOf(l.child, live, ledger)?.pane, 'p3', 'the link’s child is found in its newest terminal, by its newest dispatch')
  assert.equal(liveLeadOf(l.umbrella, live, ledger)?.pane, 'umb')
  assert.equal(buildsOf(store, { dispatch: 'ctx_umb', session: null }, ledger).length, 1, 'still one build under the umbrella')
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
  assert.deepEqual(movedOn({ id: 't', status: 'dispatched', dispatch_id: 'ctx_457c226885e3' }, 'ctx_d2d3bf81cf04'), { why: 'retried', short: 'task retried', detail: 'its task was retried under another agent (ctx_457c226885e3)', newer: 'ctx_457c226885e3' }, 'said plainly')
  assert.deepEqual(movedOn({ id: 't', status: 'completed' }, 'ctx_d'), { why: 'settled', short: 'task completed', detail: 'its task was completed', status: 'completed' })
  assert.equal(movedOn({ id: 't', status: 'failed' }, 'ctx_d')?.short, 'task failed')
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
  assert.equal(reason(decide({ movedOn: { why: 'retried', short: 'task retried', detail: 'x' } })), 'moved_on')
  assert.equal(reason(decide({ running: false })), 'not_running', 'never reopens one that runs nowhere: Resume and Restore do')
  assert.equal(reason(decide({ link: 'elsewhere' })), 'elsewhere')
  assert.equal(reason(decide({ memory: { inFlight: true, failures: 0, at: 0, sender: null, code: '', error: '' } })), 'relinking', 'one attempt in flight per conversation')
  assert.equal(reason(decide({ movedOn: { why: 'settled', short: 'task completed', detail: 'x' }, idle: false, sender: null })), 'moved_on', 'moved on wins over everything but not running')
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
  const words = (r: UnlinkedReason) => unlinkedWords(r, { coordinator: 'Orca Flow', error: 'consumer_fenced: not bound', movedOn: { why: 'retried', short: 'task retried', detail: 'its task was retried under another agent (ctx_x)', newer: 'ctx_x' } })
  assert.match(words('asleep').detail, /Orca Flow is asleep: open it/)
  assert.match(words('fenced').detail, /In Orca Flow, run `orca-flow resume`/)
  assert.match(words('moved_on').detail, /retried under another agent \(ctx_x\)\. Reattach continues it as a new task in Orca Flow's run \(the earlier task stays as it is\)/)
  assert.equal(words('moved_on').label, 'Unlinked · task retried')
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
  assert.match((resumeRoute({ ...base, movedOn: { why: 'settled', short: 'task completed', detail: 'its task was completed', status: 'completed' } }) as { note: string }).note, /its task was completed, so Orca Flow decides/)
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
  assert.ok(section.includes('Unlinked · open coordinator'), 'and says why')
  assert.ok(section.includes('Orca Flow is asleep: open it'), 'the whole reason on hover')
  assert.match(unlinkedMark({ reason: 'busy', label: 'Unlinked · relinks when idle', detail: 'd', dispatchId: 'x' }), /class="rstatus unlinked"/, 'waiting for idle is quiet')
  assert.match(unlinkedMark({ reason: 'fenced', label: 'l', detail: 'd', dispatchId: 'x' }), /class="rstatus unlinked warn"/, 'someone must act: warns')
})

// ---------- reattach: the user's choice for a lead whose task moved on ----------

const RETRIED = { why: 'retried' as const, short: 'task retried', detail: 'its task was retried under another agent (ctx_457c226885e3)', newer: 'ctx_457c226885e3' }

test('Reattach decision: only for a moved-on lead, only with a live sender; asleep and a lost run say why instead', () => {
  assert.deepEqual(reattachPlan({ movedOn: RETRIED, sender: 'term_coord', coordinatorName: 'Orca Flow' }), { ok: true, sender: 'term_coord' })
  assert.deepEqual(reattachPlan({ movedOn: RETRIED, sender: null, coordinatorName: 'Orca Flow' }), { ok: false, why: 'Orca Flow is asleep: open it first' })
  assert.deepEqual(reattachPlan({ movedOn: RETRIED, sender: 'term_coord', memory: { failures: 1, at: 0, sender: 'term_coord', code: 'consumer_fenced', error: '' }, coordinatorName: 'Orca Flow' }), { ok: false, why: 'Orca Flow no longer holds its run: run `orca-flow resume` there first' })
  assert.equal(reattachPlan({ movedOn: null, sender: 'term_coord', coordinatorName: 'Orca Flow' }).ok, false, 'not moved on: Relink’s job')
  // On the row: the moved-on reason, with Reattach offered or why not.
  const ledger: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const ctx = (live: [string, string][]) => ({ facts: new Map([['ctx_b', fact()]]), tasks: new Map([['run_1', [{ id: 'task_ctx_b', status: 'dispatched', dispatch_id: 'ctx_retry' }]]]), live: new Map(live), runs: [{ id: 'run_1', terminal: 'term_coord' }], ledger, coordinators: [], memory: new Map(), nameOf: () => 'Orca Flow' })
  const [awake] = classifyUnlinked(unlinkedCandidates([probe('new')], ledger, new Map()), ctx([['term_coord', 'c'], ['term_new', 'n']]))
  assert.equal(awake.decision.relink, false, 'never relinked on its own')
  assert.equal(awake.unlinked.label, 'Unlinked · task retried')
  assert.deepEqual(awake.unlinked.reattach, { ok: true })
  assert.deepEqual(reattachMenuHead({ ...agent('new'), unlinked: awake.unlinked }), { reattach: true })
  const [asleep] = classifyUnlinked(unlinkedCandidates([probe('new')], ledger, new Map()), ctx([['term_new', 'n']]))
  assert.deepEqual(asleep.unlinked.reattach, { why: 'Orca Flow is asleep: open it first' })
  assert.deepEqual(reattachMenuHead({ ...agent('new'), unlinked: asleep.unlinked }), { cantReattach: "Can't reattach: Orca Flow is asleep: open it first", tip: asleep.unlinked.detail })
  assert.equal(reattachMenuHead(agent('plain')), null)
  // Its row offers Reattach next to the reason; with no sender, only the reason.
  const snap = (u: typeof awake): Snapshot => ({ rows: withUnlinked([row([agent('new', { coordinator: 'you', orcaSession: 's-new' })])], [u]), source: 'cli', capacity: null, ready: true, coordinators: [{ key: 'flow', name: 'Orca Flow', repos: [], workspaceId: 'folder:flow', session: null }] })
  assert.match(render(snap(awake), emptyUi()).main, /data-reattach="new"[^>]*>Reattach</)
  assert.ok(!render(snap(asleep), emptyUi()).main.includes('data-reattach='), 'no sender: no button')
})

test('Reattach mail: the same relink, the lead told its earlier task moved on, and the old task left as it is', async () => {
  const calls: string[][] = []
  const out = await relinkLead(orcaWith({ delivery: 'follow_up', dispatchId: 'ctx_new', taskId: 'task_new', terminal: 'term_943d8f3e' }, calls), target, 'term_coord', 'Orca Flow', { reattach: RETRIED })
  assert.equal(out.ok, true)
  assert.match(calls[0][calls[0].indexOf('--body') + 1], /^Your link to your coordinator was lost.*The user reattached you: your earlier task was retried under another agent \(ctx_457c226885e3\), so you continue as a new task/)
  assert.deepEqual(calls.map((c) => c[1]), ['send', 'worker-keep-open'], 'no task-update: someone else retried or settled it')
  // A lead that runs nowhere is reopened.
  const reopened = await relinkLead(orcaWith({ delivery: 'reopened', dispatchId: 'ctx_new', taskId: 'task_new', terminal: 'term_fresh' }, []), { ...target, terminal: null }, 'term_coord', 'Orca Flow', { reattach: RETRIED })
  assert.equal(reopened.ok, true)
})

test('Reattach note: names both tasks and how the earlier one moved on, and reaches the coordinator from the lead’s new dispatch', async () => {
  assert.deepEqual(reattachNote({ title: 'THROWAWAY relink: A', newTask: 'task_new', oldTask: 'task_old', movedOn: RETRIED }), {
    subject: 'Lead reattached: THROWAWAY relink: A',
    body: 'THROWAWAY relink: A was reattached by the user as task_new. Its earlier task task_old was retried as ctx_457c226885e3; both now exist, decide with the user which continues.'
  })
  assert.match(reattachNote({ title: 'L', newTask: 'n', oldTask: 'o', movedOn: { why: 'settled', short: 'task completed', detail: 'its task was completed', status: 'completed' } }).body, /Its earlier task o was completed; both now exist/)
  assert.match(reattachNote({ title: 'L', newTask: 'n', oldTask: 'o', movedOn: { why: 'settled', short: 'task failed', detail: 'its task was failed', status: 'failed' } }).body, /was failed;/)
  const calls: string[][] = []
  const note = { subject: 's', body: 'b' }
  assert.equal(await sendReattachNote(orcaWith({}, calls), note, { leadTerminal: 'term_lead', sender: 'term_coord', runId: 'run_1' }), null)
  assert.deepEqual(calls[0], ['orchestration', 'send', '--from', 'term_lead', '--type', 'status', '--subject', 's', '--body', 'b'], 'no recipient: Orca delivers it to the dispatch’s creator, the coordinator')
  const fallback: string[][] = []
  let first = true
  const flaky = async (args: string[]) => { fallback.push(args); if (first) { first = false; throw new Error('dispatch_inactive') } return {} }
  assert.equal(await sendReattachNote(flaky, note, { leadTerminal: 'term_lead', sender: 'term_coord', runId: 'run_1' }), null)
  assert.deepEqual(fallback[1].slice(2, 6), ['--from', 'term_coord', '--to', 'run:run_1'], 'else to its run from the coordinator')
  const never = async () => { throw new Error('nope') }
  assert.match((await sendReattachNote(never, note, { leadTerminal: 'a', sender: 'b', runId: 'r' }))!, /Its coordinator was not told/)
})

test('a lost lead whose task moved on: no Restore and not in Restore all; its row and menu offer Reattach', () => {
  const lead = (id: string, over: Partial<LostLead> = {}): LostLead => ({ dispatchId: id, runId: 'run', taskId: 't', coordinator: 'flow', title: id, agentType: 'claude', worktreeId: 'wt', path: null, repo: 'r', lostAt: 1, sender: 'term_c', cause: 'stopped', ...over })
  const moved = lead('m', { movedOn: RETRIED })
  const all = [lead('a'), lead('b'), moved]
  assert.deepEqual(lostMenuPlan(moved, all, 'Orca Flow').head, { reattach: true })
  assert.deepEqual(lostMenuPlan(lead('a'), all, 'Orca Flow').restoreAll?.ids, ['a', 'b'], 'Restore all leaves it out')
  assert.match(lostMenuPlan({ ...moved, sender: null }, all, 'Orca Flow').head && (lostMenuPlan({ ...moved, sender: null }, all, 'Orca Flow').head as { cantRestore: string }).cantRestore, /Can't reattach yet: Orca Flow is asleep/)
  assert.match(lostTip(moved, 'Orca Flow'), /^This lead was stopped\. It is not restored: its task was retried under another agent \(ctx_457c226885e3\)\. Click to reattach it/)
  const snap: Snapshot = { rows: [], source: 'cli', capacity: null, ready: true, lostLeads: [moved], coordinators: [{ key: 'flow', name: 'Orca Flow', repos: [], workspaceId: 'folder:flow', session: null }] }
  const main = render(snap, emptyUi()).main
  assert.match(main, /data-reattach-lost="m"/)
  assert.match(main, /Asleep · Reattach/)
  assert.ok(!main.includes('data-restore="m"'))
})

// ---------- dismiss ----------

test('a dismissed lead is never relinked on its own, nor offered by the stopped or closed Restore; a lead brought back is not dismissed', async () => {
  const dismissed: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE, dismissedAt: TODAY }) }
  assert.deepEqual(unlinkedCandidates([probe('new')], dismissed, new Map()), [], 'no mark, no relink')
  assert.equal(unlinkedCandidates([probe('new')], { ctx_b: record('ctx_b', { conversation: CLAUDE }) }, new Map()).length, 1, 'the same lead, not dismissed, is a candidate')
  // The stopped/closed path reads the ledger's leads of each run: a dismissed one is not even looked up.
  const calls: string[][] = []
  const orca = async (args: string[]): Promise<any> => {
    calls.push(args)
    if (args[1] === 'run-list') return { runs: [{ id: 'run_1', coordinator_handle: 'term_coord' }] }
    if (args[1] === 'worker-list') return { workers: [], page: { hasMore: false } }
    if (args[1] === 'worker-show') return { dispatch: { id: args[3], runId: 'run_1', taskId: 'task_ctx_b', creatorDispatchId: null }, worker: { state: 'stopped', stage: 'process_stopped', updatedAt: '2026-11-30T12:00:00Z' } }
    if (args[1] === 'task-list') return { tasks: [{ id: 'task_ctx_b', status: 'blocked' }] }
    return null
  }
  const now = Date.parse('2026-11-30T13:00:00Z')
  assert.deepEqual((await findLostLeads(orca, { ctx_b: record('ctx_b') }, new Map(), now, undefined, () => true)).map((l) => [l.dispatchId, l.cause]), [['ctx_b', 'stopped']], 'not dismissed: offered')
  calls.length = 0
  assert.deepEqual(await findLostLeads(orca, dismissed, new Map(), now, undefined, () => true), [])
  assert.ok(!calls.some((c) => c[1] === 'worker-show'), 'dismissed: not looked up')
  // Resume or Reattach by hand brings it back under a new dispatch: that entry carries no dismissal.
  const back = linkLedger(dismissed, 'ctx_b', { dispatchId: 'ctx_c', taskId: 't_c', paneKey: 'p' }, TODAY)
  assert.equal(back.ctx_c.dismissedAt, undefined)
  assert.equal(currentDispatch('ctx_b', back), 'ctx_c')
})

test('a moved-on lost lead’s menu leads with Reattach (or why not), then Dismiss and worktree actions', () => {
  const l: LostLead = { dispatchId: 'm', runId: 'run', taskId: 't', coordinator: 'flow', title: 'm', agentType: 'claude', worktreeId: 'ws', path: null, repo: 'r', lostAt: 1, sender: 'term_c', cause: 'closed', movedOn: { why: 'settled', short: 'task completed', detail: 'its task was completed', status: 'completed' } }
  const ws = row([agent('x')], { id: 'ws', priority: 'P1', pr: { number: 7, url: 'https://example.invalid/pull/7', state: 'open' } as WorkspaceRow['pr'] })
  const plan = lostMenuPlan(l, [l], 'Orca Flow', ws)
  assert.deepEqual(plan.head, { reattach: true })
  assert.equal(plan.dismiss, true)
  assert.deepEqual(plan.workspace && { id: plan.workspace.id, priority: plan.workspace.priority, pr: plan.workspace.pr }, { id: 'ws', priority: 'P1', pr: { number: 7, url: 'https://example.invalid/pull/7' } })
  assert.deepEqual(lostMenuPlan({ ...l, sender: null }, [l], 'Orca Flow', ws).head, { cantRestore: "Can't reattach yet: Orca Flow is asleep", tip: lostTip({ ...l, sender: null }, 'Orca Flow') })
  const app = readFileSync(new URL('./panel/app.ts', import.meta.url).pathname, 'utf8')
  const menu = app.slice(app.indexOf('function lostMenu('), app.indexOf('function lostMenu(') + 2400)
  const at = (s: string) => menu.indexOf(s)
  assert.ok(at("label: 'Restore'") < at("label: 'Reattach'") && at("label: 'Reattach'") < at("label: 'Dismiss'") && at("label: 'Dismiss'") < at("label: 'Remove worktree'"), 'Restore or Reattach first, then Dismiss and Remove worktree')
})

// ---------- a lead Orca still links by its pane, and a relink whose result is unclear ----------
// The live case: a lead's dispatch (status dispatched, worker unsupervised, stage context_only) names a
// terminal handle that is gone, while the lead runs in the same pane under a new handle. The sidebar took
// it for unlinked and mailed it six times; each mail reached the lead as plain mail, and each receipt
// named no new dispatch.

const PANE = 'cf57606b-8095-4447-b9bb-4bbcf79c1cb6:d3f78c36-6fcb-4419-9900-97f655bf4f52'
const SAME_PANE_SHOWN = { dispatch: { id: 'ctx_b', runId: 'run_1', taskId: 'task_ctx_b', status: 'dispatched', assigneeHandle: 'term_381788ce', assigneePaneKey: PANE }, worker: { state: 'unsupervised', stage: 'context_only', lastError: null } }
const ctxFor = (ledger: LeadLedger, over: Partial<Parameters<typeof classifyUnlinked>[1]> = {}) => ({ facts: new Map([['ctx_b', fact()]]), tasks: new Map([['run_1', [{ id: 'task_ctx_b', status: 'blocked' }]]]), live: new Map([['term_coord', 'tab:coord'], ['term_new', PANE]]), runs: [{ id: 'run_1', terminal: 'term_coord' }], ledger, coordinators: [], memory: new Map(), nameOf: () => 'Orca Flow', ...over })

test('a lead whose dispatch is bound to its pane is linked though the terminal it names is gone: no row mark, no relink, no mail', () => {
  const shown = factOf(SAME_PANE_SHOWN)!
  assert.equal(shown.pane, PANE, 'worker-show --full names the pane (assigneePaneKey)')
  assert.equal(factOf({ dispatch: { assignee_pane_key: PANE } })!.pane, PANE, 'dispatch-show spells it assignee_pane_key')
  const live = new Set(['term_new', 'term_coord'])
  assert.equal(linkState(shown, 'term_new', live, PANE), 'linked', 'the same pane under a new handle')
  assert.equal(linkState(shown, 'term_new', live), 'dead', 'without the pane: what the sidebar said before')
  assert.equal(linkState(shown, 'term_new', live, 'tab-other:1'), 'dead', 'another pane: still dead, relinked as before')
  assert.equal(linkState({ ...shown, assignee: 'term_other' }, 'term_new', new Set(['term_other']), PANE), 'elsewhere', 'the handle it names still lives: two copies, whatever the pane')
  assert.equal(linkState(fact({ pane: PANE }), 'term_new', live, PANE), 'dead', 'a stopped dispatch stays dead in its old pane: relinked as before')
  // The scan: a candidate (no dispatch on its pane in Orca's lineage), linked after all.
  const ledger: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const candidates = unlinkedCandidates([probe('new', { paneKey: PANE })], ledger, new Map())
  assert.equal(candidates.length, 1)
  assert.deepEqual(classifyUnlinked(candidates, ctxFor(ledger, { facts: new Map([['ctx_b', shown]]) })), [], 'not unlinked: no row mark, no relink')
  assert.deepEqual(linkedCandidates(candidates, new Map([['ctx_b', shown]]), live), ['ctx_b'], 'so an unclear-relink mark of it can go')
  const rows = withUnlinked([row([agent(PANE)])], classifyUnlinked(candidates, ctxFor(ledger, { facts: new Map([['ctx_b', shown]]) })))
  assert.equal(rows[0].agents[0].unlinked, undefined, 'its row is not Unlinked')
})

const unclearOrca = (calls: string[][], answers: { shown?: Record<string, unknown>; workers?: unknown[] } = {}) => async (args: string[]): Promise<any> => {
  calls.push(args)
  if (args[1] === 'send') return { delivery: 'unknown' }
  if (args[1] === 'worker-show') return answers.shown?.[args[3]] ?? null
  if (args[1] === 'worker-list') return { workers: answers.workers ?? [] }
  return { ok: true }
}
const paneTarget = { ...target, terminal: 'term_new', pane: PANE }

test('relink with an unclear receipt: checked, and still not linked is unconfirmed, never a failure to retry', async () => {
  const calls: string[][] = []
  const out = await relinkLead(unclearOrca(calls, { shown: { ctx_81c062f3bbcd: { dispatch: { assigneeHandle: 'term_old', status: 'failed' }, worker: { state: 'stopped', stage: 'process_stopped' } } } }), paneTarget, 'term_coord')
  assert.equal(out.ok, false)
  assert.equal(out.code, 'unconfirmed')
  assert.match(out.error!, /Orca took the message \(delivery: unknown\) but no new dispatch is bound to the terminal it runs in/)
  assert.deepEqual(calls.map((c) => c[1]), ['send', 'worker-show', 'worker-list'], 'read again, nothing else sent, the old task left alone')
  // The memory startRelink keeps for it: no automatic send again, long after the old backoff, from any sender.
  const memory: RelinkMemory = { failures: 1, at: 1_000_000, sender: 'term_coord', code: 'unconfirmed', error: out.error!, dispatchId: 'ctx_b', paneKey: PANE }
  for (const later of [61_000, 2 * 3_600_000, 30 * 86_400_000]) assert.equal(reason(decide({ memory }, 1_000_000 + later)), 'unconfirmed')
  assert.equal(reason(decide({ memory, sender: 'term_coord_new' }, 1_000_000 + 61_000)), 'unconfirmed', 'nor from another coordinator terminal')
  assert.equal(reason(decide({ memory, movedOn: RETRIED })), 'moved_on', 'a moved-on task still says so, with Reattach')
  // Its row: what to do, not "tries again later".
  const ledger: LeadLedger = { ctx_b: record('ctx_b', { conversation: CLAUDE }) }
  const candidates = unlinkedCandidates([probe('new', { paneKey: PANE })], ledger, new Map())
  const [u] = classifyUnlinked(candidates, ctxFor(ledger, { memory: new Map([[candidates[0].key, memory]]), now: 1_000_000 + 7 * 3_600_000 }))
  assert.deepEqual(u.decision, { relink: false, reason: 'unconfirmed' })
  assert.equal(u.unlinked.label, 'Unlinked · check its chat')
  assert.match(u.unlinked.detail, /sent it "Your coordinator link was restored", but Orca did not confirm a new link/)
  assert.match(u.unlinked.detail, /may still have reached it: check its chat/)
  assert.match(u.unlinked.detail, /does not send it again on its own, and no sidebar action resends it/)
  assert.ok(!/tries again later/.test(u.unlinked.detail))
  assert.match(unlinkedMark(u.unlinked), /class="rstatus unlinked warn"/, 'the user must look: warns')
  // An unclear relink of another dispatch or pane holds nothing back.
  const other = { ...memory, dispatchId: 'ctx_a' }
  assert.equal(classifyUnlinked(candidates, ctxFor(ledger, { memory: new Map([[candidates[0].key, other]]) }))[0].unlinked.reason, 'relinking')
  const elsewhere = unlinkedCandidates([probe('new', { paneKey: 'tab-new:2' })], ledger, new Map())
  assert.equal(classifyUnlinked(elsewhere, ctxFor(ledger, { memory: new Map([[elsewhere[0].key, memory]]) }))[0].unlinked.reason, 'relinking', 'resumed in another pane: a fresh process, relinked as usual')
})

test('relink with an unclear receipt that is linked when read again: success, nothing sent again', async () => {
  // Its old dispatch now bound to the pane it runs in.
  const calls: string[][] = []
  const out = await relinkLead(unclearOrca(calls, { shown: { ctx_81c062f3bbcd: SAME_PANE_SHOWN } }), paneTarget, 'term_coord')
  assert.deepEqual(out, { dispatchId: 'ctx_81c062f3bbcd', ok: true })
  assert.deepEqual(calls.map((c) => c[1]), ['send', 'worker-show'])
  // A follow-up of the old dispatch bound to its terminal: the relink took, recorded and kept open as usual.
  const later: string[][] = []
  const workers = [{ dispatchId: 'ctx_old_done', terminal: 'term_new', workerState: 'succeeded' }, { dispatchId: 'ctx_f', taskId: 'task_f', terminal: 'term_new', workerState: 'ready' }, { dispatchId: 'ctx_x', terminal: 'term_x', workerState: 'ready' }]
  const shown = { ctx_81c062f3bbcd: { dispatch: { status: 'failed' }, worker: { state: 'stopped' } }, ctx_f: { dispatch: { id: 'ctx_f', taskId: 'task_f', followUpOf: 'ctx_81c062f3bbcd' } } }
  const took = await relinkLead(unclearOrca(later, { shown, workers }), paneTarget, 'term_coord')
  assert.equal(took.ok, true)
  assert.deepEqual(took.restored, { dispatchId: 'ctx_f', taskId: 'task_f', terminal: 'term_new', delivery: 'follow_up' })
  assert.deepEqual(later.map((c) => c[1]), ['send', 'worker-show', 'worker-list', 'worker-show', 'worker-keep-open', 'task-update'], 'only the live dispatch on its terminal is read')
  assert.equal(later.filter((c) => c[1] === 'send').length, 1)
})

test('an unclear relink is kept in the ledger: a restart does not resend it; a new dispatch, a seen link or another pane clears it', () => {
  const mark = { at: '2026-11-30T10:00:00.000Z', paneKey: PANE, error: 'Orca took the message (delivery: unknown) but no new dispatch is bound to the terminal it runs in.' }
  const ledger = markUnconfirmed({ ctx_b: record('ctx_b', { conversation: CLAUDE }) }, 'ctx_b', mark)
  assert.deepEqual(ledger.ctx_b.relinkUnconfirmed, mark)
  assert.equal(markUnconfirmed(ledger, 'nope', mark), ledger, 'no entry: unchanged')
  // After a restart the relink memory is empty: the ledger's mark still holds it back, past any backoff.
  const candidates = unlinkedCandidates([probe('new', { paneKey: PANE })], ledger, new Map())
  const [u] = classifyUnlinked(candidates, ctxFor(ledger, { now: Date.parse('2026-12-03T10:00:00Z') }))
  assert.deepEqual(u.decision, { relink: false, reason: 'unconfirmed' })
  assert.match(u.unlinked.detail, /no new dispatch is bound to the terminal it runs in\)/, 'with what Orca answered')
  const busy = unlinkedCandidates([probe('new', { paneKey: PANE, state: 'working' })], ledger, new Map())
  assert.equal(classifyUnlinked(busy, ctxFor(ledger))[0].unlinked.reason, 'unconfirmed', 'busy or idle: never sent on its own')
  assert.equal(classifyUnlinked(candidates, ctxFor(ledger, { tasks: new Map([['run_1', [{ id: 'task_ctx_b', status: 'completed' }]]]) }))[0].unlinked.reason, 'moved_on', 'its task moved on: unchanged, Reattach offered')
  // Resumed in another pane: a new process, relinked as usual.
  assert.equal(classifyUnlinked(unlinkedCandidates([probe('new', { paneKey: 'tab-new:2' })], ledger, new Map()), ctxFor(ledger))[0].unlinked.reason, 'relinking')
  // A new dispatch for the conversation (its coordinator mailed it, Resume, Reattach): the mark does not follow.
  const moved = linkLedger(ledger, 'ctx_b', { dispatchId: 'ctx_c', taskId: 't_c', paneKey: PANE, conversation: CLAUDE }, TODAY)
  assert.equal(moved.ctx_b.relinkUnconfirmed, undefined)
  assert.equal(moved.ctx_c.relinkUnconfirmed, undefined)
  // Seen linked under that same dispatch (its pane bound in Orca's lineage): the entry is written without it.
  const seen = rememberLeads([row([agent(PANE)])], lineage([[PANE, { dispatchId: 'ctx_b' }]]), ledger, TODAY, () => CLAUDE)!
  assert.equal(seen.ctx_b.relinkUnconfirmed, undefined)
  // Linked by its pane (linkedCandidates), or a confirmed relink: cleared by hand.
  assert.equal(clearUnconfirmed(ledger, ['ctx_b'])!.ctx_b.relinkUnconfirmed, undefined)
  assert.equal(clearUnconfirmed(moved, ['ctx_b', 'ctx_c']), null, 'nothing to clear: not written')
})
