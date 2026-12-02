// The umbrella lead in the sidebar: a lead drawn under the lead that asked for its worktree, the rollup
// on the umbrella row (kept while its builds are folded), Option+1..9, Up next, and the right-click
// menu's Put under… / Remove from… (never a loop). The Northwind case: a triage lead in the
// coordinator's folder, three build leads in worktrees of their own, two with workers.
import { assert, test } from 'orca/testing'
import type { AgentInfo, AgentSummary, Coordinator, Snapshot, WorkspaceRow } from './protocol.ts'
import { chatTargets, emptyUi, render, umbrellaKey, umbrellaMenuPlan } from './view.ts'

const summary = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  title: 'Work', about: '', glance: '', goal: '', since: '', needs: { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role: 'lead', updatedAt: 1, ...over
})
const ask = (glance: string) => summary({ glance, needs: { type: 'decision', ask: glance, options: [] } })
const agent = (paneKey: string, title: string, state: AgentInfo['state'], over: Partial<AgentInfo> = {}): AgentInfo => ({
  paneKey, title, state, agentType: 'claude', summary: summary(), workingMode: null, coordinator: 'acme', leadPane: null, parentPane: null, orcaSession: null,
  dispatch: 'open', terminal: `term-${paneKey}`, question: null, live: true, ...over
})
const row = (id: string, agents: AgentInfo[], over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({
  id, name: id, branch: id, repo: 'acme', path: `/w/${id}`, main: false, agents, state: agents[0]?.state ?? null, priority: null, card: null, parentId: null,
  liveTerminals: 1, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over
})
const folder = (agents: AgentInfo[], over: Partial<WorkspaceRow> = {}) => row('folder:acme', agents, { folderOf: 'acme', branch: null, main: true, ...over })
const coordinator = (over: Partial<Coordinator> = {}): Coordinator =>
  ({ key: 'acme', name: 'acme', repos: [], workspaceId: 'folder:acme', session: agent('p-coord', 'Acme coordination', 'done', { summary: summary({ role: 'coordinator' }) }), ...over })

const ASK = summary({ role: 'worker', needs: { type: 'decision', ask: 'Which copy?', options: [] }, glance: 'Which copy?' })
/** The Northwind case. Rows in start order: triage, then ACME-4354 (a worker), ACME-4286 (a worker that asks), ACME-4225 (asks itself). */
function northwind(over: { triage?: AgentInfo; triageRow?: Partial<WorkspaceRow>; coordinators?: Coordinator[] } = {}): Snapshot {
  const triage = over.triage ?? agent('p-triage', 'Northwind print feedback triage', 'working')
  const build = (n: string, extra: Partial<AgentInfo> = {}) => agent(`p-${n}`, `BOU-${n} ${n}`, 'working', { umbrellaPane: triage.paneKey, ...extra })
  const b1 = build('4354'), b2 = build('4286'), b3 = build('4225', { state: 'waiting', summary: ask('Ship the PDF fix first?') })
  const w1 = agent('p-4354-w', 'Check PDF margins', 'working', { leadPane: b1.paneKey, summary: summary({ role: 'worker' }) })
  const w2 = agent('p-4286-w', 'Pick the print copy', 'waiting', { leadPane: b2.paneKey, summary: ASK })
  return {
    source: 'cli', capacity: null, coordinators: over.coordinators ?? [coordinator()],
    rows: [
      folder([triage], { createdAt: 1, ...over.triageRow }),
      row('acme-4354', [b1, w1], { createdAt: 2 }), row('acme-4286', [b2, w2], { createdAt: 3 }), row('acme-4225', [b3], { createdAt: 4 })
    ]
  }
}

/** The tree's rows, top to bottom: [pane, depth]. */
const rows = (main: string) => [...main.matchAll(/data-menu="agent:([^"]+)"[^>]*data-depth="(\d+)"/g)].map((m) => [m[1], Number(m[2])])
const group = (main: string) => /<div class="group">([\s\S]*?)<\/div><\/section>/.exec(main)![1]

test('a build lead is drawn under its umbrella lead, its own workers below it, all in one lane', () => {
  const { main } = render(northwind(), emptyUi())
  assert.deepEqual(rows(main), [
    ['p-triage', 0], ['p-4354', 1], ['p-4354-w', 2], ['p-4286', 1], ['p-4286-w', 2], ['p-4225', 1]
  ])
  assert.equal(group(main).match(/class="lane"/g)!.length, 1, 'umbrella and builds hang on one trunk')
})

test('without an umbrella link the builds are flat siblings, as before', () => {
  const flat = northwind()
  for (const r of flat.rows) for (const a of r.agents) delete a.umbrellaPane
  const { main } = render(flat, emptyUi())
  assert.deepEqual(rows(main), [['p-triage', 0], ['p-4354', 0], ['p-4354-w', 1], ['p-4286', 0], ['p-4286-w', 1], ['p-4225', 0]])
  assert.ok(!main.includes('umb-fold'), 'no umbrella row, no summary')
})

test('an umbrella in a worktree of its own works the same', () => {
  const s = northwind()
  const triage = s.rows[0].agents[0]
  s.rows[0] = row('triage-wt', [triage], { createdAt: 1 })
  const { main } = render(s, emptyUi())
  assert.deepEqual(rows(main).map(([p]) => p), ['p-triage', 'p-4354', 'p-4354-w', 'p-4286', 'p-4286-w', 'p-4225'])
  assert.deepEqual(rows(main).map(([, d]) => d), [0, 1, 2, 1, 2, 1])
})

test('an asleep umbrella stays drawn at the head of its lane while a build is open, and takes no number', () => {
  const asleepTriage = agent('p-triage', 'Northwind print feedback triage', 'done', { live: false, terminal: null })
  const s = northwind({ triage: asleepTriage, triageRow: { liveTerminals: 0, resumeId: 'sess' } })
  const main = render(s, emptyUi()).main
  assert.deepEqual(rows(main).map(([p]) => p), ['p-triage', 'p-4354', 'p-4354-w', 'p-4286', 'p-4286-w', 'p-4225'])
  assert.match(main, /data-menu="agent:p-triage"[^>]*data-node="sleeping"/)
  assert.ok(!chatTargets(s).some((t) => t.key === 'agent:p-triage'), 'a key press never resumes a sleeping lead')
  // When every build is done and out of work, the sleeping umbrella leaves the tree like any sleeping lead.
  const done = northwind({ triage: asleepTriage, triageRow: { liveTerminals: 0 } })
  for (const r of done.rows.slice(1)) for (const a of r.agents) { a.state = 'done'; a.summary = summary({ role: 'worker' }); a.dispatch = 'settled' }
  assert.ok(!rows(render(done, emptyUi()).main).some(([p]) => p === 'p-triage'))
})

test('a run route (split.parents) still places a lead before its umbrella does', () => {
  const s = northwind({ coordinators: [coordinator({ split: { parents: { 'p-4286': 'p-4354' }, auxiliary: [], mainRuns: [] } as unknown as Coordinator['split'] })] })
  const main = render(s, emptyUi()).main
  assert.deepEqual(rows(main), [['p-triage', 0], ['p-4354', 1], ['p-4354-w', 2], ['p-4286', 2], ['p-4286-w', 3], ['p-4225', 1]])
})

test('an umbrella that is not in the lead\'s coordinator team does not move it', () => {
  const s = northwind()
  s.rows[0].agents[0].coordinator = 'other'
  s.coordinators.push(coordinator({ key: 'other', name: 'other', workspaceId: 'folder:other' }))
  const main = render(s, emptyUi()).main
  assert.deepEqual(rows(main).filter(([p]) => String(p).startsWith('p-4')).map(([, d]) => d), [0, 1, 0, 1, 0], 'builds stay roots of their own coordinator')
})

test('a lead linked under one of its own workers does not loop the tree', () => {
  const s = northwind()
  s.rows[0].agents[0].umbrellaPane = 'p-4354-w'
  const main = render(s, emptyUi()).main
  assert.equal(new Set(rows(main).map(([p]) => p)).size, 6, 'each pane once')
  assert.equal(rows(main).length, 6)
})

/** The umbrella's row markup: from its opening tag to the next row. */
const umbrellaRow = (main: string) => /<div class="item[^"]*\bumbrella\b[^"]*"[^>]*>[\s\S]*?<\/div>/.exec(main)![0]

test('the umbrella row says how many builds wait on you (builds and their workers alike), and never counts the builds', () => {
  const { main } = render(northwind(), emptyUi())
  // ACME-4286's worker asks, ACME-4225 asks itself, ACME-4354 only works: 2 need you.
  assert.match(main, /<span class="umb-sum needs">2 need you<\/span>/)
  assert.ok(!/builds?\b/i.test(umbrellaRow(main).replace(/aria-label="[^"]*"/, '')), 'no build count on the row')
  assert.match(main, /class="umb-fold" data-fold="umbrella:p-triage" aria-expanded="true"/, 'expanded by default')
  const quiet = northwind()
  quiet.rows[2].agents[1].state = 'working'; quiet.rows[2].agents[1].summary = summary({ role: 'worker' })
  quiet.rows[3].agents[0].state = 'working'; quiet.rows[3].agents[0].summary = summary()
  const quietRow = umbrellaRow(render(quiet, emptyUi()).main)
  assert.ok(!/umb-sum/.test(quietRow), 'no summary span when nothing needs you')
  assert.ok(!/\bbuilds?\b/i.test(quietRow.replace(/aria-label="[^"]*"/, '')), 'nor a build count')
  assert.match(quietRow, /<span class="t"><span class="umb-name">Northwind print feedback triage<\/span><\/span>/)
  const one = northwind()
  one.rows[2].agents[1].state = 'working'; one.rows[2].agents[1].summary = summary({ role: 'worker' })
  assert.match(render(one, emptyUi()).main, /<span class="umb-sum needs">1 needs you<\/span>/)
  const single = northwind()
  single.rows = single.rows.slice(0, 2)
  assert.ok(!/umb-sum|\b1 build\b/.test(render(single, emptyUi()).main), 'one quiet build shows nothing under the name')
})

test('the whole umbrella row focuses its lead; only the chevron folds, and the summary is plain text', () => {
  const { main } = render(northwind(), emptyUi())
  const html = umbrellaRow(main)
  const tag = /^<div[^>]*>/.exec(html)![0]
  // The row element carries the open attrs a lead's button row would, and is keyboard-reachable.
  assert.match(tag, /data-open="folder:acme"/)
  assert.match(tag, /data-terminal="term-p-triage"/)
  assert.match(tag, /role="button" tabindex="0"/)
  assert.ok(!/data-fold/.test(tag))
  // The name span carries no click attrs of its own; the summary is plain text.
  assert.match(html, /<span class="t"><span class="umb-name">/)
  assert.match(html, /<span class="umb-sum needs">2 need you<\/span>/)
  assert.ok(!/data-/.test(/<span class="umb-sum[^>]*>/.exec(html)![0]))
  // The only data-fold of this umbrella is its chevron button.
  const folds = main.match(/data-fold="umbrella:p-triage"/g) ?? []
  assert.equal(folds.length, 1)
  assert.match(html, /<button class="umb-fold" data-fold="umbrella:p-triage"/)
  assert.ok(!/data-fold/.test(html.replace(/<button class="umb-fold"[\s\S]*?<\/button>/, '')))
  // Same attrs as the same lead's ordinary button row (the umbrella's builds have none, so compare against a lone lead).
  const lone = northwind()
  lone.rows = lone.rows.slice(0, 1)
  const plain = /<button class="item[^"]*"([^>]*)>/.exec(render(lone, emptyUi()).main)![1]
  assert.match(plain, /data-open="folder:acme"/)
  assert.match(plain, /data-terminal="term-p-triage"/)
})

test('an umbrella row that is also removable keeps its remove button, and the row still opens', () => {
  const triage = agent('p-triage', 'Northwind print feedback triage', 'done', { dispatch: 'settled' })
  const s = northwind({ triage, triageRow: { folderOf: undefined, main: false, branch: 'triage', id: 'triage-wt' } })
  // Every build and worker under it finished, so nothing holds the umbrella's worktree.
  for (const r of s.rows.slice(1)) r.agents.forEach((a) => { a.state = 'done'; a.dispatch = 'settled'; a.summary = summary({ role: a.leadPane ? 'worker' : 'lead' }) })
  const html = umbrellaRow(render(s, emptyUi()).main)
  const remove = /<button class="act" data-remove="triage-wt" data-target="agent:p-triage">remove<\/button>/.exec(html)
  assert.ok(remove, 'the row offers remove')
  // The row opens its lead; the remove button carries no open or fold attrs, so its click (handled first) cannot also focus.
  assert.match(/^<div[^>]*>/.exec(html)![0], /data-open="triage-wt"/)
  assert.ok(!/data-open|data-fold/.test(remove[0]))
  assert.equal(html.match(/data-fold=/g)?.length, 1, 'only the chevron folds')
})

test('a build asking and its worker asking count once', () => {
  const s = northwind()
  s.rows[1].agents[0].state = 'waiting'; s.rows[1].agents[0].summary = ask('Merge now?')
  s.rows[1].agents[1].state = 'waiting'; s.rows[1].agents[1].summary = ASK
  assert.match(render(s, emptyUi()).main, /<span class="umb-sum needs">3 need you<\/span>/)
  s.rows[2].agents.forEach((a) => { a.state = 'working'; a.summary = summary({ role: 'worker' }) })
  s.rows[3].agents.forEach((a) => { a.state = 'working'; a.summary = summary() })
  assert.match(render(s, emptyUi()).main, /<span class="umb-sum needs">1 needs you<\/span>/)
})

test('folded, the builds and their workers go and the summary stays; the fold is the existing folded set', () => {
  const ui = emptyUi()
  ui.folded.add(umbrellaKey('p-triage'))
  assert.equal(umbrellaKey('p-triage'), 'umbrella:p-triage')
  const { main } = render(northwind(), ui)
  assert.deepEqual(rows(main), [['p-triage', 0]], 'only the umbrella row is left')
  assert.match(main, /<span class="umb-sum needs">2 need you<\/span>/)
  assert.match(main, /<button class="umb-fold" data-fold="umbrella:p-triage" aria-expanded="false" aria-label="Unfold the builds under Northwind print feedback triage"/)
  // The coordinator's own fold is untouched by it.
  assert.match(main, /data-fold="acme" aria-expanded="true"/)
})

test('Up next still reaches every ask, with the builds folded or not', () => {
  const open = render(northwind(), emptyUi()).attention
  const ui = emptyUi()
  ui.folded.add(umbrellaKey('p-triage'))
  const folded = render(northwind(), ui).attention
  for (const html of [open, folded]) {
    assert.match(html, /Up next · 2/)
    assert.match(html, /data-menu="agent:p-4225"/, 'the asking build')
    assert.match(html, /data-menu="agent:p-4286-w"/, 'the asking worker of a build')
  }
  assert.equal(folded, open, 'folding changes the tree, not Up next')
})

test('Option+1..9 follow the rows shown: a folded umbrella gives its builds\' numbers to the rows below', () => {
  const s = northwind()
  s.rows.push(row('later', [agent('p-later', 'Later chat', 'working', { coordinator: 'you', summary: null, dispatch: null })], { createdAt: 9 }))
  const keys = (folded: string[]) => chatTargets(s, new Set(folded)).map((t) => t.key)
  assert.deepEqual(keys([]), ['coordinator:acme', 'agent:p-triage', 'agent:p-4354', 'agent:p-4354-w', 'agent:p-4286', 'agent:p-4286-w', 'agent:p-4225', 'agent:p-later'])
  assert.deepEqual(keys([umbrellaKey('p-triage')]), ['coordinator:acme', 'agent:p-triage', 'agent:p-later'])
  assert.deepEqual(keys(['acme']), ['coordinator:acme', 'agent:p-later'], 'the coordinator\'s own fold hides the umbrella too')
  const ui = emptyUi()
  ui.folded.add(umbrellaKey('p-triage'))
  const shown = [...render(s, ui).main.matchAll(/data-menu="((?:coordinator|agent):[^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(shown, keys([umbrellaKey('p-triage')]), 'the numbers match the rows on screen')
})

test('a lead that is under an umbrella and has none of its own builds shows no summary', () => {
  const { main } = render(northwind(), emptyUi())
  assert.equal(main.match(/class="umb-fold"/g)!.length, 1, 'only the umbrella has one')
})

// ---------- the right-click menu ----------

const plan = (s: Snapshot, pane: string) => umbrellaMenuPlan(s, pane)
const panes = (p: ReturnType<typeof plan>) => p?.choices.map((c) => c.pane)

test('Put under… lists the other leads of the same coordinator, never the lead itself or one below it', () => {
  const s = northwind()
  // The build that is already under the triage lead: it can move to a sibling build, not back to the same umbrella.
  const build = plan(s, 'p-4354')!
  assert.deepEqual(panes(build), ['p-4286', 'p-4225'], 'siblings, not itself, not its worker, not its current umbrella')
  assert.equal(build.current?.pane, 'p-triage')
  assert.equal(build.current?.title, 'Northwind print feedback triage')
  // The umbrella: it can go under none of its builds (or their workers), only under other leads.
  const triage = plan(s, 'p-triage')!
  assert.deepEqual(triage.choices, [], 'every other lead is below it')
  assert.equal(triage.current, null)
})

test('a link that would make a loop is never offered, however deep', () => {
  const s = northwind()
  // A build of a build: 4225 under 4286 under triage.
  s.rows[3].agents[0].umbrellaPane = 'p-4286'
  const triage = plan(s, 'p-triage')!
  assert.deepEqual(triage.choices, [])
  assert.ok(!panes(plan(s, 'p-4286'))!.includes('p-4225'), 'a lead is not put under its own build')
  assert.ok(!panes(plan(s, 'p-4286'))!.includes('p-4286'), 'nor under itself')
  assert.ok(panes(plan(s, 'p-4225'))!.includes('p-4354'), 'a build can move under a sibling')
  for (const [pane, p] of s.rows.flatMap((r) => r.agents).map((a) => [a.paneKey, plan(s, a.paneKey)] as const)) {
    if (!p) continue
    const reach = (from: string): Set<string> => {
      const out = new Set<string>([from])
      for (let grew = true; grew;) { grew = false; for (const a of s.rows.flatMap((r) => r.agents)) if (!out.has(a.paneKey) && (out.has(a.leadPane ?? '') || out.has(a.umbrellaPane ?? ''))) { out.add(a.paneKey); grew = true } }
      return out
    }
    for (const c of p.choices) assert.ok(!reach(pane).has(c.pane), `${pane} → ${c.pane} would loop`)
  }
})

test('only open leads of the same coordinator are offered; workers, other coordinators and sleeping leads are not', () => {
  const s = northwind()
  s.coordinators.push(coordinator({ key: 'other', name: 'other', workspaceId: 'folder:other' }))
  s.rows.push(row('o1', [agent('p-o1', 'Other lead', 'working', { coordinator: 'other' })], { createdAt: 5 }))
  s.rows.push(row('slept', [agent('p-slept', 'Slept lead', 'done', { live: false, terminal: null })], { createdAt: 6, liveTerminals: 0, folderOf: 'acme' }))
  s.rows.push(row('free', [agent('p-free', 'Free lead', 'working')], { createdAt: 7 }))
  const p = plan(s, 'p-4225')!
  assert.deepEqual(panes(p), ['p-4354', 'p-4286', 'p-free'], 'in the tree\'s order')
  assert.ok(!panes(p)!.includes('p-4286-w') && !panes(p)!.includes('p-o1') && !panes(p)!.includes('p-slept') && !panes(p)!.includes('p-coord'))
})

test('the menu offers nothing for a worker, a sleeping lead or an unknown pane; Remove from… only while linked', () => {
  const s = northwind()
  assert.equal(plan(s, 'p-4354-w'), null, 'a worker is not put under a lead this way')
  assert.equal(plan(s, 'nope'), null)
  const slept = northwind({ triage: agent('p-triage', 'Northwind print feedback triage', 'done', { live: false, terminal: null }), triageRow: { liveTerminals: 0 } })
  assert.equal(plan(slept, 'p-triage'), null)
  const free = northwind()
  delete free.rows[3].agents[0].umbrellaPane
  assert.equal(plan(free, 'p-4225')!.current, null, 'not linked: nothing to remove')
  assert.equal(plan(free, 'p-4354')!.current?.pane, 'p-triage')
})
