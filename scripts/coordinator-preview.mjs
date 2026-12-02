// Isolated production-panel fixture: synthetic sessions and a fake bridge, never live Orca state.
// Run with Node, then open the printed localhost URL. Artifacts stay in ignored .orca/.
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.orca/coordinator-preview')
mkdirSync(output, { recursive: true })
execFileSync('npx', ['-y', 'esbuild', 'src/panel/app.ts', '--bundle', '--format=esm', '--tsconfig-raw={}', `--outfile=${join(output, 'app.js')}`], { cwd: root, stdio: 'inherit' })
// Linear and Token Speed fixtures for the sidebar sections: ?linear=off / ?speed=off turn those switches off (Settings → Features).
const { speedView, emptyHistory, addResponse, addNet } = await import('../src/token-speed.ts')
const T = Date.now(), MIN = 60_000
const hist = emptyHistory()
for (let m = 0; m < 50; m++) addResponse(hist, { model: m % 3 ? 'claude-opus-5-5' : 'claude-sonnet-5-5', out: 900 + (m * 137) % 700, start: T - (50 - m) * MIN, end: T - (50 - m) * MIN + 30_000 }, T)
for (let m = 0; m < 40; m++) addNet(hist, { at: T - (40 - m) * MIN, up: 40_000 + (m * 911) % 9000, down: 120_000 + (m * 1733) % 30_000, secs: 30, procs: 3 })
const speedWire = speedView(hist, T, { ready: true })
const linearWire = { wire: 1, urlBase: 'https://linear.app/acme/issue/', me: 'u1', teams: ['SHP'], cycles: [], sent: {}, lastSent: {}, at: T,
  states: [['In Progress', 'started', '#f2c94c'], ['Todo', 'unstarted', '#e2e2e2']], projects: [['Checkout', '#5e6ad2']], people: [['u1', 'You']], cycleIds: [],
  issues: [['SHP-12', 'Fix the cart total rounding', 2, 0, 0, 0, -1, Math.floor(T / 1000)], ['SHP-14', 'Validate coupon stacking', 3, 1, 0, 0, -1, Math.floor(T / 1000)], ['SHP-19', 'Empty-state copy for orders', 4, 1, -1, 0, -1, Math.floor(T / 1000)]] }
