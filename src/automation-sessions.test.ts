// An automation's run sessions show once, under their automation: never also as chats under You or a coordinator.
// The fixture is caca's real shape (`orca worktree ps --environment caca` + `automations runs`, read-only, 2026-11-28):
// five Claude agents in /home/cacaking/reputation, four of them automation runs (their pane keys equal the runs'
// terminalPaneKey), one a manual chat; older runs carry no pane key. Fakes only.
import { assert, test } from 'orca/testing'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { askKey } from './coordinator-sessions.ts'
import { createAutomationsPoller, mergePaneRuns, parseSaved, viewsOf, type AutomationOwner } from './automations.ts'
import type { HostTarget } from './hosts.ts'
import type { AgentInfo, AutomationView, Coordinator, Snapshot, WorkspaceRow } from './protocol.ts'
import { attachedLookup, chatTargets, emptyUi as closedUi, render, runSession, upNextOrder, type UiState } from './view.ts'
/** These tests read sleeping coordinators' rows, so their UI keeps the "Sleeping coordinators" line open. */
const emptyUi = () => ({ ...closedUi(), sleepingOpen: true })

const NOW = new Date(2026, 10, 28, 8).getTime()
const CACA = { id: 'runtime:env-caca', name: 'caca' }
const BOX = { id: 'runtime:env-box', name: 'box' }
const MAC = { id: 'local', name: 'This Mac' }

// caca's real pane keys (agents[].paneKey) and the runs' terminalPaneKey.
const P = {
  c189: 'b8734a4b-8263-4886-b066-4222e7291e90:3875d7da-f1ab-4b5d-9fe8-7b7c96b214fe',
  c188: '3e1748d1-4017-42db-a1db-b66b5a0bc6b9:7c6574be-d86d-4ec0-955d-7f0fa7051613',
  c187: '719a1a19-51da-40be-90b5-000f92ab15ec:5d54a5f3-bde7-405a-944b-447e9004a554',
  x118: 'fa079f3d-f2dd-42b5-a9cc-80d5fb8a7f3b:dbe3ae9f-8a95-49a4-8502-19abbd151700',
  handover: 'a6f6de46-aeca-4268-bcb4-4d3abb57dc0d:35c6b4ac-72f6-4362-9736-13d7b557017b'
}
const CONVERSATIONS = 'b23dd440-4669-43be-9f17-8e28a137242a'
const XBATCH = '335afc61-be7f-42d4-a449-4027679548c9'