const agent = (pane, provider, title, extra = {}) => ({ paneKey: pane, agentType: provider, title, orcaSession: `session-${pane}`, live: true, state: 'working', coordinator: 'shop', leadPane: null, parentPane: null, dispatch: null, terminal: `term-${pane}`, question: null, workingMode: null, summary: null, ...extra })
const old = agent('old', 'claude', 'Original planning conversation', { state: 'waiting', question: 'Approve the original rollout?' })
const current = agent('current', 'codex', 'Replacement coordinator')
const member = (a) => ({ id: JSON.stringify(['folder:shop', 'session', a.orcaSession]), workspaceId: 'folder:shop', orcaSession: a.orcaSession, agentType: a.agentType, title: a.title, paneKey: a.paneKey, terminals: [a.terminal], resumeSessionId: `provider-${a.paneKey}`, lastAgent: a, agent: a })
const members = [member(old), member(current)]
const row = (id, a, extra = {}) => ({ id, name: a.title, branch: 'feature', repo: 'shop', path: '/fixture/shop', main: false, agents: [a], state: a.state, priority: null, card: null, parentId: null, liveTerminals: 1, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 1, createdAt: 1, pr: null, ...extra })
const fixture = { coordinatorProviders: [{id:'claude',name:'Claude'},{id:'codex',name:'Codex'},{id:'hermes',name:'Hermes'},{id:'antigravity',name:'Antigravity'}], handoverProviders: ['claude', 'codex'], source: 'cli', capacity: null, ready: true, focusedPanes: [], coordinators: [{ key: 'shop', name: 'Shop', repos: ['shop'], workspaceId: 'folder:shop', session: current, sessions: { version: 1, current: members[1].id, members }, members, routing: 'Some runs still route to a previous member. Pending asks retain their source.' }], rows: [
  row('folder:shop', agent('lead', 'claude', 'Planner workstream', { dispatch: 'open' }), { folderOf: 'shop', branch: null, main: true }),
  row('folder:shop', agent('worker', 'codex', 'Validate totals', { leadPane: 'lead', parentPane: 'lead', dispatch: 'open' }), { folderOf: 'shop', branch: null, main: true }),
  row('folder:shop', agent('helper', 'claude', 'Check edge cases', { leadPane: 'worker', parentPane: 'worker', dispatch: 'open' }), { folderOf: 'shop', branch: null, main: true }),
  row('folder:shop', agent('sibling', 'codex', 'Review planner copy', { leadPane: 'lead', parentPane: 'lead', dispatch: 'open' }), { folderOf: 'shop', branch: null, main: true }),
  row('feature:second', agent('second', 'codex', 'Independent workstream', { dispatch: 'open' })),
  row('folder:shop', agent('candidate', 'codex', 'Fresh same-provider conversation'), { folderOf: 'shop', branch: null, main: true })
] }
fixture.coordinators.push({ key: 'first', name: 'New coordinator', repos: [], workspaceId: null, session: null, sessions: { version: 1, current: null, members: [] }, members: [] })
// ?split=1 is the manual split. All session, terminal and run identities are local to the fixture.
const { projectSplit, splitRoots } = await import('../src/split-coordinators.ts')
const splitMain = agent('bounti-main', 'codex', 'Bounti coordination')
const splitAux = agent('bounti-aux', 'codex', 'Bounti coordination')
const breitner = agent('breitner', 'codex', 'Breitner shift scheduling', { parentPane: splitMain.paneKey, dispatch: 'open' })
const services = agent('services', 'claude', 'AIC lesson splitting', { parentPane: splitMain.paneKey, dispatch: 'open' })
const verifier = agent('verify', 'codex', 'Verify the private service', { parentPane: services.paneKey, leadPane: services.paneKey, dispatch: 'open' })
const des = agent('visibility', 'codex', 'Super admin visibility', { parentPane: splitAux.paneKey, leadPane: splitAux.paneKey, dispatch: 'open' })
const homeRow = a => row('folder:bounti', a, { name: 'bounti', repo: 'bounti', lastActivityAt: T - 12 * MIN, path: '/fixture/bounti', folderOf: 'bounti', branch: null, main: true })
const splitRows = [homeRow(splitAux), homeRow(breitner), row('mono:services', services), row('mono:services', verifier), row('mono:visibility', des)]
for (const a of [splitMain, splitAux, breitner, services, verifier, des]) {
  a.coordinator = 'bounti'
  a.terminal = 'term_' + a.paneKey
  a.model = { source: 'seen', name: a.agentType === 'claude' ? 'Opus 5.5' : 'GPT-6.2-Astra' }
}
for (const r of splitRows.filter(r => !r.folderOf)) { r.repo = 'mono'; r.lastActivityAt = T - 18 * 60 * MIN }
const saved = { ...member(splitMain), workspaceId: 'folder:bounti' }
const splitCoord = { key: 'bounti', name: 'bounti', repos: [], workspaceId: saved.workspaceId, session: splitMain,
  sessions: { version: 1, current: saved.id, members: [saved] }, members: [saved] }
const roots = splitRoots([{ path: '/fixture/bounti', agents: [splitMain, splitAux].map(a => ({
  address: a.terminal, paneKey: a.paneKey, orcaSessionId: a.orcaSession, parentPaneKey: null, hasLivePty: true
})) }], ['/fixture/bounti'])
splitCoord.split = projectSplit(splitCoord, [homeRow(splitMain), ...splitRows], roots, { roots,
  routes: [{ id: 'run-fixture-des', objective: 'DES-340 · Super admin visibility', coordinator_handle: splitMain.terminal },
    { id: 'run-fixture-adopt', objective: 'Adopt isola on-demand services', coordinator_handle: splitAux.terminal }],
  assignments: [breitner, services, verifier, des].map(a => ({ terminal: a.terminal, open: true, task: a.paneKey,
    run: a === breitner || a === des ? 'run-fixture-des' : 'run-fixture-adopt', parent: a === verifier ? services.paneKey : null })) })
if (!splitCoord.split) throw new Error('Split preview lacks verified fixture owners')
const splitFixture = { ...fixture, coordinators: [splitCoord], rows: splitRows }
// ?lost=1: this morning's restart (src/lost-leads-fixture.ts) through the real detection and placement:
// acme and orca-flow awake, each with the leads Orca abandoned drawn asleep under it.
const LL = await import('../src/lost-leads.ts')
const FX = await import('../src/lost-leads-fixture.ts')
const fake = async (args) => {
  const flag = (n) => args[args.indexOf(n) + 1]
  if (args[1] === 'run-list') return { runs: FX.RUNS }
  if (args[1] === 'worker-list') return { workers: (args.includes('--terminal-state') ? FX.RETAINED : FX.NEWEST)[flag('--run')] ?? [] }
  if (args[1] === 'worker-show') return FX.SHOWN[flag('--dispatch')] ?? { dispatch: { followUpOf: null }, worker: {} }
  if (args[1] === 'task-list') return { tasks: FX.TASKS[flag('--run')] ?? [] }
}
const lostFound = await LL.findLostLeads(fake, {}, new Map(FX.RECOVERED.map((l) => [l.pane, { title: l.title, agentType: l.agent, orcaSession: l.orcaSession }])), FX.NOW, undefined, () => true)
const lostLeads = LL.placeAll(lostFound, { ledger: {}, owners: FX.OWNERS, coordinators: FX.COORDINATORS, runs: FX.RUNS.map((r) => ({ id: r.id, terminal: r.coordinator_handle })), live: FX.LIVE })
const lostCoord = (key, session) => { const m = { ...member(session), workspaceId: `folder:${key}` }; return { key, name: key, repos: [], workspaceId: m.workspaceId, session, sessions: { version: 1, current: m.id, members: [m] }, members: [m] } }
const acmeMain = agent('acme-main', 'claude', 'Acme coordination', { coordinator: 'acme', model: { source: 'seen', name: 'Opus 5.5' } })
const flowMain = agent('flow-main', 'claude', 'Orca Flow coordination', { coordinator: 'orca-flow', model: { source: 'seen', name: 'Opus 5.5' } })
const germany = agent('germany', 'claude', 'Germany shift scheduling rule set templates', { coordinator: 'acme', dispatch: 'open', state: 'waiting', model: { source: 'seen', name: 'Opus 5.5' } })
const keep = agent('keep', 'claude', 'Orca Flow agent state loss', { coordinator: 'orca-flow', dispatch: 'open', model: { source: 'seen', name: 'Opus 5.5' } })
const lostFixture = { ...fixture, coordinators: [lostCoord('acme', acmeMain), lostCoord('orca-flow', flowMain)], lostLeads,
  rows: [row('folder:acme', germany, { repo: 'acme', path: '/fixture/acme', folderOf: 'acme', branch: null, main: true, lastActivityAt: T - 9 * MIN }), row('flow:keep', keep, { repo: 'orca-flow', lastActivityAt: T - 2 * MIN })] }