const agent = (paneKey: string, title: string, state: AgentInfo['state'], over: Partial<AgentInfo> = {}): AgentInfo => ({
  paneKey, title, state, agentType: 'claude', summary: null, workingMode: null, coordinator: 'you', leadPane: null, parentPane: null, orcaSession: null, dispatch: null, terminal: null, question: null, live: true, ...over
})
const row = (id: string, repo: string, agents: AgentInfo[], over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({
  id, name: id, branch: id, repo, path: `/w/${id}`, main: false, agents, state: agents[0]?.state ?? null, priority: null, card: null, parentId: null,
  liveTerminals: agents.length, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over
})
const on = (h: { id: string; name: string }) => ({ ...h, stale: false })
/** A paired host lists a pane under its namespaced key (hostKey). */
const ns = (h: { id: string }, pane: string) => `${h.id}|${pane}`

const asksYou = agent('x', 'x', 'waiting') // shape only
void asksYou
const waiting = (pane: string, title: string, host = CACA) => agent(ns(host, pane), title, 'waiting', { question: 'Post this reply to xbridge?', terminal: `term-${pane.slice(0, 4)}` })

const coordinators: Coordinator[] = [{ key: 'reputation', name: 'reputation', repos: ['reputation'], workspaceId: 'ws-rep', look: { color: '#4cb782', shape: 'hex' } }]
const OWNERS: AutomationOwner[] = [{ key: 'reputation', name: 'reputation', repos: ['reputation'], dir: '/c/reputation' }]

const auto = (id: string, name: string, host: { id: string; name: string }, panes: AutomationView['panes'], over: Partial<AutomationView> = {}): AutomationView => ({
  key: host.id === 'local' ? id : `${host.id}|${id}`, id, owner: 'reputation', ownerKey: 'reputation', host, name, agent: 'claude', enabled: true, schedule: 'daily 12:00', nextRunAt: NOW + 3_600_000,
  path: '/home/cacaking/reputation', missedRun: '', runs: [{ runNumber: 189, status: 'completed', trigger: 'manual', at: NOW - 60_000, error: null, workspaceId: 'r::/home/cacaking/reputation' }], failed: false, stale: false, seenAt: NOW, panes, ...over
})
const cacaAutos = (): AutomationView[] => [
  auto(CONVERSATIONS, 'conversations', CACA, [{ runNumber: 189, status: 'completed', paneKey: P.c189 }, { runNumber: 188, status: 'completed', paneKey: P.c188 }, { runNumber: 187, status: 'completed', paneKey: P.c187 }]),
  auto(XBATCH, 'x batch', CACA, [{ runNumber: 118, status: 'completed', paneKey: P.x118 }])
]

/** caca's worktree as `worktree ps` lists it: the four run sessions and the manual "(handover)" chat. */
const cacaRow = (over: { waiting?: string[] } = {}): WorkspaceRow => {
  const mk = (pane: string, title: string) => (over.waiting?.includes(pane) ? waiting(pane, title) : agent(ns(CACA, pane), title, 'done', { terminal: `term-${pane.slice(0, 4)}` }))
  return row('remote:runtime:env-caca|repo1::/home/cacaking/reputation', 'reputation', [
    mk(P.handover, 'reputation (handover)'), mk(P.c187, 'reputation: conversations run 187'), mk(P.x118, 'reputation: x batch run 118'), mk(P.c188, 'reputation: conversations run 188'), mk(P.c189, 'reputation: conversations run 189')
  ], { host: on(CACA), path: '/home/cacaking/reputation', repo: 'reputation' })
}
const snapOf = (rows: WorkspaceRow[], automations: AutomationView[] | null, over: Partial<Snapshot> = {}): Snapshot => ({
  source: 'cli', capacity: null, coordinators, rows, features: { linear: false, tokenSpeed: false, hosts: true, automations: automations !== null }, ...(automations ? { automations } : {}), ...over
})
const ui = (over: Partial<UiState> = {}): UiState => ({ ...emptyUi(), now: NOW, ...over })
const tree = (s: Snapshot, u = ui()) => render(s, u).main
const inTree = (html: string, pane: string) => html.includes(`data-menu="agent:${pane}"`)

test('caca: the four run sessions leave You; the manual (handover) chat stays', () => {
  const s = snapOf([cacaRow()], cacaAutos())
  const html = tree(s)
  for (const p of [P.c187, P.c188, P.c189, P.x118]) assert.ok(!inTree(html, ns(CACA, p)), `${p} is shown under its automation only`)
  assert.ok(inTree(html, ns(CACA, P.handover)), 'a manual chat matches no run: it stays under You')
  assert.match(html, /chats you started/)
  // The automation stays the one entry.
  assert.match(html, /data-auto-fold="automations:reputation"/)
  assert.match(render(s, ui({ unfolded: new Set(['automations:reputation']) })).main, /data-auto="runtime:env-caca\|b23dd440-4669-43be-9f17-8e28a137242a"/)
  // Chat shortcuts follow the tree: no number for a run session.
  assert.ok(!chatTargets(s).some((t) => t.key.startsWith('agent:') && Object.values(P).filter((p) => p !== P.handover).some((p) => t.key.endsWith(p))))
})

test('before: with Automations off every session is where it was', () => {
  const html = tree(snapOf([cacaRow()], null))
  for (const p of Object.values(P)) assert.ok(inTree(html, ns(CACA, p)), p)
})

test('Automations on but no automations read yet, or Paired hosts off (no panes known): nothing moves', () => {
  assert.ok(inTree(tree(snapOf([cacaRow()], [])), ns(CACA, P.c189)))
  // The host is not read (unreachable, never read, Paired hosts off): its automations are not in the view at all.
  assert.ok(inTree(tree(snapOf([cacaRow()], [auto('m1', 'mac thing', MAC, [])])), ns(CACA, P.c189)))
  // Runs read failed: automations without panes.
  assert.ok(inTree(tree(snapOf([cacaRow()], cacaAutos().map((a) => ({ ...a, panes: undefined })))), ns(CACA, P.c189)))
})

test('legacy runs (no terminalPaneKey) prove nothing: their session, still listed, stays under You', () => {
  const legacy = cacaAutos().map((a) => ({ ...a, panes: a.panes!.filter((p) => p.runNumber === 189 || p.runNumber === 118) }))
  const html = tree(snapOf([cacaRow()], legacy))
  assert.ok(!inTree(html, ns(CACA, P.c189)) && !inTree(html, ns(CACA, P.x118)))
  assert.ok(inTree(html, ns(CACA, P.c188)) && inTree(html, ns(CACA, P.c187)), 'runs 187 and 188 carry no pane key here')
})

test('never across hosts: a colliding pane key or automation id on another host matches nothing', () => {
  // box lists a session with caca's pane key; caca's automation names that pane. Only caca's own row attaches.
  const boxRow = row('remote:runtime:env-box|repo2::/home/box/reputation', 'reputation', [agent(ns(BOX, P.c189), 'box chat with the same pane key', 'done', { terminal: 'term-box' })], { host: on(BOX), path: '/home/box/reputation' })
  const macRow = row('mac-ws', 'reputation', [agent(P.c189, 'a local chat with the same pane key', 'done', { terminal: 'term-mac' })])
  const s = snapOf([macRow, cacaRow(), boxRow], cacaAutos())
  const html = tree(s)
  assert.ok(inTree(html, ns(BOX, P.c189)), "box's session stays")
  assert.ok(inTree(html, P.c189), "this Mac's session stays")
  assert.ok(!inTree(html, ns(CACA, P.c189)), "caca's own run session attaches")
  // The same automation id on another host does not claim caca's panes either.
  const other = [auto(CONVERSATIONS, 'conversations', BOX, [])]
  assert.ok(inTree(tree(snapOf([cacaRow()], other)), ns(CACA, P.c189)))
  // The lookup is keyed by host and the host's raw pane key.
  const find = attachedLookup(s)
  assert.equal(find(cacaRow(), { paneKey: ns(CACA, P.c189) })?.automation.id, CONVERSATIONS)
  assert.equal(find(boxRow, { paneKey: ns(BOX, P.c189) }), null)
  assert.equal(find(macRow, { paneKey: P.c189 }), null)
})

test('this Mac: a local session matches a local automation run by its pane key', () => {
  const mac = [auto('l1', 'x batch', MAC, [{ runNumber: 7, status: 'completed', paneKey: 'tabL:leafL' }], { key: 'l1' })]
  const s = snapOf([row('w', 'reputation', [agent('tabL:leafL', 'run 7', 'done', { terminal: 'term-l' }), agent('tabM:leafM', 'my chat', 'done')])], mac)
  const html = tree(s)
  assert.ok(!inTree(html, 'tabL:leafL'))
  assert.ok(inTree(html, 'tabM:leafM'))
  assert.deepEqual(runSession(s, mac[0]), { workspaceId: 'w', terminal: 'term-l' })
})

test('a run session waiting on you is not in the tree but is in Up next, with its automation and a way to it', () => {
  const s = snapOf([cacaRow({ waiting: [P.c189] })], cacaAutos())
  const r = render(s, ui())
  assert.ok(!inTree(r.main, ns(CACA, P.c189)))
  assert.deepEqual(upNextOrder(s).map((p) => p.a.paneKey), [ns(CACA, P.c189)], 'still queued')
  assert.match(r.attention, /Up next · 1/)
  assert.match(r.attention, /data-menu="agent:runtime:env-caca\|b8734a4b[^"]*"/)
  assert.match(r.attention, /conversations · run 189/, 'it says which automation run it is')
  assert.match(r.attention, /Open in Orca's sidebar, under caca/, 'a caca session opens from caca\'s own sidebar (no openId)')
  // Listed here (openId): Jump to session.
  const listed = snapOf([{ ...cacaRow({ waiting: [P.c189] }), openId: 'ws-caca' }], cacaAutos())
  const open = render(listed, ui({ opened: new Set([askKey(listed.rows[0], listed.rows[0].agents[4])]) })).attention
  assert.match(open, /<button class="jump" data-open="remote:runtime:env-caca\|repo1::\/home\/cacaking\/reputation">Jump to session<\/button>/)
  // A local one jumps to its own terminal.
  const mac = [auto('l1', 'x batch', MAC, [{ runNumber: 7, status: 'failed', paneKey: 'tabL:leafL' }], { key: 'l1' })]
  const ms = snapOf([row('w', 'reputation', [agent('tabL:leafL', 'run 7', 'blocked', { terminal: 'term-l', question: 'allow?' })])], mac)
  assert.deepEqual(upNextOrder(ms).map((p) => p.a.paneKey), ['tabL:leafL'])
  assert.match(render(ms, ui({ opened: new Set([askKey(ms.rows[0], ms.rows[0].agents[0])]) })).attention, /data-open="w" data-terminal="term-l"|data-terminal="term-l"/)
  // Automations off: the same session is an ordinary chat again, and still in Up next with its coordinator name.
  const off = snapOf(ms.rows, null)
  assert.ok(inTree(tree(off), 'tabL:leafL'))
})

test('a stale host keeps its attachments (cached data), and "Paired hosts" data from the file works', () => {
  const stale = cacaAutos().map((a) => ({ ...a, stale: true, seenAt: NOW - 3_600_000 }))
  assert.ok(!inTree(tree(snapOf([cacaRow()], stale)), ns(CACA, P.c189)))
})

test('Open last run opens the newest run\'s session on this Mac only', () => {
  const mac = auto('l1', 'x batch', MAC, [{ runNumber: 9, status: 'completed', paneKey: 'gone:gone' }, { runNumber: 8, status: 'completed', paneKey: 'tabL:leafL' }], { key: 'l1' })
  const s = snapOf([row('w', 'reputation', [agent('tabL:leafL', 'run 8', 'done', { terminal: 'term-l' })])], [mac])
  assert.deepEqual(runSession(s, mac), { workspaceId: 'w', terminal: 'term-l' }, 'the newest run whose session is still listed')
  assert.equal(runSession(s, { ...mac, panes: [] }), null)
  // caca's sessions open from its own sidebar: the workspace path stays as before.
  const caca = cacaAutos()[0]
  assert.equal(runSession(snapOf([cacaRow()], [caca]), caca), null)
})

// ---------- the poller: panes read, kept and saved ----------

const target = (h: { id: string; name: string }, env: string): HostTarget => ({ host: { id: h.id, environmentId: env, name: h.name, runtimeId: null }, reachable: true, stale: false, seenAt: NOW })
const runRow = (n: number, auto: string, paneKey: string | null, over: Record<string, unknown> = {}) => ({ automationId: auto, runNumber: n, status: 'completed', trigger: 'manual', startedAt: NOW - (200 - n) * 1000, workspaceId: 'r::/home/cacaking/reputation', sessionKind: 'terminal', terminalPaneKey: paneKey, ...over })
const autoRow = (id: string, name: string) => ({ id, name, prompt: 'SECRET', agentId: 'claude', enabled: true, rrule: '0 12 * * *', timezone: null, nextRunAt: NOW + 3_600_000, lastRunAt: null, runContext: { projectId: 'github:cyucelen/reputation', path: '/home/cacaking/reputation' }, sourceContext: null })
const CACA_RUNS = [
  runRow(189, CONVERSATIONS, P.c189), runRow(188, CONVERSATIONS, P.c188), runRow(187, CONVERSATIONS, P.c187), runRow(186, CONVERSATIONS, null), runRow(185, CONVERSATIONS, null), runRow(118, XBATCH, P.x118)
]
function fake(data: { runs: unknown[] } | 'fail', runsFail = false) {
  const calls: string[][] = []
  const state = { data, runsFail }
  const run = async (args: string[]) => {
    calls.push([...args])
    if (state.data === 'fail') throw new Error('no answer')
    if (args[1] === 'list') return { automations: [autoRow(CONVERSATIONS, 'reputation: conversations'), autoRow(XBATCH, 'reputation: x batch')] }
    if (args[1] === 'runs') { if (state.runsFail) throw new Error('runs failed'); return { runs: state.data.runs } }
    if (args[0] === 'project') return { projects: [{ id: 'github:cyucelen/reputation', displayName: 'reputation' }] }
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  return { calls, run, state }
}

test('the poller carries pane runs per host: newest 60 runs asked, only runs with a pane key kept, panes on the view', async () => {
  const f = fake({ runs: CACA_RUNS })
  let t = NOW
  const p = createAutomationsPoller({ run: f.run, targets: () => [target(CACA, 'env-caca')], file: null, now: () => t, localList: () => null })
  p.tick(); await p.idle()
  assert.ok(f.calls.some((a) => a[1] === 'runs' && a.includes('--limit') && a.includes('60') && a.includes('env-caca')))
  const v = p.view(OWNERS).filter((a) => a.host.id === CACA.id)
  assert.deepEqual(v.find((a) => a.id === CONVERSATIONS)!.panes!.map((x) => [x.runNumber, x.paneKey]), [[189, P.c189], [188, P.c188], [187, P.c187]], 'legacy runs 186 and 185 are not panes')
  assert.deepEqual(v.find((a) => a.id === XBATCH)!.panes!.map((x) => x.runNumber), [118])
  // the pane runs of a run that fell out of the window stay; a failed runs read changes nothing.
  f.state.data = { runs: [runRow(190, CONVERSATIONS, 'new:new')] }
  t = NOW + 6 * 60_000
  p.tick(); await p.idle()
  const after = p.view(OWNERS).find((a) => a.id === CONVERSATIONS && a.host.id === CACA.id)!
  assert.deepEqual(after.panes!.map((x) => x.runNumber), [190, 189, 188, 187])
  f.state.runsFail = true
  t = NOW + 12 * 60_000
  p.tick(); await p.idle()
  assert.deepEqual(p.view(OWNERS).find((a) => a.id === CONVERSATIONS && a.host.id === CACA.id)!.panes!.map((x) => x.runNumber), [190, 189, 188, 187], 'runs unreadable: nothing concluded')
})

test('a run keeps its number and takes its newest status; two hosts keep their own panes', () => {
  const merged = mergePaneRuns(
    [{ automationId: 'a', runNumber: 1, status: 'running', paneKey: 'p1', at: 1 }, { automationId: 'b', runNumber: 1, status: 'completed', paneKey: 'pb', at: 5 }],
    [{ automationId: 'a', runNumber: 1, status: 'completed', paneKey: 'p1', at: 1 }]
  )
  assert.deepEqual(merged.map((r) => [r.automationId, r.status]), [['b', 'completed'], ['a', 'completed']])
  const entries = (host: { id: string; name: string }) => ({ host, environmentId: null, items: [{ ...(autoRow('a', 'x') as any), key: `${host.id}|a`, host, environmentId: null, runs: [], lastRun: null, lastRunKnown: true, owner: null, projectId: null, path: null, runContext: {}, sourceContext: null }], projects: [], paneRuns: [{ automationId: 'a', runNumber: 1, status: 'completed', paneKey: host.id === 'local' ? 'one' : 'two', at: 1 }], seenAt: NOW, fresh: true, ok: true, reason: null, due: 0 })
  const views = viewsOf([entries(MAC), entries(CACA)] as any, [target(CACA, 'env-caca')], OWNERS, NOW)
  assert.deepEqual(views.map((v) => [v.host.id, v.panes!.map((x) => x.paneKey)]), [['local', ['one']], ['runtime:env-caca', ['two']]])
})

test('automations.json: version 2 keeps the panes, version 1 (an older file) still loads without them, no prompt saved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-flow-automation-sessions-'))
  const file = join(dir, 'automations.json')
  try {
    const f = fake({ runs: CACA_RUNS })
    const p = createAutomationsPoller({ run: f.run, targets: () => [target(CACA, 'env-caca')], file, now: () => NOW, localList: () => null })
    p.tick(); await p.idle()
    const text = readFileSync(file, 'utf8')
    assert.match(text, /"version":2/)
    assert.ok(text.includes(P.c189) && !/SECRET/.test(text))
    // A new session (cached data, host not answering yet) attaches at once.
    const cold = createAutomationsPoller({ run: () => new Promise(() => {}), targets: () => [{ ...target(CACA, 'env-caca'), reachable: null, stale: true }], file, now: () => NOW, localList: () => null })
    const cached = cold.view(OWNERS).find((a) => a.id === CONVERSATIONS && a.host.id === CACA.id)!
    assert.equal(cached.stale, true)
    assert.deepEqual(cached.panes!.map((x) => x.runNumber), [189, 188, 187])
    // The old file: version 1, no paneRuns.
    const old = JSON.parse(text)
    old.version = 1
    for (const h of old.hosts) delete h.paneRuns
    writeFileSync(file, JSON.stringify(old))
    assert.equal(parseSaved(readFileSync(file, 'utf8')).length, 2, 'this Mac and caca')
    const legacy = createAutomationsPoller({ run: () => new Promise(() => {}), targets: () => [target(CACA, 'env-caca')], file, now: () => NOW, localList: () => null })
    const items = legacy.view(OWNERS).filter((a) => a.host.id === CACA.id)
    assert.equal(items.length, 2)
    assert.ok(items.every((a) => (a.panes ?? []).length === 0))
    assert.equal(parseSaved('{"version":3,"hosts":[]}').length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