// ?asleep=1: the ?lost=1 fixture plus two Asleep leads under acme (a closed conversation: liveTerminals 0, no
// terminal), each still leading an open worker (the tree draws a sleeping lead only then): one with a saved
// provider id (resumeId, a click resumes it) and one without, beside the awake and lost rows.
const sleepy = (pane, title, resumeId) => row('folder:acme', agent(pane, 'claude', title, { live: false, state: 'done', terminal: null, coordinator: 'acme', dispatch: 'open', model: { source: 'seen', name: 'Opus 5.5' }, summary: { title, goal: '', since: '', needs: { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role: 'lead', updatedAt: 1 } }), { repo: 'acme', path: '/fixture/acme', folderOf: 'acme', branch: null, main: true, liveTerminals: 0, lastActivityAt: T - 3 * 60 * MIN, ...(resumeId ? { resumeId } : {}) })
const under = (pane, lead, title) => row(`flow:${pane}`, agent(pane, 'codex', title, { coordinator: 'acme', leadPane: lead, parentPane: lead, dispatch: 'open', model: { source: 'seen', name: 'GPT-6.2-Astra' } }), { repo: 'acme', lastActivityAt: T - 4 * MIN })
const asleepFixture = { ...lostFixture, rows: [...lostFixture.rows, sleepy('sleep-id', 'Sleeping lead with a saved id', 'provider-sleep-id'), under('w-id', 'sleep-id', 'Worker under the resumable lead'), sleepy('sleep-noid', 'Sleeping lead without an id'), under('w-noid', 'sleep-noid', 'Worker under the id-less lead')] }
// ?umbrella=1: the Northwind case. A triage lead in the coordinator's folder asked for worktrees; the coordinator started three
// build leads, linked under it (umbrellaPane): ACME-4354 and ACME-4286 with workers, ACME-4286's worker and ACME-4225 waiting on you.
// Right-click a lead for Put under… / Remove from…; the fixture applies it (sidebar.umbrella below), so the tree moves as it would.
const sum = (title, role, askText) => ({ title, about: '', glance: askText ?? '', goal: '', since: '', needs: askText ? { type: 'decision', ask: askText, options: [] } : { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role, updatedAt: 1 })
const bm = { source: 'seen', name: 'Opus 5.5' }
const mk = (pane, title, role, extra = {}) => agent(pane, 'claude', title, { coordinator: 'acme', dispatch: 'open', model: bm, summary: sum(title, role, extra.ask), ...(extra.state ? { state: extra.state } : {}), ...(extra.lead ? { leadPane: extra.lead, parentPane: extra.lead } : {}), ...(extra.umbrella ? { umbrellaPane: extra.umbrella } : {}) })
const triage = mk('triage', 'Northwind print feedback triage', 'lead')
const b4354 = mk('b4354', 'ACME-4354 Print margins on shift PDFs', 'lead', { umbrella: 'triage' })
const b4286 = mk('b4286', 'ACME-4286 Rename the print legend', 'lead', { umbrella: 'triage' })
const b4225 = mk('b4225', 'ACME-4225 Landscape export', 'lead', { umbrella: 'triage', state: 'waiting', ask: 'Ship the PDF fix before the export?' })
const w4354 = mk('w4354', 'Check margins on A4 and Letter', 'worker', { lead: 'b4354' })
const w4286 = mk('w4286', 'Which legend wording?', 'worker', { lead: 'b4286', state: 'waiting', ask: 'Use "Shift" or "Duty" in the legend?' })
const wrow = (id, a, extra = {}) => row(id, a, { repo: 'acme', path: '/fixture/acme-' + id, lastActivityAt: T - 4 * MIN, ...extra })
const umbrellaCoord = lostCoord('acme', mk('acme-main', 'Acme coordination', 'coordinator'))
const umbrellaFixture = { ...fixture, coordinators: [umbrellaCoord, { ...umbrellaCoord, key: 'orca-flow', name: 'orca-flow', workspaceId: 'folder:orca-flow', session: null, sessions: { version: 1, current: null, members: [] }, members: [] }], rows: [
  row('folder:acme', triage, { repo: 'acme', path: '/fixture/acme', folderOf: 'acme', branch: null, main: true, createdAt: 1, lastActivityAt: T - 6 * MIN }),
  wrow('wt:4354', b4354, { branch: 'ACME-4354', createdAt: 2, pr: { number: 812, url: 'https://example.invalid/pull/812', state: 'open', checks: 'pending' }, linearIssue: 'ACME-4354' }),
  { ...wrow('wt:4354', w4354, { branch: 'ACME-4354', createdAt: 2 }) },
  wrow('wt:4286', b4286, { branch: 'ACME-4286', createdAt: 3, linearIssue: 'ACME-4286' }),
  wrow('wt:4286', w4286, { branch: 'ACME-4286', createdAt: 3 }),
  wrow('wt:4225', b4225, { branch: 'ACME-4225', createdAt: 4, linearIssue: 'ACME-4225' })
] }
// ?unlinked=1: leads running again in a new terminal with no Orca dispatch (src/lost-leads.ts relink), one per
// reason, through the real classification: relinks when idle, relinking, coordinator asleep, coordinator lost
// its run, task moved on (Reattach on the row; none while its coordinator is asleep), runs twice, relink failed.
// Their rows show under orca-flow with the reason on hover.
const { withUnlinked } = await import('../src/worker.ts')
const UL = (pane, title, state, over = {}) => {
  const conversation = { agent: 'claude', id: `conv-${pane}` }
  const ledger = { [`ctx_${pane}`]: { dispatchId: `ctx_${pane}`, runId: 'run_flow', taskId: `task_${pane}`, coordinator: 'orca-flow', coordinatorHandle: 'term_flow-main', coordinatorPane: null, title, agentType: 'claude', path: `/fixture/orca-flow/${pane}`, paneKey: `old-${pane}`, orcaSession: `old-${pane}`, seen: '2026-11-30', conversation } }
  const probe = { paneKey: pane, terminal: `term_${pane}`, orcaSession: `session-${pane}`, agentType: 'claude', conversation, state, coordinator: 'you', title }
  const fact = { state: 'stopped', stage: 'process_stopped', status: 'failed', assignee: `term_old-${pane}`, taskId: `task_${pane}`, runId: 'run_flow', lastError: null, latestOfTask: `ctx_${pane}`, ...over.fact }
  return LL.classifyUnlinked(LL.unlinkedCandidates([probe], ledger, new Map()), {
    facts: new Map([[`ctx_${pane}`, fact]]), tasks: new Map([['run_flow', over.tasks ?? [{ id: `task_${pane}`, status: 'blocked' }]]]),
    live: new Map([[`term_${pane}`, 'tab:' + pane], ...(over.asleep ? [] : [['term_flow-main', 'tab:flow']]), ...(over.live ?? [])]), runs: [{ id: 'run_flow', terminal: 'term_flow-main' }],
    ledger, coordinators: [], memory: new Map(over.memory ? [[`claude:conv-${pane}`, over.memory]] : []), nameOf: () => 'orca-flow', now: T
  })
}
const unlinkedLeads = [
  ...UL('ul-busy', 'Working, relinks when idle', 'working'),
  ...UL('ul-now', 'Idle, being relinked', 'done'),
  ...UL('ul-asleep', 'Coordinator asleep', 'done', { asleep: true }),
  ...UL('ul-fenced', 'Coordinator lost its run', 'done', { memory: { failures: 1, at: T - 10_000, sender: 'term_flow-main', code: 'consumer_fenced', error: 'consumer_fenced: not bound to the Run' } }),
  ...UL('ul-moved', 'Task retried elsewhere', 'done', { tasks: [{ id: 'task_ul-moved', status: 'dispatched', dispatchId: 'ctx_retry' }] }),
  ...UL('ul-done', 'Task completed, coordinator asleep', 'done', { asleep: true, tasks: [{ id: 'task_ul-done', status: 'completed' }] }),
  ...UL('ul-twice', 'Same conversation in two tabs', 'done', { fact: { state: 'ready', stage: 'input_accepted', status: 'dispatched', assignee: 'term_other' }, live: [['term_other', 'tab:other']] }),
  ...UL('ul-failed', 'Last relink failed', 'done', { memory: { failures: 2, at: T - 10_000, sender: 'term_flow-main', code: 'failed', error: 'Orca did not bind a new dispatch (delivery: unknown).' } })
]
const ulRows = unlinkedLeads.map((u) => row(`flow:${u.agent.paneKey}`, agent(u.agent.paneKey, 'claude', u.agent.title, { coordinator: 'you', state: u.agent.state, terminal: u.agent.terminal, model: { source: 'seen', name: 'Opus 5.5' }, summary: { title: u.agent.title, goal: '', since: '', needs: { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role: 'lead', updatedAt: 1 } }), { repo: 'orca-flow', lastActivityAt: T - 5 * MIN }))
const unlinkedFixture = { ...fixture, coordinators: [lostCoord('orca-flow', flowMain)], rows: withUnlinked(ulRows, unlinkedLeads) }
if (unlinkedLeads.length !== 8) throw new Error(`Unlinked preview expected 8 leads, got ${unlinkedLeads.length}`)
const LIGHT = { '--orca-background': '#f7f7f9', '--orca-foreground': '#1c1c20', '--orca-muted-foreground': '#5f5f69', '--orca-border': '#e1e1e7', '--orca-accent': '#ececf0' }
// ?w=340 narrows the page to a sidebar's width (Chrome's windows are wider; crop the shot); ?theme=light draws Orca's light colors; ?fold=1 folds the umbrella lead's builds once drawn (?umbrella=1).
const bridge = `<script>
if (new URLSearchParams(location.search).get('theme') === 'light') { document.documentElement.classList.add('light'); for (const [k, v] of Object.entries(${JSON.stringify(LIGHT)})) document.documentElement.style.setProperty(k, v); }
if (new URLSearchParams(location.search).has('w')) document.documentElement.style.width = new URLSearchParams(location.search).get('w') + 'px';
// ?menu=<pane> right-clicks that agent's row, and &item=<text> then clicks the menu item with that text (e.g. menu=b4225&item=Put under).
if (new URLSearchParams(location.search).has('menu')) { const q = new URLSearchParams(location.search); const t = setInterval(() => { const r = document.querySelector('[data-menu="agent:' + q.get('menu') + '"]'); if (!r) return; clearInterval(t); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 90, clientY: b.top + 10 })); if (q.has('item')) setTimeout(() => [...document.querySelectorAll('.ctx [data-i]')].find((i) => i.textContent.includes(q.get('item')))?.click(), 300); }, 100); }
if (new URLSearchParams(location.search).has('fold')) { const t = setInterval(() => { const b = document.querySelector('[data-fold^="umbrella:"]'); if (b) { clearInterval(t); b.click(); } }, 100); }
const fixture = new URLSearchParams(location.search).has('umbrella') ? ${JSON.stringify(umbrellaFixture).replaceAll('<', '\\u003c')} : new URLSearchParams(location.search).has('unlinked') ? ${JSON.stringify(unlinkedFixture).replaceAll('<', '\\u003c')} : new URLSearchParams(location.search).has('asleep') ? ${JSON.stringify(asleepFixture).replaceAll('<', '\\u003c')} : new URLSearchParams(location.search).has('lost') ? ${JSON.stringify(lostFixture).replaceAll('<', '\\u003c')} : new URLSearchParams(location.search).has('split') ? ${JSON.stringify(splitFixture).replaceAll('<', '\\u003c')} : ${JSON.stringify(fixture).replaceAll('<', '\\u003c')};
// ?lost=asleep: their coordinators are asleep (no sender), so a lost lead cannot restore yet.
if (new URLSearchParams(location.search).get('lost') === 'asleep') fixture.lostLeads = fixture.lostLeads.map((l) => ({ ...l, sender: null }));
// ?lost=moved: the lead whose tab was closed (ctx_3e275e45d0e5) has a task someone else completed, so it offers Reattach, not Restore.
if (new URLSearchParams(location.search).get('lost') === 'moved') fixture.lostLeads = fixture.lostLeads.map((l) => l.dispatchId === 'ctx_3e275e45d0e5' ? { ...l, movedOn: { why: 'settled', short: 'task completed', detail: 'its task was completed', status: 'completed' } } : l);
fixture.features = { linear: new URLSearchParams(location.search).get('linear') !== 'off', tokenSpeed: new URLSearchParams(location.search).get('speed') !== 'off' };
const listeners = new Map();
window.previewCalls = [];
window.previewLaunches = [];
window.previewResumes = [];
let firstPending = false;
const neverStarted = (name='New coordinator',key='first') => ({key,name,repos:[],workspaceId:null,session:null,sessions:{version:1,current:null,members:[]},members:[]});
window.orca = { plugin: {
 request: async (name, data) => {
  previewCalls.push({name, data});
  const c = fixture.coordinators[0];
  if(name==='sidebar.list') return structuredClone(fixture);
  if(name==='sidebar.linear') return new URLSearchParams(location.search).get('linear')==='off' ? null : ${JSON.stringify(linearWire)};
  if(name==='sidebar.tokenSpeed') return ${JSON.stringify(speedWire)};
  if(name==='sidebar.createCoordinator') { fixture.coordinators.push(neverStarted(data.name,data.name));listeners.get('sidebar.changed')?.(structuredClone(fixture));return {ok:true}; }
  if(name==='sidebar.openCoordinator') {
   const c=fixture.coordinators.find(c=>c.key===data.key);
   if(c.session) return {ok:true,kind:'opened'};
   const saved=c.sessions?.members.find(m=>m.id===c.sessions.current);
   if(saved?.resumeSessionId) {
    previewResumes.push({provider:saved.agentType,sessionId:saved.resumeSessionId});
    const a={...saved.lastAgent,live:true,state:'working'};
    c.session=a;for(const m of c.members)if(m.id===saved.id)m.agent=a;
    listeners.get('sidebar.changed')?.(structuredClone(fixture));return {ok:true,kind:'resumed'};
   }
   if(firstPending) return {ok:true,kind:'starting'};
   const choices=fixture.coordinatorProviders;
   const selected=data.provider ? choices?.find(p=>p.id===data.provider) : choices?.length===1 ? choices[0] : null;
   if(!selected) return {ok:false,kind:'provider',providers:choices??[],error:data.provider ? 'That provider is no longer available. Choose an enabled provider or check Orca Settings → Agents.' : choices===null ? 'Could not check agent availability. Retry, or check Orca Settings → Agents.' : !choices.length ? 'No supported provider is enabled. Install or enable an agent with coordinator session tracking in Orca Settings → Agents, then Retry.' : 'Choose a provider for the first conversation.'};
   firstPending=true; previewLaunches.push({key:data.key,provider:selected.id});
   await new Promise(resolve=>setTimeout(resolve,250));
   const a={...fixture.rows[0]?.agents[0],paneKey:'first-pane',agentType:selected.id,title:'First conversation',orcaSession:'first-session',terminal:'term-first',live:true,state:'working',parentPane:null,dispatch:null,coordinator:data.key,leadPane:null};
   const m={id:'first-member',workspaceId:'folder:'+data.key,orcaSession:a.orcaSession,agentType:a.agentType,title:a.title,paneKey:a.paneKey,terminals:[a.terminal],agent:a,lastAgent:a};
   c.session=a;c.workspaceId=m.workspaceId;c.members=[m];c.sessions={version:1,current:m.id,members:[m]};firstPending=false;
   listeners.get('sidebar.changed')?.(structuredClone(fixture));return {ok:true,kind:'started'};
  }
  if(name==='sidebar.umbrella') {
   // Synthetic link and unlink on the fixture's own agents (the worker refuses self and loops; the menu never offers them).
   const a=fixture.rows.flatMap(r=>r.agents).find(a=>a.paneKey===data.pane);
   if(!a) return {ok:false,error:'That lead is not open.'};
   if(data.umbrella) a.umbrellaPane=data.umbrella; else delete a.umbrellaPane;
   listeners.get('sidebar.changed')?.(structuredClone(fixture));return {ok:true};
  }
  if(name==='sidebar.restoreLeads') {
   // Synthetic Restore: each lead comes back after a moment; the fixture's own leads only.
   await new Promise(resolve=>setTimeout(resolve,900));
   return {ok:true,outcomes:data.dispatchIds.map(id=>({dispatchId:id,ok:true,restored:{dispatchId:'ctx_preview_'+id.slice(4,8),taskId:'task_preview',terminal:'term_preview',delivery:'reopened'}}))};
  }
  if(name==='sidebar.handover') {
   c.handover={provider:data.provider,phase:'launching'};
   listeners.get('sidebar.changed')?.(structuredClone(fixture));
   await new Promise(resolve=>setTimeout(resolve,1200));
   c.handover={provider:data.provider,phase:'launching',error:'Synthetic launch reply lost. Retry replays the same operation; the original stays current.'};
   listeners.get('sidebar.changed')?.(structuredClone(fixture));
   return {ok:false,error:c.handover.error};
  }
  if(name==='sidebar.coordinatorHistory') return {title:c.members.find(m=>m.id===data.member).title,text:'Synthetic historical scrollback.\\nOriginal approval remains with this source session.\\n<script>escaped content<\\/script>',truncated:true};
  if(name==='sidebar.coordinatorSessions') {
   if(data.action==='select') { const m=c.members.find(m=>m.orcaSession===data.orcaSession&&m.workspaceId===data.workspaceId);if(m){c.sessions.current=m.id;c.session=m.agent;} }
   if(data.action==='current') { c.sessions.current=data.member; c.session=c.members.find(m=>m.id===data.member).agent; }
   if(data.action==='associate') {
    const r=fixture.rows.find(r=>r.id===data.workspaceId&&r.agents.some(a=>a.paneKey===data.paneKey));
    const a=r.agents[0]; const m={id:JSON.stringify([r.id,'session',a.orcaSession]),workspaceId:r.id,orcaSession:a.orcaSession,agentType:a.agentType,title:a.title,paneKey:a.paneKey,terminals:[a.terminal],lastAgent:a,agent:a};
    c.members.push(m);c.sessions.members=c.members;fixture.rows=fixture.rows.filter(x=>x!==r);
   }
   listeners.get('sidebar.changed')?.(structuredClone(fixture));return {ok:true};
  }
  return {opened:true,ok:true};
 },on:(name,fn)=>{listeners.set(name,fn);return()=>listeners.delete(name)}
},storage:{get:async()=>null,set:async()=>{}},shell:{openExternal:async()=>{}}};
window.fixtureState=()=>structuredClone(fixture);
window.previewNeverStarted=()=>{fixture.coordinators=[neverStarted()];fixture.rows=[];previewCalls.length=0;previewLaunches.length=0;firstPending=false;listeners.get('sidebar.changed')?.(structuredClone(fixture));};
window.previewFirstProviders=(providers)=>{fixture.coordinatorProviders=providers;listeners.get('sidebar.changed')?.(structuredClone(fixture));};
window.previewSleepCurrent=()=>{const c=fixture.coordinators[0];for(const m of c.members)if(m.id===c.sessions.current){m.lastAgent={...m.agent,live:false};m.resumeSessionId='native-original-'+m.agentType;m.agent=null;}c.sessions.members=structuredClone(c.members);c.session=null;listeners.get('sidebar.changed')?.(structuredClone(fixture));};
window.previewAvailable=(providers)=>{fixture.handoverProviders=providers;listeners.get('sidebar.changed')?.(structuredClone(fixture));};
window.previewProvider=(provider)=>{const c=fixture.coordinators[0];c.session.agentType=provider;for(const m of c.members)if(m.id===c.sessions.current){m.agentType=provider;m.agent.agentType=provider;}delete c.handover;listeners.get('sidebar.changed')?.(structuredClone(fixture));};
</script>`
const html = readFileSync(join(root, 'src/panel/index.html'), 'utf8').replace('<head>', '<head><title>Coordinator fixture · Orca Flow</title>').replace('<script type="module" src="./app.ts"></script>', `${bridge}<script type="module" src="./app.js"></script>`)
const assets = new Map([['/', ['text/html', html]], ['/panel.css', ['text/css', readFileSync(join(root, 'src/panel/panel.css'))]], ['/app.js', ['text/javascript', readFileSync(join(output, 'app.js'))]]])
const server = createServer((req, res) => { const a = assets.get(new URL(req.url, 'http://x').pathname); if(!a){res.writeHead(404);res.end();return} res.writeHead(200, {'Content-Type': a[0]});res.end(a[1]) })
server.listen(Number(process.env.ORCA_FLOW_PREVIEW_PORT || 0), '127.0.0.1', () => console.log(`Coordinator fixture: http://127.0.0.1:${server.address().port}`))
