import { askKey } from './coordinator-sessions.ts'
// The panel's HTML from a snapshot, checked in Node.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import type { AgentInfo, AgentSummary, HostView, LinearData, LinearIssue, Snapshot, WorkspaceRow } from './protocol.ts'
import { asleepMenuHead, NO_RESUME_ID, hostChip, hostsCard, localView, roomFor, upNextOrder, type UiState, adoptionWarning, explainError, failedStatus, ownershipRefusal, wakeDisplay, coordinatorOrder, LINEAR_ROWS, askingRows, askKindOf, BRANCH_COLORS, nodeOf, branchColor, character, laneColor, chatDigit, chatTargets, colorSlots, esc, emptyUi as closedUi, faceOf, fitLabel, textWidth, finishedAgents, freeLooks, gaugesOf, prBadge, render, updateButton } from './view.ts'
import type { CockpitStats } from './protocol.ts'
import { pressGate } from './panel/press.ts'
import { openerToggle } from './panel/opener.ts'
import { capGlyph } from './lines.ts'
import { DEFAULT_DISPLAY } from './linear.ts'
import { removeWorktree } from './cockpit.ts'

const noMatch = (text: string, re: RegExp, message?: string) => assert.ok(!re.test(text), message ?? `unexpected ${re}`)
/** The tree and, pinned under it, what asks you (Up next), in the order the page shows them. */
/** The tests' default UI keeps the "Sleeping coordinators" line open (the older tests read sleeping coordinators' rows); closedUi() is the real default. */
const emptyUi = (): UiState => ({ ...closedUi(), sleepingOpen: true })
const page = (s: Snapshot, ui: UiState) => { const r = render(s, ui); return r.main + r.attention }

const summary = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  title: 'Work', about: 'What this is for.', glance: '', goal: '', since: 'Did a thing',
  needs: { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role: 'solo', updatedAt: 1, ...over
})
const agent = (paneKey: string, title: string, state: AgentInfo['state'], over: Partial<AgentInfo> = {}): AgentInfo => ({
  paneKey, title, state, agentType: 'claude', summary: null, workingMode: null, coordinator: 'you', leadPane: null, parentPane: null, orcaSession: null, dispatch: null, terminal: null, question: null, ...over
})
const row = (id: string, repo: string, agents: AgentInfo[], over: Partial<WorkspaceRow> = {}): WorkspaceRow => ({
  id, name: id, branch: id, repo, path: `/w/${id}`, main: false, agents, state: agents[0]?.state ?? null, priority: null, card: null, parentId: null,
  liveTerminals: agents.length ? 1 : 0, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: 0, createdAt: 0, pr: null, ...over
})

const asks = (glance: string, priority: 'P1' | 'P2' = 'P1') =>
  summary({ title: glance, priority, glance, about: `About ${glance}.`, needs: { type: 'decision', ask: `${glance} long form`, options: [] } })

const snap: Snapshot = {
  source: 'cli',
  capacity: { verdict: 'agents-only', freeGB: 1.6, marginGB: 2, diskFreeGB: 18, agentGB: 0.5, envGB: 2.6, pressure: 'normal', finishedOpen: 1 },
  coordinators: [{ key: 'alpha', name: 'alpha', repos: ['shop'], workspaceId: 'ws-fv' }, { key: 'main', name: 'main', repos: [], workspaceId: null }],
  rows: [
    row('coord', 'shop', [agent('p-coord', 'Checkout bug', 'working', { coordinator: 'alpha' })], { priority: 'P1' }),
    row('dup', 'shop', [agent('p-dup', 'Duplicate accounts', 'done', { coordinator: 'alpha', leadPane: 'p-coord', summary: asks('Merge accounts by email?') })], { priority: 'P1' }),
    row('hook', 'blog', [agent('p-hook', 'Launch post headline', 'done', { coordinator: 'main', summary: asks('Pick a headline', 'P2') })], { priority: 'P2' }),
    row('pricing', 'shop', [agent('p-pricing', 'Pricing page', 'working')]),
    row('cleanup', 'shop', [agent('p-cleanup', 'State cleanup', 'done', { summary: summary({ since: 'PR #1753 merged' }) })]),
    row('quiet', 'video', [])
  ]
}

test('up next: the first briefing is open with about, the glance and one jump; the rest are one line', () => {
  const main = page(snap, emptyUi())
  assert.match(main, /Up next · 2/)
  const brief = main.slice(main.indexOf('class="brief"'), main.indexOf('</div><button class="item"', main.indexOf('class="brief"')) + 1)
  assert.match(brief, /About Merge accounts by email\?\./)
  assert.match(brief, /<span class="kicker">Needs your pick<\/span>/)
  assert.match(brief, /Merge accounts by email\?/)
  assert.equal((brief.match(/data-open=/g) ?? []).length, 1, 'the only action is Jump to session')
  noMatch(main, /⌘⇧N/, 'no keyboard shortcut shown')
  noMatch(main, /data-tip="Pick a headline"/, 'rows have no long tooltips')
})

test('Up next is pinned under the tree, so the tree never moves when an ask comes or goes', () => {
  const asking = render(snap, emptyUi())
  assert.match(asking.main, /^<div class="tree"><div class="label tlabel"><span>Coordinators<\/span><button class="icon lact" data-reload-skills="all"/, 'the scrolling part starts with the tree')
  noMatch(asking.main, /Up next|class="upnext"|data-brief=/, 'nothing from Up next above or inside it')
  assert.match(asking.attention, /^<section class="upnext"><div class="sechead"><button class="label lfold" data-ufold aria-expanded="true">.*?<span>Up next · 2<\/span>/)
  const html = readFileSync(new URL('./panel/index.html', import.meta.url).pathname, 'utf8')
  const at = (id: string) => html.indexOf(`id="${id}"`)
  assert.ok(at('main') > 0 && at('main') < at('attention') && at('attention') < at('bots') && at('bots') < at('linear'), 'the page: tree, then Up next, Bots, Linear')
  noMatch(html, /id="footer"/, 'no footer element: the Idle fold was its only content')
  // With no asks the tree starts the same way, and Up next is empty (the page hides its slot).
  const calm: Snapshot = { ...snap, rows: snap.rows.map((r) => ({ ...r, agents: r.agents.map((a) => ({ ...a, summary: a.summary ? summary() : null })) })) }
  const quiet = render(calm, emptyUi())
  assert.equal(quiet.attention, '')
  assert.match(quiet.main, /^<div class="tree"><div class="label tlabel"><span>Coordinators<\/span><button class="icon lact" data-reload-skills="all"/)
  assert.equal(render(snap, { ...emptyUi(), query: 'headline' }).attention, '', 'search shows only what it found')
})

test('closing the first and opening another follows the person', () => {
  const ui = emptyUi()
  ui.closed.add(askKey(snap.rows.find((r) => r.agents.some((a) => a.paneKey === 'p-dup'))!, snap.rows.flatMap((r) => r.agents).find((a) => a.paneKey === 'p-dup')!))
  ui.opened.add(askKey(snap.rows.find((r) => r.agents.some((a) => a.paneKey === 'p-hook'))!, snap.rows.flatMap((r) => r.agents).find((a) => a.paneKey === 'p-hook')!))
  const main = page(snap, ui)
  assert.match(main, /About Pick a headline/)
  noMatch(main, /About Merge accounts by email/)
})

test('coordinators: a single-project coordinator is its project; multi-repo groups label projects softly', () => {
  const { main } = render(snap, emptyUi())
  const tree = main.slice(main.indexOf('class="tree"'))
  const first = tree.lastIndexOf('<section class="coordinator">', tree.indexOf('data-menu="coordinator:alpha"'))
  const alpha = tree.slice(first, tree.indexOf('<section class="coordinator">', first + 1))
  assert.match(alpha, /alpha/)
  assert.match(alpha, /class="item indent"/, 'the worker nests under its coordinator')
  noMatch(alpha, /class="soft"/)
  assert.match(tree, /Launch post headline[\s\S]*?<span class="soft">blog<\/span>/)
  assert.match(tree, /chats you started/)
})

test('characters carry state; no status dots', () => {
  const { main } = render(snap, emptyUi())
  assert.match(main, /class="beam b-working"/, 'working characters in the tree carry a shimmer on their ring')
  assert.match(character('#fff', 'worker', 'working', 20), /class="spin"/, 'a character on its own still spins')
  noMatch(character('#fff', 'worker', 'working', 20, true, 'question', false), /class="spin"/, 'unless the tree\'s ring shows it')
  noMatch(main, /class="dot/, 'no status dots')
  assert.equal(faceOf(agent('x', 'x', 'blocked')), 'asks')
  assert.equal(faceOf(agent('x', 'x', 'done', { summary: summary() })), 'done')
})

test('a finished session stays in its place in the tree, dimmed; there is no Idle section', () => {
  const out = render(snap, emptyUi())
  noMatch(out.main, /Finished/, 'no Finished section')
  assert.match(out.main, /<button class="item finished" data-open="cleanup"[^>]*data-menu="agent:p-cleanup"[^>]*>[\s\S]*?data-tip="Done"[\s\S]*?State cleanup/)
  noMatch(Object.values(out).join('\n'), /Idle ·/, 'no Idle section anywhere in the render')
})

test('cockpit flags only what is over and explains on demand; search replaces the lists', () => {
  assert.deepEqual(gaugesOf(snap.capacity!).map((g) => [g.key, g.icon, g.text, g.tone]), [['memory', 'chip', '1.6 GB free', 'warn'], ['disk', 'disk', '18 GB free', 'warn'], ['idle', 'pause', '1', '']])
  const ui = emptyUi()
  assert.match(render(snap, ui).cockpit, /data-tip="Room for agents, not environments" data-tone="warn"/)
  const roomy = { ...snap.capacity!, verdict: 'ok' as const, freeGB: 6.1 }
  assert.deepEqual(gaugesOf(roomy)[0], { key: 'memory', icon: 'chip', text: '6.1 GB free', tone: '', tip: 'Memory, after 2 GB margin' })
  assert.deepEqual(gaugesOf({ ...roomy, diskFreeGB: 212.4 })[1].text, '212 GB free')
  assert.deepEqual(gaugesOf({ ...roomy, freeGB: null, diskFreeGB: null }).map((g) => g.key), ['idle'], 'no number before it is measured')
  for (const g of gaugesOf(snap.capacity!)) assert.ok(g.tip.split(' ').length <= 5, `"${g.tip}" is over five words`)
  ui.query = 'headline'
  const main = page(snap, ui)
  assert.match(main, /Launch post headline/)
  noMatch(main, /Up next/)
})

test('old summaries cannot claim an ask, and leaked ids are never shown', () => {
  const old = { ...summary({ needs: { type: 'review', ask: 'Agent is running in term_2cab2e54-96b7. Check it?', options: [] } }) } as AgentSummary
  delete (old as { glance?: string }).glance
  const s2: Snapshot = { ...snap, rows: [row('x', 'shop', [agent('p-x', 'Fix bug', 'done', { summary: old })])] }
  const main = page(s2, emptyUi())
  noMatch(main, /Up next/, 'an old-format summary does not put anything in Up next')
  noMatch(main, /term_2cab/)
})

test('blocked always asks; a summary cannot hide Orca\'s waiting', () => {
  const calm = summary({ glance: 'Wait for E2E results', needs: { type: 'none', ask: '', options: [] } })
  const s3: Snapshot = { ...snap, rows: [
    row('w', 'shop', [agent('p-w', 'Live preview', 'waiting', { summary: calm })]),
    row('b', 'shop', [agent('p-b', 'Permission', 'blocked', { summary: calm })])
  ] }
  const main = page(s3, emptyUi())
  assert.match(main, /Up next · 2/, 'both count: Orca says both wait on you')
  assert.match(main, /Approve a permission prompt|Answer its question/)
  noMatch(main, /Wait for E2E results/)
})

test('once you answer and the agent works again, it leaves Up next', () => {
  const answered = agent('p-dup', 'Duplicate accounts', 'working', { summary: asks('Merge accounts by email?') })
  const s4: Snapshot = { ...snap, rows: [row('dup', 'shop', [answered])] }
  const main = page(s4, emptyUi())
  noMatch(main, /Up next/)
  assert.match(main, /data-node="working"[\s\S]*?class="beam b-working"/, 'it shows as working in the tree')
})

test('monitoring comes from Orca: its working mode, even while its state says working', () => {
  const watching = agent('p-m', 'Valuation', 'working', { workingMode: 'monitoring' })
  const done = agent('p-d', 'Cleanup', 'done', { summary: summary({ watching: 'E2E run' }) })
  assert.equal(faceOf(watching), 'monitoring')
  assert.equal(faceOf(done), 'done', 'our own summary does not override Orca')
  const s5: Snapshot = { ...snap, rows: [row('m', 'shop', [watching])] }
  const main = page(s5, emptyUi())
  assert.match(main, /class="node n-monitoring"[\s\S]*?class="beam b-monitoring"/)
  noMatch(main, /Up next/)
})

/** What a person can read in the panel's HTML: its text, and every tooltip. */
const readable = (html: string) =>
  `${html.replace(/<[^>]+>/g, ' ')}\n${[...html.matchAll(/data-tip="([^"]*)"/g)].map((m) => m[1]).join('\n')}`.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
/** The treemap's tiles: their classes, consumer key, tooltip and inner HTML. */
const tilesOf = (html: string) =>
  [...html.matchAll(/<div class="tile ([^"]*)" style="([^"]*)"(?: data-use="([^"]*)")? data-tip="([^"]*)">([\s\S]*?)<\/div>/g)].map((m) => ({ cls: m[1], style: m[2], use: m[3] ?? '', tip: m[4], inner: m[5] }))
/** The legend's pills by consumer key. */
const pillsOf = (html: string) => new Map([...html.matchAll(/<span class="lg ([^"]*)" data-use="([^"]*)"( data-in="small")? data-tip="([^"]*)">/g)].map((m) => [m[2], { cls: m[1], tip: m[4], inSliver: Boolean(m[3]) }]))

test('the opened cockpit: RAM as a treemap with a legend, agents, and clean up that confirms in place', () => {
  const stats: CockpitStats = {
    swap: { usedGB: 20.1, totalGB: 21 }, ram: { usedGB: 15.1, totalGB: 16 },
    started: [
      { key: '/w/pricing|p-pricing', path: '/w/pricing', paneKey: 'p-pricing', workspaceId: 'pricing', worktreeName: 'pricing', repo: 'shop', name: 'next-server', count: 4, memMB: 1300, hotMB: 1300 },
      { key: '/w/old|p-gone', path: '/w/old', paneKey: 'p-gone', workspaceId: 'old', worktreeName: 'old-feature', repo: 'shop', name: 'vite', count: 1, memMB: 300, hotMB: 300 }
    ],
    heaviest: [{ paneKey: 'p-pricing', terminal: 'term-pricing', workspaceId: 'pricing', title: 'Pricing page', repo: 'shop', memMB: 1500 }],
    finished: [{ paneKey: 'p-cleanup', terminal: 'term-cleanup', workspaceId: 'cleanup', title: 'State cleanup', repo: 'shop', memMB: 430 }],
    merged: [{ workspaceId: 'cleanup', name: 'state-cleanup', repo: 'shop', pr: 1753 }]
  }
  const ui = emptyUi()
  assert.match(render(snap, ui).cockpit, /aria-expanded="false"/)
  noMatch(render(snap, ui).copen, /class="copen"/)
  ui.cockpitOpen = true
  assert.match(render(snap, ui).copen, /class="copen"><div class="loader" aria-busy="true"[\s\S]*class="hop"[\s\S]*Checking what’s running…/, 'first open shows the hopping crew')
  ui.stats = stats
  ui.statsLoading = true
  assert.match(render(snap, ui).copen, /Memory <span class="refreshing" aria-label="Refreshing">/, 'reopening keeps the last stats with a spinner')
  ui.statsLoading = false
  const open = render(snap, ui).copen
  assert.match(open, /<span class="mused warn" data-tip="RAM: 15\.1 of 16 GB used, 0\.9 GB free"><b>15\.1<\/b> \/ 16 GB used<\/span>/, 'used and total, warning when nearly full')
  assert.match(open, /<span class="chip warn" data-tip="Swap: 20\.1 of 21 GB used"><svg[\s\S]*?<\/svg>Swap 20\.1 \/ 21 GB<\/span>/, 'swap as a gauge chip, warning when nearly full')
  const tiles = tilesOf(open)
  const pricing = tiles.find((t) => t.use === 'pane:p-pricing')!
  assert.equal(pricing.tip, 'Pricing page · 2.7 GB\nSession: 1.5 GB\nnext-server +3: 1.3 GB', 'a session and what it started are one tile; the split on hover')
  assert.match(pricing.cls, /^c[0-2]\b/, 'the heaviest wear a chart color')
  assert.equal(pillsOf(open).get('started:/w/old|p-gone')!.tip, 'vite · 300 MB\nLeft running in old-feature', 'what a sleeping agent left running')
  assert.equal(tiles.find((t) => t.use === 'small')!.tip, '1 small · 300 MB\nvite · old-feature: 300 MB', 'too small for a label: folded into the sliver')
  assert.equal(tiles.find((t) => t.cls.startsWith('rest'))!.tip, 'Everything else · 12.1 GB\nOther apps and sessions')
  assert.match(tiles.find((t) => t.cls.startsWith('free'))!.tip, /^0\.9 GB free of 16 GB$/)
  assert.equal((open.match(/data-yes="close:p-pricing"/g) ?? []).length, 1, 'one sleep button per session, on its tile or its pill')
  noMatch(open, /data-yes="close:p-gone"/, 'nothing to sleep for what is left running')
  assert.match(open, /<span class="label">Agents<\/span><div class="tallies"><span class="tally ask"><span class="stack">(<span class="sav">[\s\S]*?<\/span>){2}<\/span><span><b>2<\/b> asking<\/span><\/span><span class="tally">[\s\S]*?<b>2<\/b> working/)
  assert.match(open, /<span class="label">Clean up<\/span><div class="fin"><span class="stack">[\s\S]*?<\/span><span class="fin-n"><b>1<\/b> finished<\/span><button class="act pill" data-act="closeall" data-tip="Sleep 1 finished session to free 430 MB"><svg[\s\S]*?<\/svg>Sleep all · 430 MB<\/button><\/div>/, 'memory is tight here (agents-only)')
  assert.match(open, /<div class="wt" data-tip="state-cleanup\nPR #1753 merged · clean"><span class="prb pr-merged"><svg[\s\S]*?<\/svg><\/span><span class="wt-main"><span class="wt-name">state-cleanup<\/span><span class="wt-sub">#1753 · merged · clean<\/span><\/span><button class="act ibtn danger" data-act="remove:cleanup" data-tip="Remove worktree" aria-label="Remove state-cleanup"><svg/)
  ui.confirming = 'remove:cleanup'
  assert.match(render(snap, ui).copen, /#1753 · merged · clean<\/span><\/span><span class="confirm"><span class="q">Remove\?<\/span> <button class="yes" data-yes="remove:cleanup">Yes<\/button> <button class="no" data-no>No<\/button><\/span><\/div>/, 'removing confirms in place, in the card')
  ui.confirming = null
  ui.pending = 'remove:cleanup'
  assert.match(render(snap, ui).copen, /class="rstatus pending"><span class="refreshing"><\/span>Removing…/, 'the same inline style as row actions')
  ui.pending = null
  ui.notice = { key: 'remove:cleanup', text: 'Removed', ok: true }
  assert.match(render(snap, ui).copen, /class="rstatus ok">Removed/)
  ui.notice = null
  ui.pending = 'close:p-pricing'
  assert.match(render(snap, ui).copen, /class="rstatus pending"><span class="refreshing"><\/span>Sleeping…/, 'sleeping shows where its button was')
})

test('the treemap cockpit keeps every number, on its tiles, its pills or on hover', () => {
  // The numbers in the cockpit as it was: 6 finished sessions, two dev servers under their sessions,
  // two left running by sessions that slept, two merged worktrees.
  const titles = ['BOU-3949 PR 2', 'Require auth for downloading documents', 'Api-node staging secrets rotation', 'Fix flaky test', 'Lint', 'Docs']
  const rows = titles.map((t, i) => row(`ws${i}`, 'mono', [agent(`p${i}`, t, 'done', { terminal: `term-${i}`, summary: summary() })]))
  const s: Snapshot = { ...snap, rows, capacity: { ...snap.capacity!, verdict: 'agents-only' } }
  const ref = (i: number, memMB: number) => ({ paneKey: `p${i}`, terminal: `term-${i}`, workspaceId: `ws${i}`, title: titles[i], repo: 'mono', memMB })
  const group = (paneKey: string, name: string, count: number, memMB: number, worktreeName: string) =>
    ({ key: `/w/${worktreeName}|${paneKey}`, path: `/w/${worktreeName}`, paneKey, workspaceId: worktreeName, worktreeName, repo: 'mono', name, count, memMB, hotMB: memMB })
  const ui = emptyUi()
  ui.cockpitOpen = true
  ui.stats = {
    ram: { usedGB: 29.3, totalGB: 48 }, swap: { usedGB: 13.6, totalGB: 15 },
    started: [group('p0', 'dev-web.cjs', 23, 6451, 'bou-3949'), group('p1', 'node', 6, 1843, 'require-auth'), group('p-gone1', 'node', 26, 6861, 'employee repo'), group('p-gone2', 'node', 24, 6554, 'add document cleanup job')],
    heaviest: [ref(0, 199), ref(1, 457), ref(2, 472)],
    finished: [ref(0, 199), ref(1, 457), ref(2, 472), ref(3, 310), ref(4, 305), ref(5, 305)],
    merged: [{ workspaceId: 'w1', name: 'bou-3949-durable-document-deletion', repo: 'mono', pr: 6125 }, { workspaceId: 'w2', name: 'employee repo', repo: 'mono', pr: 6213 }]
  }
  const open = render(s, ui).copen
  const seen = readable(open)
  for (const shown of [
    'RAM: 29.3 of 48 GB used, 18.7 GB free', 'Swap: 13.6 of 15 GB used', '18.7 GB free of 48 GB', 'Everything else · 7.0 GB',
    'BOU-3949 PR 2 · 6.5 GB\nSession: 199 MB\ndev-web.cjs +22: 6.3 GB', 'Require auth for downloading documents · 2.2 GB\nSession: 457 MB\nnode +5: 1.8 GB',
    'Api-node staging secrets rotation · 472 MB\nSession: 472 MB', 'node +25 · 6.7 GB\nLeft running in employee repo', 'node +23 · 6.4 GB\nLeft running in add document cleanup job',
    ' 6  finished', 'Sleep all · 2.0 GB', 'Sleep 6 finished sessions to free 2.0 GB',
    'PR #6125 merged · clean', '#6125 · merged · clean', 'PR #6213 merged · clean', '#6213 · merged · clean'
  ]) assert.ok(seen.includes(shown), `${JSON.stringify(shown)} is readable`)
  const text = open.replace(/<[^>]+>/g, ' ')
  for (const total of ['29.3', '6.7 GB', '6.5 GB', '6.4 GB', '2.2 GB', '472 MB']) assert.ok(text.includes(total), `${total} is on screen, not only on hover`)
  const tiles = tilesOf(open)
  const pills = pillsOf(open)
  for (const t of tiles.filter((x) => x.use && x.use !== 'small')) {
    assert.match(t.inner, /class="t-v"/, `${t.use}: a consumer's own tile shows its size`)
    if (!/class="t-n"/.test(t.inner)) assert.ok(pills.has(t.use), `${t.use}: a tile without room for its name has a pill`)
  }
  for (const [key, pill] of pills) if (pill.inSliver) assert.ok(tiles.some((t) => t.use === 'small'), `${key} is folded into a sliver that is drawn`)
  for (const pane of ['p0', 'p1', 'p2']) assert.equal((open.match(new RegExp(`data-yes="close:${pane}"`, 'g')) ?? []).length, 1, `${pane} sleeps from one place`)
  assert.ok(tiles.filter((t) => /^c[0-2]\b/.test(t.cls)).length <= 3, 'three consumers in color at most, the rest neutral')
})

test('chart colors stay with their consumer between refreshes', () => {
  const memo = new Map<string, number>()
  const first = colorSlots(['x', 'y', 'z'], memo)
  assert.deepEqual(new Set(first.values()), new Set([0, 1, 2]))
  assert.deepEqual(colorSlots(['z', 'x', 'y'], memo), new Map([['z', first.get('z')], ['x', first.get('x')], ['y', first.get('y')]]), 'a new order repaints nothing')
  const later = colorSlots(['z', 'w', 'x'], memo)
  assert.equal(later.get('w'), first.get('y'), 'a newcomer takes the color that was freed')
  assert.equal(later.get('z'), first.get('z'))
  assert.equal(colorSlots(['y', 'z', 'x'], memo).get('y'), first.get('y'), 'one that comes back gets its color back when it is free')
  // In the panel: the same consumers, heaviest first one time and last the next, keep their tiles' colors.
  const orphan = (i: number, memMB: number) => ({ key: `/w/o${i}|`, path: `/w/o${i}`, paneKey: null, workspaceId: `o${i}`, worktreeName: `o${i}`, repo: 'shop', name: `proc${i}`, count: 1, memMB, hotMB: memMB })
  const ui = emptyUi()
  ui.cockpitOpen = true
  const colorsAt = (sizes: number[]) => {
    ui.stats = { ram: { usedGB: 12, totalGB: 16 }, swap: null, heaviest: [], finished: [], merged: [], started: sizes.map((mb, i) => orphan(i, mb)) }
    return new Map(tilesOf(render(snap, ui).copen).filter((t) => t.use).map((t) => [t.use, t.cls.split(' ')[0]]))
  }
  const before = colorsAt([3000, 2000, 1000])
  const after = colorsAt([1000, 2000, 3000])
  assert.deepEqual(after, before)
})

test('the treemap never draws more than is used, folds a seventh consumer into the sliver, and copes without figures', () => {
  const g = (i: number, memMB: number) => ({ key: `/w/x${i}|`, path: `/w/x${i}`, paneKey: null, workspaceId: `x${i}`, worktreeName: `x${i}`, repo: 'shop', name: `proc${i}`, count: 1, memMB, hotMB: memMB })
  const ui = emptyUi()
  ui.cockpitOpen = true
  // Footprints can include swapped memory, so together they can exceed what RAM reports as used.
  ui.stats = { ram: { usedGB: 4, totalGB: 16 }, swap: null, heaviest: [], finished: [], merged: [], started: [1, 2, 3].map((i) => g(i, 2048)) }
  let open = render(snap, ui).copen
  noMatch(open, /class="tile rest/, 'nothing else is left of the 4 GB used')
  assert.match(tilesOf(open).find((t) => t.cls.startsWith('free'))!.style, /^left:calc\(25% \+ 1px\);top:calc\(0% \+ 1px\);width:calc\(75% - 2px\)/, 'free starts where used ends')
  noMatch(open, /class="chip/, 'no swap, no swap chip')
  // Six consumers at most get a tile of their own.
  ui.stats = { ...ui.stats, ram: { usedGB: 14, totalGB: 16 }, started: [1, 2, 3, 4, 5, 6, 7].map((i) => g(i, 1536)) }
  open = render(snap, ui).copen
  const tiles = tilesOf(open)
  assert.equal(tiles.filter((t) => t.use.startsWith('started:')).length, 6)
  assert.equal(tiles.find((t) => t.use === 'small')!.tip, '1 small · 1.5 GB\nproc7 · x7: 1.5 GB')
  assert.match(open, /data-use="started:\/w\/x7\|" data-in="small" data-tip="proc7 · 1\.5 GB[^"]*"><i class="key"><\/i><span class="lg-n">proc7 · x7<\/span><span class="lg-v">1\.5 GB<\/span>/, 'the seventh is a pill with its size, lit with the sliver')
  ui.stats = { ...ui.stats, ram: null }
  open = render(snap, ui).copen
  noMatch(open, /class="tm"|class="mhead"/, 'no RAM figures: no headline, no treemap')
  assert.equal((open.match(/<span class="lg-v">1\.5 GB<\/span>/g) ?? []).length, 7, 'every consumer a pill with its size')
  ui.stats = { ...ui.stats, ram: { usedGB: 8, totalGB: 16 }, swap: { usedGB: 1, totalGB: 4 }, started: [] }
  open = render(snap, ui).copen
  assert.deepEqual(tilesOf(open).map((t) => t.cls), ['rest', 'free'], 'no consumers: everything else and free')
  noMatch(open, /class="legend"/)
  assert.match(open, /<span class="chip" data-tip="Swap: 1 of 4 GB used">/, 'swap with room to spare is a quiet chip')
})

test('tile labels: the size is never cut; the name and the character give way first, then the type shrinks', () => {
  // The estimate errs wide of what SF really draws (measured in Chromium on macOS), so a label judged to fit does.
  for (const [text, px, real] of [['12.8 GB', 12, 48.5], ['3.0 GB', 12, 40.5], ['592 MB', 12, 46.1], ['100.0 GB', 12, 56.5], ['3.0 GB', 10.5, 35.7], ['12.8 GB', 10.5, 42.7],
    ['next-server +5 · employee repo', 10.5, 158.1], ['Clock terminal mock for e2e', 10.5, 141.7], ['BOU-3949 PR 2', 10.5, 81.4]] as const) {
    assert.ok(textWidth(text, px) >= real, `${text} at ${px}px: ${textWidth(text, px)} < ${real}`)
  }
  // The live case: a 12.8 GB column 63 px wide keeps its size whole and leaves its long name to the pill.
  const live = fitLabel(63, 70, '12.8 GB', 'next-server +5 · employee repo', true)
  assert.equal(live.value, 'sm', 'one size down, whole')
  assert.equal(live.name, null)
  assert.equal(fitLabel(68, 70, '12.8 GB', 'next-server +5 · employee repo', true).value, 'md', 'a little wider, full size')
  assert.deepEqual(fitLabel(120, 60, '6.5 GB', 'BOU-3949 PR 2', true), { value: 'md', avatar: 'row', name: 'below', room: false }, 'room for all of it')
  assert.equal(fitLabel(120, 80, '6.5 GB', 'BOU-3949 PR 2', true).room, true, 'and for a sleep button above it')
  assert.deepEqual(fitLabel(120, 22, '3.7 GB', '8 small', false), { value: 'sm', avatar: null, name: 'inline', room: false }, 'a short tile puts the name after the size')
  assert.deepEqual(fitLabel(44, 50, '3.0 GB', 'Search index', true), { value: 'xs', avatar: null, name: null, room: false }, 'a narrow tile shrinks the type')
  assert.equal(fitLabel(20, 20, '592 MB', 'Clock', true).value, null, 'a tiny tile shows nothing')
  // Whatever the box, what is shown fits it.
  const SIDE = { md: 6, sm: 4, xs: 3 }, PX = { md: 12, sm: 10.5, xs: 9.5 }
  for (let w = 8; w <= 240; w += 4) for (let h = 8; h <= 136; h += 4) for (const [value, name] of [['12.8 GB', 'next-server +5 · employee repo'], ['592 MB', 'Docs'], ['100.0 GB', 'other']]) {
    const fit = fitLabel(w, h, value, name, true)
    if (!fit.value) continue
    const cw = w - 2 - 2 * SIDE[fit.value]
    assert.ok(textWidth(value, PX[fit.value]) + (fit.avatar === 'row' ? 20 : 0) <= cw, `${value} in ${w}×${h}`)
    if (fit.name === 'below') assert.ok(textWidth(name, 10.5) <= cw || textWidth(`${name.slice(0, 12)}…`, 10.5) <= cw, `${name} in ${w}×${h}`)
    if (fit.name === 'inline') assert.ok(textWidth(value, PX[fit.value]) + textWidth(` · ${name}`, 10.5) <= cw, `${value} · ${name} in ${w}×${h}`)
  }
})

test('in the treemap no label is wider than its tile, whatever the data', () => {
  const session = (i: number, title: string, mb: number) => ({ paneKey: `p${i}`, terminal: `t${i}`, workspaceId: `w${i}`, title, repo: 'mono', memMB: mb })
  const left = (i: number, name: string, count: number, mb: number, worktreeName: string) => ({ key: `/o/${i}|`, path: `/o/${i}`, paneKey: null, workspaceId: `o${i}`, worktreeName, repo: 'mono', name, count, memMB: mb, hotMB: mb })
  const shapes: [string, CockpitStats][] = [
    ['one dominant, several small', { ram: { usedGB: 23.5, totalGB: 48 }, swap: { usedGB: 22.2, totalGB: 23 }, finished: [], merged: [],
      heaviest: [session(0, 'Clock terminal mock for e2e', 592), session(1, 'Shared store terminal state', 537), session(2, 'Orca-flow repository review', 461)],
      started: [left(0, 'next-server', 6, 13107, 'employee repo'), left(1, 'idb_companion', 2, 20, 'ios-sim')] }],
    ['many small', { ram: { usedGB: 20, totalGB: 48 }, swap: null, finished: [], merged: [], started: [],
      heaviest: [880, 640, 520, 470, 410, 350].map((mb, i) => session(i, `Task number ${i}`, mb)) }],
    ['five even', { ram: { usedGB: 30, totalGB: 48 }, swap: null, finished: [], merged: [], heaviest: [],
      started: [0, 1, 2, 3, 4].map((i) => left(i, 'next-server', 3, 3072, `feature-${i}`)) }],
    ['no free', { ram: { usedGB: 48, totalGB: 48 }, swap: null, finished: [], merged: [], heaviest: [],
      started: [10240, 8192, 6144, 2048, 1024].map((mb, i) => left(i, 'node', 2, mb, `wt-${i}`)) }]
  ]
  const ui = emptyUi()
  ui.cockpitOpen = true
  const SIDE: Record<string, number> = { '': 6, 'fit-sm': 4, 'fit-xs': 3 }, PX: Record<string, number> = { '': 12, 'fit-sm': 10.5, 'fit-xs': 9.5 }
  const folds: Record<string, number> = {}
  for (const [name, stats] of shapes) {
    ui.stats = stats
    const open = render({ ...snap, rows: [] }, ui).copen
    for (const t of tilesOf(open)) {
      // The narrowest panel draws the treemap 236 px wide; a tile's width is its share less the 2 px gap.
      const [, wp, hp] = /width:calc\(([\d.]+)% - 2px\);height:calc\(([\d.]+)% - 2px\)/.exec(t.style)!.map(Number)
      const w = (wp * 236) / 100, h = (hp * 136) / 100
      const kind = /fit-(sm|xs)/.exec(t.cls)?.[0] ?? ''
      const value = /class="t-v">([^<]*)</.exec(t.inner)?.[1]
      if (t.use && t.use !== 'small') assert.ok(value, `${name}: ${t.use} shows its size`)
      if (!value) continue
      assert.ok(textWidth(value, PX[kind]) <= w - 2 - 2 * SIDE[kind], `${name}: ${value} fits ${w.toFixed(1)} px`)
      assert.ok(h - 2 >= (kind ? 13 : 16), `${name}: ${value} fits ${h.toFixed(1)} px high`)
    }
    folds[name] = (open.match(/data-in="small"/g) ?? []).length
  }
  assert.deepEqual(folds, { 'one dominant, several small': 4, 'many small': 6, 'five even': 0, 'no free': 2 }, 'only consumers too small for a label fold')
})

test('sleeping every finished session is offered only when memory is tight, and confirms in place', () => {
  const at = (verdict: 'ok' | 'agents-only' | 'full' | 'pressure'): Snapshot => ({ ...snap, capacity: { ...snap.capacity!, verdict }, rows: [
    row('f1', 'shop', [agent('p-f1', 'First done', 'done', { terminal: 'term-1', summary: summary() })]),
    row('f2', 'shop', [agent('p-f2', 'Second done', 'done', { terminal: 'term-2', summary: summary() })])
  ] })
  const ui = emptyUi()
  ui.cockpitOpen = true
  ui.stats = { swap: null, ram: null, started: [], heaviest: [], merged: [],
    finished: [{ paneKey: 'p-f1', terminal: 'term-1', workspaceId: 'f1', title: 'First done', repo: 'shop', memMB: 400 }, { paneKey: 'p-f2', terminal: 'term-2', workspaceId: 'f2', title: 'Second done', repo: 'shop', memMB: 700 }] }
  noMatch(render(at('ok'), ui).copen, /closeall/, 'room to spare: nothing to sleep in bulk')
  assert.match(render(at('ok'), ui).copen, /<b>2<\/b> finished<\/span><\/div>/)
  for (const v of ['agents-only', 'full', 'pressure'] as const) assert.match(render(at(v), ui).copen, /<b>2<\/b> finished<\/span><button class="act pill" data-act="closeall" data-tip="Sleep 2 finished sessions to free 1\.1 GB"><svg[\s\S]*?<\/svg>Sleep all · 1\.1 GB</, v)
  assert.deepEqual(finishedAgents(at('full').rows).map((a) => a.paneKey), ['p-f1', 'p-f2'], 'the set Sleep all puts to sleep')
  ui.confirming = 'closeall'
  assert.match(render(at('full'), ui).copen, /<span class="q">Sleep 2 sessions\?<\/span> <button class="yes" data-yes="closeall">Yes/)
  ui.confirming = null
  ui.stats = { ...ui.stats, finished: [] }
  assert.match(render(at('full'), ui).copen, /data-act="closeall" data-tip="Sleep 2 finished sessions"><svg[\s\S]*?<\/svg>Sleep all</, 'memory not known yet')
})

test('a coordinator error is a compact icon whose full text is its tooltip, accessible name and menu', () => {
  const ui = emptyUi()
  ui.status.set('coordinator:alpha', failedStatus('Missing <source> transcript. Handover stopped before launch.', 'Handover failed'))
  const { main } = render(snap, ui)
  const icon = main.match(/<button class="rstatus bad status-icon"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? ''
  assert.ok(icon, 'an icon button, not a clipped sentence')
  assert.match(icon, /data-status="coordinator:alpha" aria-haspopup="menu"/, 'a click opens the reason with its actions')
  assert.match(icon, /aria-label="Handover failed: Missing &lt;source&gt; transcript\. Handover stopped before launch\."/)
  assert.match(icon, /data-tone="danger" data-tip="Handover failed\nMissing &lt;source&gt; transcript\. Handover stopped before launch\."/)
  noMatch(icon.replace(/<button[^>]*>/, ''), /Missing|Handover failed/, 'no text on the row itself')
})

test('raw host and provider errors read as plain words with a recovery; unknown ones keep their full text', () => {
  const surface = explainError('terminal_surface_ownership_unavailable')
  assert.deepEqual([surface.short, surface.tone], ['Still starting', 'warn'], 'the agent usually started: not a red failure')
  assert.match(surface.detail, /opening the coordinator adopts a conversation that already started/)
  assert.match(surface.detail, /\(Orca: terminal_surface_ownership_unavailable\)/, 'the host code stays findable')

  const codex = 'Codex said: “ERROR: failed to initialize sqlite local db at /Users/someone/.codex/state_5.sqlite: failed to initialize state runtime at /Users/someone/.codex: failed to migrate state DB at /Users/someone/.codex/state_5.sqlite: while executing migration 63: error returned from database: (code: 5) database is locked”'
  const locked = explainError(codex, "Couldn't open")
  assert.deepEqual([locked.short, locked.tone], ['Codex database locked', 'bad'])
  assert.match(locked.detail, /^Codex could not open its local database \(~\/\.codex\/state_5\.sqlite, migration 63\): another Codex process is using it\./)
  assert.match(locked.detail, /Close or restart the other Codex session .*then Retry\./)

  const live = [{ id: 'run_a', objective: 'Prepare checkouts', why: ['open dispatch ctx_1'] }, { id: 'run_b', why: ['3 unhandled messages in its coordinator mailbox', 'pending gate g_1'] }]
  const named = ownershipRefusal(live)
  const blocked = explainError(named)
  assert.deepEqual([blocked.short, blocked.tone], ['Handover blocked', 'warn'])
  assert.equal(blocked.detail, named)
  assert.match(named, /^Handover is blocked: this coordinator still owns 2 runs with live work, and Orca can move only one live run/)
  assert.match(named, /\n• run_a \(Prepare checkouts\): open dispatch ctx_1\n• run_b: 3 unhandled messages in its coordinator mailbox; pending gate g_1\n/)
  assert.match(named, /confirm orca orchestration run-current shows no run/)
  assert.match(named, /until all but one run has settled/)
  const midflight = ownershipRefusal([live[1]], 'run_a')
  assert.match(midflight, /owns a run with live work that this handover was not prepared to move \(it moves only run_a\)/)
  assert.equal(explainError(midflight).short, 'Handover blocked')
  assert.match(ownershipRefusal(live, null), /Retry once the extra live work has settled/)
  const legacy = explainError('Handover is unavailable while this coordinator owns 2 runs. This Orca host has no atomic coordinator transfer; report routing and pending asks were preserved. A host update is required.')
  assert.equal(legacy.detail, ownershipRefusal(2), 'the older wording is replaced by the one with a recovery')
  assert.match(legacy.detail, /Choose Handover again to see which runs are live/)
  const notMoved = explainError(adoptionWarning('Claude', 'run_a'))
  assert.deepEqual([notMoved.short, notMoved.tone], ['Run not moved', 'warn'], 'honest and retryable, never "Handed over"')
  assert.match(notMoved.detail, /^Claude is open; run run_a still routes to the old conversation\./)
  assert.match(notMoved.detail, /`orca orchestration run-use --id run_a`/)

  const old = 'Exact resume started, but its new binding could not be verified. No fallback was selected; inspect Sessions before retrying.'
  assert.deepEqual(explainError(old, "Couldn't open"), { short: "Couldn't open", tone: 'bad', detail: old }, 'unknown and long: a short label, the full text')
  assert.deepEqual(explainError('PR not merged'), { short: 'PR not merged', tone: 'bad', detail: 'PR not merged' }, 'short enough to read on the row')
})

test('an expired handover record reads as expired with how to clear it, not as a raw guard message', () => {
  const raw = explainError('The handover bootstrap window expired. The target may have ended its turn; automatic cutover is blocked and the saved selection is preserved.')
  assert.deepEqual([raw.short, raw.tone], ['Handover expired', 'warn'])
  assert.match(raw.detail, /Retry handover to clear it/)
  assert.equal(explainError('This pending handover predates the first-turn bootstrap barrier and cannot complete automatically. Its target and original selection were preserved.').short, 'Handover expired')
  const aside = 'The handover to Codex ran out of time before it finished, so it can never complete. It was set aside as .orca-flow-handover-expired-1.json. Nothing was transferred and the original conversation stays current. Choose Handover again to start a new attempt.'
  assert.deepEqual(explainError(aside), { short: 'Handover set aside', tone: 'warn', detail: aside })
  assert.equal(explainError('The handover to Codex ran out of time before it finished, so it can never complete. Its new conversation (terminal t) is still open but never became the coordinator; nothing was transferred. Close that terminal, then Retry handover to set this attempt aside.').short, 'Handover expired')
})

test('a coordinator click that Orca could not confirm yet shows Still starting with Retry, never a red failure', () => {
  const failed = wakeDisplay({ ok: false, kind: 'failed', error: 'terminal_surface_ownership_unavailable' })
  assert.deepEqual(failed.row && [failed.row.text, failed.row.tone], ['Still starting', 'warn'])
  assert.equal(failed.menu?.header, 'Still starting')
  assert.equal(failed.menu?.retry, true, 'Retry opens the coordinator again, which adopts the started terminal')
  const codex = wakeDisplay({ ok: false, kind: 'restore-failed', retryable: true, agent: 'codex', error: 'The previous conversation could not be restored: Codex said: “database is locked” at ~/.codex/state_5.sqlite' })
  assert.equal(codex.row, null, 'a restore that failed stays a neutral Sleeping row')
  assert.equal(codex.menu?.header, "Couldn't restore the last conversation")
  assert.match(codex.menu?.reason ?? '', /Close or restart the other Codex session/)
  assert.equal(codex.menu?.retry, true)
  const plain = wakeDisplay({ ok: false, kind: 'failed', retryable: true, error: 'The exact session could not be opened.' })
  assert.deepEqual(plain.row, { text: "Couldn't open", tone: 'bad', detail: 'The exact session could not be opened.' })
  assert.equal(plain.menu?.reason, 'The exact session could not be opened.')
})

test('a long error inside a row button stays a short label; the reason joins the button name and the tooltip', () => {
  const ui = emptyUi()
  ui.status.set('agent:p-dup', failedStatus('Orca refused to remove the worktree because a terminal is still attached.', "Couldn't remove"))
  const { main } = render(snap, ui)
  assert.match(main, /<span class="rstatus bad" data-tone="danger" data-tip="Couldn&#39;t remove\nOrca refused[^"]*">Couldn&#39;t remove<span class="sr-only">: Orca refused/)
})

test('coordinators show no team characters on the right', () => {
  const { main } = render(snap, emptyUi())
  noMatch(main, /class="r troops"/)
})

test('rows keep the order their workstreams started in, whatever their activity', () => {
  const rows = [
    row('newer', 'shop', [agent('p-n', 'Newer work', 'working')], { createdAt: 200, lastActivityAt: 999 }),
    row('older', 'shop', [agent('p-o', 'Older work', 'working')], { createdAt: 100, lastActivityAt: 1 })
  ]
  const { main } = render({ ...snap, rows }, emptyUi())
  assert.ok(main.indexOf('Older work') < main.indexOf('Newer work'))
})

test('a coordinator row opens its session, folds with its chevron, and New coordinator follows the list', () => {
  const { main } = render(snap, emptyUi())
  assert.match(main, /data-coordinator="alpha"/)
  assert.match(main, /class="coord-fold" data-fold="alpha"/)
  const withSleeper: Snapshot = { ...snap, coordinators: [...snap.coordinators, { key: 'ops', name: 'ops', repos: [], workspaceId: null }] }
  const sleepy = render(withSleeper, emptyUi()).main
  assert.match(sleepy, /data-coordinator="ops"[\s\S]*?<span class="name">ops<\/span><span class="sub">all projects<\/span>/, 'a sleeping coordinator gets the same full row')
  assert.ok(sleepy.indexOf('data-coordinator="ops"') > sleepy.indexOf('chats you started'), 'sleeping coordinators come after the active groups')
  assert.match(main, /data-new-coordinator>[\s\S]*New coordinator/)
  assert.ok(main.indexOf('data-new-coordinator') > main.lastIndexOf('<section class="coordinator">'))
})

test('new coordinators are offered looks nobody has; rows wear their look', () => {
  const taken = [{ key: 'a', name: 'a', repos: [], workspaceId: null, look: { color: '#5b8def', shape: 'hex' as const } }]
  const free = freeLooks(taken)
  assert.equal(free.length, 29)
  assert.ok(!free.some((l) => l.color === '#5b8def' && l.shape === 'hex'))
  const s6: Snapshot = { ...snap, coordinators: taken, rows: [] }
  assert.match(render(s6, emptyUi()).main, /data-coordinator="a"[^>]*>[\s\S]*?fill="#5b8def"/)
})

test('characters carry a one- or two-word status tooltip', () => {
  const { main } = render(snap, emptyUi())
  assert.match(main, /data-tip="Asks a question" data-tone="ask">/)
  assert.match(main, /data-tip="Working">/)
  const blocked: Snapshot = { ...snap, rows: [row('b', 'shop', [agent('p-b', 'Permission', 'blocked')])] }
  assert.match(render(blocked, emptyUi()).main, /data-tip="Needs a yes\/no" data-tone="warn"/)
  for (const tip of main.match(/data-tip="[^"]*"/g) ?? []) assert.ok(tip.split(' ').length <= 4, `${tip} is too long`)
})

test('every finished session keeps its menu (sleep, remove), even before its terminal is known', () => {
  const fresh: Snapshot = { ...snap, rows: [row('f', 'shop', [agent('p-new', 'Just finished', 'done', { terminal: null, summary: summary() })])] }
  assert.match(render(fresh, emptyUi()).main, /class="item finished" data-open="f" data-menu="agent:p-new"[^>]*>[\s\S]*?Just finished/)
})

test('characters with nothing reaching outside the body are drawn centered', () => {
  assert.match(character('#4fbfc8', 'hex', 'done', 56, false), /viewBox="0 0 56 56"/)
  noMatch(character('#4fbfc8', 'hex', 'asks', 56, false), /viewBox="0 0 56 56"/, 'the raised hand needs room')
  assert.ok(!/viewBox="0 0 20 20"/.test(character('#4fbfc8', 'solo', 'working', 20)), 'a badge needs room')
})

test('the tree has a Coordinators section title', () => {
  assert.match(render(snap, emptyUi()).main, /<div class="tree"><div class="label tlabel"><span>Coordinators<\/span><button class="icon lact" data-reload-skills="all"/)
})

test('Orca\'s waiting always means waiting on you, and its question shows in Up next', () => {
  const calm = summary({ needs: { type: 'none', ask: '', options: [] } })
  const asking = agent('p-q', 'Orca plugin UI', 'waiting', { summary: calm, question: 'Which agent-row actions do you want in the menu?' })
  assert.equal(faceOf(asking), 'asks', 'a summary saying nothing is needed does not override Orca')
  const main = page({ ...snap, rows: [row('q', 'orca-plugin', [asking])] }, emptyUi())
  assert.match(main, /Needs your answer[\s\S]*Which agent-row actions do you want in the menu\?/)
  noMatch(main, /Finished/)
})

test('agent and coordinator rows say which context menu they get', () => {
  const { main } = render(snap, emptyUi())
  assert.match(main, /data-menu="agent:p-dup"/)
  assert.match(main, /data-menu="coordinator:alpha"/)
})

test('a worker that sent worker_done never asks: its "decision for you" is for its lead', () => {
  // firstview's "PR 1778 code-smells sweep" ended its report "Decision for you: ..." after worker_done
  // and showed as "ASKS · DECISION" first in Up next, with a ? on the worker.
  const decision = summary({ role: 'worker', priority: 'P1', glance: 'Send analytics events even without consent?',
    needs: { type: 'decision', ask: 'Send signup_completed for visitors who declined analytics?', options: ['Send both', 'Skip both'] } })
  const lead = agent('p-lead', 'Analytics activation tracking', 'done', { coordinator: 'alpha', dispatch: 'open', summary: summary({ role: 'lead' }) })
  const worker = (dispatch: AgentInfo['dispatch'], state: AgentInfo['state'] = 'done') =>
    agent('p-w', 'PR 1778 code-smells sweep', state, { coordinator: 'alpha', leadPane: 'p-lead', dispatch, summary: decision })
  const at = (w: AgentInfo) => page({ ...snap, rows: [row('at', 'web-app', [lead, w])] }, emptyUi())

  assert.notEqual(faceOf(worker('settled')), 'asks', 'a settled dispatch: no ask on its face')
  const main = at(worker('settled'))
  noMatch(main, /Up next/, 'not in Up next')
  noMatch(main, /Send analytics events even without consent\?/)
  noMatch(main, /data-tip="(Asks a question|Wants a review|Needs a yes\/no)"/, 'no ask badge in the tree')
  assert.deepEqual(askingRows({ ...snap, rows: [row('at', 'web-app', [lead, worker('settled')])] }), [], 'nor in the queue jump-to-next and the status bar read')

  assert.equal(faceOf(worker('open')), 'asks', 'an open dispatch still asks: it is waiting in its own chat')
  assert.match(at(worker('open')), /Up next · 1[\s\S]*Send analytics events even without consent\?/)
  assert.equal(faceOf(worker('settled', 'waiting')), 'asks', "Orca's own waiting state still counts")
})

test('Up next lists every asking agent, even several in one workspace', () => {
  const two = row('w', 'orca-plugin', [
    agent('p-a', 'State test: question', 'waiting', { question: 'Which color?' }),
    agent('p-b', 'State test: decision', 'done', { summary: asks('Merge the test branch?') })
  ])
  const main = page({ ...snap, rows: [two] }, emptyUi())
  assert.match(main, /Up next · 2/)
  assert.equal((main.match(/data-brief=/g) ?? []).length, 2)
  assert.ok(main.includes(esc(askKey(two, two.agents[0]))))
  assert.ok(main.includes(esc(askKey(two, two.agents[1]))))
})

test('a title that leaks an id falls back to the workspace name', () => {
  const leak = row('main', 'orca-plugin', [agent('p-l', 'worker-task_475ea547ab76', 'working')])
  const { main } = render({ ...snap, rows: [leak] }, emptyUi())
  noMatch(main, /worker-task_475ea547ab76/)
})

test('actions show their progress inline on the row, not in a toast', () => {
  const ui = emptyUi()
  ui.status.set('agent:p-dup', { text: 'Sleeping…', tone: 'pending' })
  ui.status.set('coordinator:alpha', { text: 'Waking…', tone: 'pending' })
  const { main } = render(snap, ui)
  assert.match(main, /data-menu="agent:p-dup"[^>]*>[\s\S]*?class="rstatus pending"><span class="refreshing"><\/span>Sleeping…/)
  assert.match(main, /data-menu="coordinator:alpha"[\s\S]*?class="rstatus pending"><span class="refreshing"><\/span>Waking…/)
  ui.status.set('agent:p-dup', { text: 'PR not merged', tone: 'bad' })
  assert.match(render(snap, ui).main, /class="rstatus bad" data-tone="danger" data-tip="PR not merged">PR not merged</)
})

test('a coordinator shows its own state: available while only its workers work', () => {
  const session = agent('p-home', 'Home', 'done')
  const awake: Snapshot = { ...snap, coordinators: [{ ...snap.coordinators[0], session }, snap.coordinators[1]] }
  const head = (s: Snapshot, key: string) => /<button class="coord-open"[^>]*>[\s\S]*?<\/button>/.exec(render(s, emptyUi()).main.split(`data-menu="coordinator:${key}"`)[1])![0]
  assert.match(head(awake, 'alpha'), /data-tip="Available"/)
  assert.match(head(awake, 'main'), /data-tip="Sleeping"/)
  const busy: Snapshot = { ...awake, coordinators: [{ ...snap.coordinators[0], session: { ...session, state: 'working' } }, snap.coordinators[1]] }
  assert.match(head(busy, 'alpha'), /data-tip="Working"/)
})

test('asking shows as a ? badge on the character, not a count on the coordinator row', () => {
  assert.match(character('#fff', 'worker', 'asks', 20), /class="ask-badge"[\s\S]*>\?<\/text>/)
  noMatch(character('#fff', 'worker', 'working', 20), /ask-badge/)
  noMatch(render(snap, emptyUi()).main, /class="asking"/)
})

test('PR indicators match Orca: checks color an open PR, the state colors the rest', () => {
  const pr = (state: string, checks: 'success' | 'pending' | 'failure' | 'cancelled' | null = null) => prBadge({ number: 7, url: 'u', state, checks })
  assert.match(pr('open', 'failure'), /class="pr pr-fail" role="link" data-pr="u" data-tip="PR #7 checks failed"/, 'clicking it opens the PR')
  assert.match(pr('open', 'pending'), /class="pr pr-pending" role="link" data-pr="u" data-tip="PR #7 checks pending"/)
  assert.match(pr('open', 'success'), /class="pr pr-ok" role="link" data-pr="u" data-tip="PR #7 open"/)
  assert.match(pr('open'), /class="pr pr-ok"/, 'no checks yet: open is green')
  assert.match(pr('merged', 'failure'), /class="pr pr-merged" role="link" data-pr="u" data-tip="PR #7 merged"/, 'checks only color an open PR')
  assert.match(pr('closed'), /class="pr pr-closed"/)
  assert.match(pr('draft'), /class="pr pr-draft"/)
  assert.equal(prBadge(null), '')
  const withPr: Snapshot = { ...snap, rows: [row('w', 'shop', [agent('p-w', 'Checkout', 'working')], { pr: { number: 12, url: 'u', state: 'open', checks: 'pending' } })] }
  assert.match(render(withPr, emptyUi()).main, /Checkout<\/span><span class="r">[\s\S]*?class="pr pr-pending"/, 'the row shows its worktree\'s PR')
})

test('the PR shows as its number in the state\'s color; the tooltip adds the state and the title', () => {
  const chip = prBadge({ number: 6080, url: 'https://github.com/o/r/pull/6080', state: 'open', title: 'Private PDF storage', checks: 'pending' })
  assert.equal(chip, '<span class="pr pr-pending" role="link" data-pr="https://github.com/o/r/pull/6080" data-tip="PR #6080 checks pending\nPrivate PDF storage" aria-label="PR #6080 checks pending">#6080</span>')
  assert.match(prBadge({ number: 7, url: 'u', state: 'merged', title: 'a <b> & "c"', checks: null }), /data-tip="PR #7 merged\na &lt;b&gt; &amp; &quot;c&quot;"/, 'the title is escaped')
  assert.match(prBadge({ number: 7, url: 'u', state: 'draft', checks: null }), /data-tip="PR #7 draft"/, 'no title, no second line')
})

test("a branch's color is stable per repo and branch, and only its tree lines wear it", () => {
  const c = branchColor('mono', 'berkantay/bou-4186-clock-terminal')
  assert.ok(Number.isInteger(c) && c >= 0 && c < BRANCH_COLORS)
  assert.equal(branchColor('mono', 'berkantay/bou-4186-clock-terminal'), c, 'the same branch, the same color, every time')
  const spread = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].map((b) => branchColor('mono', `feat-${b}`)))
  assert.equal(spread.size, BRANCH_COLORS, 'branches spread over the whole palette')
  assert.equal(laneColor({ repo: 'mono', branch: 'berkantay/bou-4186-clock-terminal' }), c, 'its tree lines wear its color')
  assert.equal(laneColor({ repo: 'mono', branch: 'dev' }), null, 'a long-lived branch draws neutral lines')
  assert.equal(laneColor({ repo: 'mono', branch: null }), null, 'no branch: neutral lines')
})

test("tree rows show no branch label: the PR's number, project and age on the right, the branch only as the lines' color", () => {
  const pr = (number: number, state: string, checks: 'success' | 'pending' | null = null) => ({ number, url: `https://github.com/o/r/pull/${number}`, state, title: `PR ${number}`, checks })
  const lead = agent('p-lead', 'Clock terminal', 'working', { coordinator: 'alpha', summary: summary({ role: 'lead' }) })
  const same = agent('p-same', 'Write tests', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const own = agent('p-own', 'Split migration', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const twin = agent('p-twin', 'Second chat on the clock branch', 'working', { coordinator: 'alpha' })
  const bare = agent('p-bare', 'Spike', 'working', { coordinator: 'alpha' })
  const gone = agent('p-gone', 'Document cleanup', 'done', { coordinator: 'alpha', dispatch: 'settled', summary: summary({ role: 'lead' }) })
  const s: Snapshot = { ...snap, rows: [
    row('clock', 'shop', [lead, same], { branch: 'berkantay/clock', pr: pr(6241, 'open', 'success'), createdAt: 1, lastActivityAt: 1 }),
    row('split', 'shop', [own], { branch: 'berkantay/split', pr: pr(6250, 'draft'), createdAt: 2 }),
    row('clock2', 'shop', [twin], { branch: 'berkantay/clock', createdAt: 3 }),
    row('spike', 'shop', [bare], { branch: null, createdAt: 4, lastActivityAt: 1 }),
    row('cleanup', 'shop', [gone], { branch: 'cleanup', pr: pr(6113, 'merged'), createdAt: 5, lastActivityAt: 1 })
  ] }
  const { main } = render(s, { ...emptyUi(), now: 3_600_001 })
  const line = (pane: string) => new RegExp(`<(button|div) class="item[^"]*"[^>]*data-menu="agent:${pane}"[\\s\\S]*?</\\1>`).exec(main)![0]
  const color = (pane: string) => /^<[^>]*data-branch="(\d)"/.exec(line(pane))?.[1] ?? null
  const prs = (pane: string) => [...line(pane).matchAll(/class="pr [^"]*"[^>]*>#(\d+)</g)].map((m) => Number(m[1]))
  const clock = String(branchColor('shop', 'berkantay/clock'))
  noMatch(main, /class="br|class="gh|berkantay\/clock|>clock</, 'no GitHub mark and no branch name anywhere in the tree')
  assert.deepEqual(prs('p-lead'), [6241], 'the lead shows its PR\'s number')
  assert.equal(color('p-lead'), clock, 'its lines wear its branch\'s color')
  assert.match(line('p-lead'), /Clock terminal<\/span><span class="r"><span class="pr pr-ok"[^>]*>#6241<\/span><span class="age">1h<\/span><\/span><\/button>$/, 'the PR on its own, then the age, last on the row')
  assert.deepEqual(prs('p-same'), [], 'a worker in its lead\'s worktree repeats nothing')
  assert.equal(color('p-same'), clock, 'but wears its color, so it groups with its lead')
  assert.match(line('p-same'), /^<button class="item indent"/)
  assert.deepEqual(prs('p-own'), [6250], 'a worker in a worktree of its own shows that worktree\'s PR')
  assert.equal(color('p-twin'), clock, 'another worktree on the same branch: the same color')
  assert.equal(color('p-own'), String(branchColor('shop', 'berkantay/split')))
  assert.deepEqual(prs('p-twin'), [], 'no PR: no number')
  assert.equal(color('p-bare'), null)
  noMatch(line('p-bare'), /class="(br|pr)[ "]|data-branch|class="gh"/)
  assert.deepEqual(prs('p-gone'), [6113], 'a finished lead shows its merged PR')
  assert.match(line('p-gone'), /class="pr pr-merged"[\s\S]*<button class="act" data-remove="cleanup"[^>]*>remove<\/button><\/div>$/, 'next to its remove button, last on the row')
  const current: Snapshot = { ...s, rows: s.rows.map((r) => (r.id === 'clock' ? { ...r, active: true } : r)) }
  assert.match(render(current, emptyUi()).main, /class="item current"[^>]*data-menu="agent:p-lead" aria-current="true" data-branch="\d"[\s\S]*?#6241</, 'the current row keeps its border and its branch')
})

test('a lead and its workers form one lane of tree lines, in the lead\'s branch color', () => {
  const lead = agent('p-lead', 'Clock terminal', 'working', { coordinator: 'alpha', summary: summary({ role: 'lead' }) })
  const same = agent('p-same', 'Write tests', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const own = agent('p-own', 'Split migration', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const dev = agent('p-dev', 'Presence verification', 'working', { coordinator: 'alpha' })
  const bare = agent('p-bare', 'Spike', 'working', { coordinator: 'alpha' })
  const s: Snapshot = { ...snap, rows: [
    row('clock', 'shop', [lead, same], { branch: 'berkantay/clock', createdAt: 1 }),
    row('split', 'shop', [own], { branch: 'berkantay/split', createdAt: 2 }),
    row('dev', 'shop', [dev], { branch: 'dev', main: true, createdAt: 3 }),
    row('spike', 'shop', [bare], { branch: null, createdAt: 4 })
  ] }
  const { main } = render(s, emptyUi())
  const group = /<section class="coordinator"><div class="item coord"[^>]*data-menu="coordinator:alpha"[\s\S]*?<div class="group">([\s\S]*?)<\/div><\/section>/.exec(main)![1]
  const lanes = [...group.matchAll(/<div class="lane"( data-branch="(\d)")?>([\s\S]*?)<\/div>(?=<div class="lane"|$)/g)].map((m) => ({ color: m[2] ?? null, panes: [...m[3].matchAll(/data-menu="agent:([^"]+)"/g)].map((x) => x[1]) }))
  assert.deepEqual(lanes, [
    { color: String(branchColor('shop', 'berkantay/clock')), panes: ['p-lead', 'p-same', 'p-own'] },
    { color: null, panes: ['p-dev'] },
    { color: null, panes: ['p-bare'] }
  ], 'one lane per lead with its workers, colored by the lead\'s branch; dev and no branch stay neutral')
  assert.equal([...group.matchAll(/data-depth="\d+"/g)].length, 5, 'every row carries its line')
  const folded = render(s, { ...emptyUi(), folded: new Set(['alpha']) }).main
  noMatch(/<section class="coordinator"><div class="item coord"[^>]*data-menu="coordinator:alpha"[\s\S]*?<\/section>/.exec(folded)![0], /class="lane"/, 'a folded team draws no lines')
})

test('a chat\'s node says its state: asking, working, done while in flight, finished', () => {
  const at = (a: AgentInfo, rows: WorkspaceRow[]) => nodeOf(a, rows.find((r) => r.agents.includes(a))!, rows.flatMap((r) => r.agents))
  const ask = agent('p-a', 'Ask', 'waiting')
  const work = agent('p-w', 'Work', 'working')
  const watch = agent('p-m', 'Watch', 'working', { workingMode: 'monitoring' })
  const lead = agent('p-l', 'Lead', 'done', { summary: summary({ role: 'lead' }) })
  const worker = agent('p-k', 'Worker', 'working', { leadPane: 'p-l' })
  const solo = agent('p-s', 'Solo', 'done')
  const rows = [row('a', 'shop', [ask]), row('w', 'shop', [work, watch]), row('l', 'shop', [lead, worker]), row('s', 'shop', [solo])]
  assert.equal(at(ask, rows), 'asking')
  assert.equal(at(work, rows), 'working')
  assert.equal(at(watch, rows), 'monitoring')
  assert.equal(at(lead, rows), 'done', 'a lead whose worker still works is done, not finished')
  assert.equal(at(solo, rows), 'finished')
  const openPr = [row('s', 'shop', [solo], { pr: { number: 1, url: 'u', state: 'open', checks: null } })]
  assert.equal(at(solo, openPr), 'done', 'the owner of an open PR is still in flight')
})

test('Graph: each chat is a ring with one connector; the lead\'s PR is a bead on its ring', () => {
  const lead = agent('p-lead', 'Clock terminal', 'done', { coordinator: 'alpha', summary: summary({ role: 'lead' }) })
  const work = agent('p-a-work', 'Kiosk', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const asks = agent('p-b-ask', 'Schema', 'waiting', { coordinator: 'alpha', leadPane: 'p-lead' })
  const fin = agent('p-c-fin', 'API', 'done', { coordinator: 'alpha', leadPane: 'p-lead' })
  const s: Snapshot = { ...snap, rows: [row('clock', 'shop', [lead, work, asks, fin], { branch: 'me/clock', pr: { number: 6241, url: 'u', state: 'merged', checks: 'success' } })] }
  const m = render(s, emptyUi()).main, graph = m.slice(m.indexOf('class="tree"'))
  const rowOf = (html: string, pane: string) => new RegExp(`<(button|div) class="item[^"]*"[^>]*data-menu="agent:${pane}"[\\s\\S]*?</\\1>`).exec(html)![0]
  assert.match(rowOf(graph, 'p-lead'), /data-node="done"[\s\S]*<svg class="tl-c"[^>]*><path class="fork"[^>]*\/><circle class="node n-done"/, 'a connector into a ring around the character')
  assert.match(rowOf(graph, 'p-a-work'), /class="node n-working"/)
  assert.match(rowOf(graph, 'p-b-ask'), /class="node n-asking k-question"/, 'asking wears its ask\'s color')
  for (const pane of ['p-lead', 'p-a-work', 'p-b-ask', 'p-c-fin']) assert.equal([...rowOf(graph, pane).matchAll(/<path class="fork/g)].length, 1, `${pane}: exactly one connector`)
  noMatch(graph, /merge"/, 'no second, merging connector')
  assert.match(rowOf(graph, 'p-c-fin'), /data-node="finished"/, 'a finished one dims its one connector (panel.css)')
  assert.match(rowOf(graph, 'p-lead'), /<circle class="node n-done"[^>]*\/><g class="tl-cap" transform="translate\([\d.]+ [\d.]+\)"><circle class="cap c-merged"/, 'the lead\'s PR is a bead on its ring')
  assert.equal([...graph.matchAll(/class="tl-cap"/g)].length, 1, 'once, nothing trails past the last child')
  assert.match(graph, /<svg class="tl-h"[^>]*><circle class="node n-sleeping"/, 'a sleeping coordinator\'s ring is dashed')
  assert.equal([...graph.matchAll(/data-depth="\d+"/g)].length, 4, 'every row carries its runs')
})

test('a working ring carries a travelling shimmer instead of the character\'s spinning badge', () => {
  const lead = agent('p-lead', 'Clock terminal', 'working', { coordinator: 'alpha' })
  const watch = agent('p-watch', 'Deploy watch', 'working', { coordinator: 'alpha', leadPane: 'p-lead', workingMode: 'monitoring' })
  const done = agent('p-done', 'Docs', 'done', { coordinator: 'alpha', leadPane: 'p-lead' })
  const s: Snapshot = { ...snap, rows: [row('clock', 'shop', [lead, watch, done], { branch: 'me/clock' })] }
  const m = render(s, emptyUi()).main, graph = m.slice(m.indexOf('class="tree"'))
  const rowOf = (html: string, pane: string) => new RegExp(`<(button|div) class="item[^"]*"[^>]*data-menu="agent:${pane}"[\\s\\S]*?</\\1>`).exec(html)![0]
  assert.match(rowOf(graph, 'p-lead'), /<i class="beam b-working" aria-hidden="true"><\/i>/)
  assert.match(rowOf(graph, 'p-watch'), /class="node n-monitoring"[\s\S]*<i class="beam b-monitoring"/, 'monitoring: its own slower beam on a dashed ring')
  noMatch(rowOf(graph, 'p-done'), /class="beam/, 'a done chat\'s ring is still')
  for (const pane of ['p-lead', 'p-watch']) noMatch(rowOf(graph, pane), /class="spin/, `${pane}: no spinning badge beside the shimmer`)
  assert.match(rowOf(graph, 'p-done'), /fill="#5fbf8a"/, 'the done badge stays')
  assert.match(rowOf(graph, 'p-lead'), /viewBox="-1.6 -3.2 24.8 24.8"/, 'the character keeps its frame, so it does not grow')
})

test('the PR cap: a ring in the checks\' color while open, a dot once merged, a cross when failing', () => {
  const pr = (state: string, checks: string | null = null) => capGlyph({ state, checks })
  assert.equal(capGlyph(null), null)
  assert.equal(pr('open', 'success'), 'open')
  assert.equal(pr('open'), 'open')
  assert.equal(pr('open', 'pending'), 'pending')
  assert.equal(pr('open', 'failure'), 'failing')
  assert.equal(pr('merged', 'failure'), 'merged')
  assert.equal(pr('closed'), 'closed')
  assert.equal(pr('draft'), 'draft')
})

test('the focused row wears a slim bar on its left edge, not a box', () => {
  const lead = agent('p-lead', 'Clock terminal', 'working', { coordinator: 'alpha' })
  const s: Snapshot = { ...snap, rows: [row('clock', 'shop', [lead], { branch: 'me/clock', active: true }), row('dev', 'shop', [agent('p-dev', 'Dev', 'working', { coordinator: 'alpha' })], { branch: 'dev' })],
    coordinators: [{ ...snap.coordinators[0], active: true, session: agent('p-c', 'alpha', 'done') }, snap.coordinators[1]] }
  const main = render({ ...s, focusedPanes: ['p-lead', 'p-c'] }, emptyUi()).main
  assert.match(main, /class="item current"[^>]*data-menu="agent:p-lead"[^>]*>(?:<i class="tree-rail[^"]*"[^>]*><\/i>)*<svg class="tl-c"[\s\S]*?<\/svg>(?:<i class="beam[^"]*"[^>]*><\/i>)?<i class="fb" aria-hidden="true"><\/i>/)
  assert.match(main, /<div class="item coord current" data-menu="coordinator:alpha" aria-current="true"><svg class="tl-h"[\s\S]*?<\/svg><i class="fb" aria-hidden="true"><\/i>/, 'a coordinator too')
  assert.equal([...main.matchAll(/class="fb"/g)].length, 2, 'only the focused rows')
})

test('a lead whose worker is still working stays in the tree as available, with the worker under it', () => {
  const lead = agent('p-lead', 'Onboarding', 'done', { coordinator: 'alpha' })
  const reviewer = agent('p-rev', 'Review PR', 'working', { coordinator: 'alpha', leadPane: 'p-lead' })
  const s: Snapshot = { ...snap, rows: [row('ob', 'shop', [reviewer, lead])] }
  const { main } = render(s, emptyUi())
  assert.match(main, /data-tip="Available"[\s\S]*?Onboarding[\s\S]*?class="item indent"[\s\S]*?Review PR/, 'the lead heads the tree and its worker nests under it')
  assert.deepEqual(finishedAgents(s.rows).map((a) => a.paneKey), [], 'Sleep all leaves the lead alone')
  const done: Snapshot = { ...snap, rows: [row('ob', 'shop', [{ ...reviewer, state: 'done' }, lead])] }
  assert.deepEqual(finishedAgents(done.rows).map((a) => a.paneKey).sort(), ['p-lead', 'p-rev'], 'once its workers are done, it is finished too')
})

test("a worker nested under its lead shows no project, PR or age; the lead keeps them", () => {
  const lead = agent('p-lead', 'Orca Flow bugs', 'done', { coordinator: 'main' })
  const worker = agent('p-w', 'Fix card ask logic', 'working', { coordinator: 'main', leadPane: 'p-lead' })
  const s: Snapshot = { ...snap, rows: [row('bugs', 'orca-plugin', [lead, worker], { pr: { number: 42, url: 'u', state: 'open', checks: 'success' }, lastActivityAt: 1 })] }
  const { main } = render(s, { ...emptyUi(), now: 3_600_001 })
  const right = (pane: string) => new RegExp(`data-menu="agent:${pane}"[\\s\\S]*?<span class="r">([\\s\\S]*?)</span></button>`).exec(main)![1]
  assert.match(right('p-lead'), /^<span class="pr pr-ok"[^>]*>#42<\/span><span class="soft">orca-plugin<\/span><span class="age">1h<\/span>$/, 'the lead row keeps PR, project and age')
  assert.equal(right('p-w'), '', 'the nested worker row has none of them')
})

test('the owner of an open PR stays in the tree until it merges; its finished workers still finish', () => {
  const pr = (state: string) => ({ number: 1770, url: 'u', state, checks: 'success' as const })
  const lead = agent('p-lead', 'Onboarding', 'done', { coordinator: 'alpha' })
  const reviewer = agent('p-rev', 'Review PR', 'done', { coordinator: 'alpha', leadPane: 'p-lead' })
  const at = (state: string) => ({ ...snap, rows: [row('ob', 'shop', [lead, reviewer], { pr: pr(state) })] }) as Snapshot
  assert.deepEqual(finishedAgents(at('open').rows).map((a) => a.paneKey), ['p-rev'], 'open PR: the lead stays, its done reviewer finishes')
  assert.match(render(at('open'), emptyUi()).main, /data-tip="Available"[\s\S]*?Onboarding/)
  assert.deepEqual(finishedAgents(at('draft').rows).map((a) => a.paneKey), ['p-rev'])
  assert.deepEqual(finishedAgents(at('merged').rows).map((a) => a.paneKey).sort(), ['p-lead', 'p-rev'], 'merged: both finish')
})

test('a lead stays available, never finished, until it reports worker_done', () => {
  const lead = (dispatch: AgentInfo['dispatch']) => agent('p-lead', 'Onboarding', 'done', { coordinator: 'alpha', dispatch, summary: summary({ title: 'Onboarding', role: 'lead', watching: 'CI' }) })
  const at = (dispatch: AgentInfo['dispatch']) => ({ ...snap, rows: [row('ob', 'shop', [lead(dispatch)])] }) as Snapshot
  for (const d of ['open', null] as const) {
    assert.deepEqual(finishedAgents(at(d).rows), [], `dispatch ${d}: Sleep all leaves the lead alone`)
    const { main } = render(at(d), emptyUi())
    assert.match(main, /data-tip="Available"[\s\S]*?Onboarding/, `dispatch ${d}: shown as available in the tree`)
  }
  assert.deepEqual(finishedAgents(at('settled').rows).map((a) => a.paneKey), ['p-lead'], 'after worker_done it finishes')
  const worker = agent('p-w', 'Fix', 'done', { dispatch: 'open', summary: summary({ role: 'worker' }) })
  assert.deepEqual(finishedAgents([row('w', 'shop', [worker])]).map((a) => a.paneKey), ['p-w'], 'a worker finishes when its turn ends')
})

test("each agent row, Up next's Jump and Finished rows open that agent's own terminal", () => {
  const lead = agent('p-lead', 'Onboarding', 'waiting', { coordinator: 'alpha', terminal: 'term-lead', summary: asks('Ship it?') })
  const worker = agent('p-w', 'Fix copy', 'working', { coordinator: 'alpha', leadPane: 'p-lead', terminal: 'term-w' })
  const slept = agent('p-old', 'Old task', 'done', { coordinator: 'alpha', leadPane: 'p-lead', terminal: null })
  const done = agent('p-d', 'Done task', 'done', { coordinator: 'alpha', leadPane: 'p-lead', terminal: 'term-d' })
  const s: Snapshot = { ...snap, rows: [row('ob', 'shop', [lead, worker, slept, done])] }
  const main = page(s, emptyUi())
  assert.match(main, /class="jump" data-open="ob" data-terminal="term-lead">Jump to session/)
  assert.match(main, /data-open="ob" data-terminal="term-w"[^>]*>[\s\S]*?Fix copy/)
  assert.match(main, /class="item indent finished" data-open="ob" data-terminal="term-d"[^>]*>[\s\S]*?Done task/)
  assert.match(main, /data-open="ob" data-menu="agent:p-old"[^>]*>[\s\S]*?Old task/, 'no terminal: just the workspace')
})

test('an agent with no title is named after its worktree, not its agent type', () => {
  const s: Snapshot = { ...snap, rows: [row('untangle-api', 'shop', [agent('p-u', 'claude', 'working')])] }
  assert.match(render(s, emptyUi()).main, /<span class="t">untangle-api<\/span>/)
})

test('loading states: gauges hold their place while measuring, and failed details say so', () => {
  const measuring = { ...snap.capacity!, measuring: true, freeGB: null, diskFreeGB: null }
  assert.deepEqual(gaugesOf(measuring).map((g) => [g.key, g.loading ?? false]), [['memory', true], ['disk', true], ['idle', false]])
  assert.match(render({ ...snap, capacity: measuring }, emptyUi()).cockpit, /data-tip="Measuring memory"[^>]*>[\s\S]*?<span class="refreshing"><\/span>/)
  const ui = emptyUi()
  ui.cockpitOpen = true
  ui.notice = { key: 'load', text: 'orca diagnostics timed out', ok: false }
  assert.match(render(snap, ui).copen, /Could not check what’s running: orca diagnostics timed out/)
  noMatch(render(snap, ui).copen, /class="loader"/)
})

test('the agent in the workspace focused in Orca, and a focused coordinator, get the current border', () => {
  const s: Snapshot = { ...snap, coordinators: [{ ...snap.coordinators[0], active: true }, snap.coordinators[1]],
    rows: [row('a', 'shop', [agent('p-a', 'Checkout', 'working')], { active: true }), row('b', 'shop', [agent('p-b', 'Search', 'working')])] }
  const { main } = render(s, emptyUi())
  assert.match(main, /class="item current" data-open="a"[^>]*aria-current="true"/)
  noMatch(main, /class="item current" data-open="b"/)
  assert.match(main, /class="item coord current" data-menu="coordinator:alpha"/)
})

test('only the agent whose tab is in front wears the current border, not its lead or the rest of the worktree', () => {
  // A lead and its worker share one worktree; a chat of yours runs in another.
  const lead = agent('p-lead', 'Isola on-demand services', 'done', { terminal: 'term-lead' })
  const worker = agent('p-work', 'pnpm dev:native runs on Metro', 'working', { leadPane: 'p-lead', parentPane: 'p-lead', terminal: 'term-work' })
  const rows = [row('isola', 'mono', [worker, lead], { active: true }), row('other', 'mono', [agent('p-other', 'Other', 'working')])]
  const coordinators = [{ ...snap.coordinators[0], active: false, session: agent('p-alpha', 'alpha', 'working') }]
  const current = (s: Snapshot) => [...render(s, emptyUi()).main.matchAll(/class="item[^"]*current"[^>]*data-menu="(agent|coordinator):([^"]+)"/g)].map((m) => m[2])

  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: ['p-work'] }), ['p-work'], 'the worker in front, not its lead')
  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: ['p-lead'] }), ['p-lead'], 'the lead in front, not its worker')
  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: [] }), [], 'a plain shell or editor in front: none')
  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: ['p-shell'] }), [], 'a shell tab that is no agent: none')
  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: ['p-other'] }), [], 'a pane of a workspace that is not focused: none')
  assert.deepEqual(current({ ...snap, rows, coordinators, focusedPanes: null }), ['p-lead'], 'focus known by workspace only: its lead')
  assert.deepEqual(current({ ...snap, rows, coordinators }), ['p-lead'], 'no focus read yet: its lead')
  assert.match(render({ ...snap, rows, coordinators, focusedPanes: ['p-work'] }, emptyUi()).main, /class="item indent current"[^>]*data-menu="agent:p-work" aria-current="true"/)

  // A coordinator follows the same rule: only its own session's tab in front.
  const focusedCoord = [{ ...coordinators[0], active: true }]
  const idle = rows.map((r) => ({ ...r, active: false }))
  assert.deepEqual(current({ ...snap, rows: idle, coordinators: focusedCoord, focusedPanes: ['p-alpha'] }), ['alpha'])
  assert.deepEqual(current({ ...snap, rows: idle, coordinators: focusedCoord, focusedPanes: ['p-shell'] }), [], 'a shell tab in its folder: none')
  assert.deepEqual(current({ ...snap, rows: idle, coordinators: focusedCoord, focusedPanes: null }), ['alpha'], 'focus known by workspace only: the coordinator')
})

test('only a lead that reported worker_done shows remove on its row; progress shows in the row', () => {
  const lead = (over: Partial<AgentInfo> = {}) => agent('p-ob', 'Onboarding', 'done', { coordinator: 'alpha', terminal: 'term-1', dispatch: 'settled', summary: summary({ role: 'lead' }), ...over })
  const inline = (agents: AgentInfo[], over: Partial<WorkspaceRow> = {}) => /data-remove=/.test(render({ ...snap, rows: [row('ob', 'shop', agents, over)] }, emptyUi()).main)
  const ui = emptyUi()
  const s: Snapshot = { ...snap, rows: [row('ob', 'shop', [lead()])] }
  assert.match(render(s, ui).main, /<div class="item finished" data-menu="agent:p-ob"[^>]*>[\s\S]*?<span class="t" data-open="ob" data-terminal="term-1" role="button" tabindex="0">Onboarding<\/span>[\s\S]*?<button class="act" data-remove="ob" data-target="agent:p-ob">remove<\/button><\/div>/)
  assert.equal(inline([lead({ dispatch: 'open' })]), false, 'not before worker_done')
  assert.equal(inline([lead({ dispatch: null })]), false, 'not without a known dispatch')
  assert.equal(inline([lead({ summary: summary({ role: 'worker' }) })]), false, 'a worker keeps it in the menu')
  assert.equal(inline([lead({ summary: summary({ role: 'solo' }) })]), false, 'your own chat keeps it in the menu')
  assert.equal(inline([lead()], { main: true }), false, 'never the main checkout')
  assert.equal(inline([lead(), agent('p-w', 'Fix', 'working', { coordinator: 'alpha', leadPane: 'p-ob' })]), false, 'not while its worker runs')
  ui.status.set('agent:p-ob', { text: 'Removing…', tone: 'pending' })
  assert.match(render(s, ui).main, /Onboarding<\/span><span class="r"><span class="rstatus pending"><span class="refreshing"><\/span>Removing…/)
})

test('a lead whose PR merged shows remove and finishes, even if it never reported worker_done', () => {
  const pr = (state: string) => ({ number: 6239, url: 'u', state, checks: null })
  const lead = agent('p-ob', 'Draft shifts missing from calendar', 'done', { coordinator: 'alpha', terminal: 'term-1', dispatch: 'open', summary: summary({ role: 'lead' }) })
  const rows = (agents: AgentInfo[], over: Partial<WorkspaceRow> = {}) => [row('ob', 'mono', agents, { pr: pr('merged'), ...over })]
  const inline = (r: WorkspaceRow[]) => /data-remove="ob"/.test(render({ ...snap, rows: r }, emptyUi()).main)
  const finished = (r: WorkspaceRow[]) => finishedAgents(r).map((a) => a.paneKey).sort()

  assert.equal(inline(rows([lead])), true, 'merged, done, nothing open: remove')
  assert.deepEqual(finished(rows([lead])), ['p-ob'], 'and it counts as finished')
  assert.match(render({ ...snap, rows: rows([lead]) }, emptyUi()).main, /<div class="item finished" data-menu="agent:p-ob"/)
  for (const state of ['open', 'draft']) {
    assert.equal(inline(rows([lead], { pr: pr(state) })), false, `${state} PR: no remove`)
    assert.deepEqual(finished(rows([lead], { pr: pr(state) })), [], `${state} PR: the lead stays in flight`)
  }
  const working = agent('p-w', 'Fix', 'working', { coordinator: 'alpha', leadPane: 'p-ob' })
  assert.equal(inline(rows([lead, working])), false, 'not while its worker runs')
  assert.deepEqual(finished(rows([lead, working])), [], 'a lead of open work stays in flight')
  assert.equal(inline(rows([lead], { main: true })), false, 'never the main checkout')
  assert.equal(inline(rows([{ ...lead, state: 'working' }])), false, 'not while the lead itself works')
  const chat = agent('p-c', 'Alert watch', 'working', { workingMode: 'monitoring' })
  assert.equal(inline(rows([{ ...lead, dispatch: 'settled' }, chat])), false, 'not while another chat in the worktree works, monitoring included')
  assert.equal(inline(rows([{ ...lead, dispatch: 'settled' }], { pr: null })), true, 'the settled path still works without a PR')
  assert.equal(inline(rows([{ ...lead, dispatch: 'settled' }], { pr: pr('open') })), true, 'and with any PR')
})

test("removing a lead's worktree: only a lead mid-turn stops it, the rest is up to the checkout checks", async () => {
  const lead = agent('p-ob', 'Draft shifts', 'done', { dispatch: 'open', summary: summary({ role: 'lead' }) })
  const at = (state: string, l = lead) => row('ob', 'mono', [l], { path: '/nonexistent/orca-flow-test', pr: { number: 6239, url: 'u', state, checks: null } })
  assert.deepEqual(await removeWorktree(async () => ({}), at('open')), { removed: false, reason: 'not a git checkout' }, 'open PR: the person confirmed, on to the checkout checks')
  assert.deepEqual(await removeWorktree(async () => ({}), at('merged')), { removed: false, reason: 'not a git checkout' }, 'merged: on to the checkout checks')
  assert.deepEqual(await removeWorktree(async () => ({}), at('open', { ...lead, state: 'working' })), { removed: false, reason: 'Draft shifts is working in this worktree' })
})

test('a redraw between pointerdown and pointerup waits until the click has run', () => {
  const fired: (() => void)[] = []
  const timers = { set: (fn: () => void) => (fired.push(fn), fired.length), clear: (h: unknown) => { fired[(h as number) - 1] = () => {} } }
  const paints: string[] = []
  let row = 'row-1'
  const gate = pressGate(() => paints.push((row = `row-${paints.length + 2}`)), { timers })
  gate.draw()
  assert.deepEqual(paints, ['row-2'], 'no press: paints at once')
  gate.down()
  const pressedRow = row
  gate.draw() // a snapshot lands mid-press
  gate.draw()
  assert.equal(row, pressedRow, 'the pressed row is still in the page')
  assert.equal(gate.held, true)
  gate.up()
  assert.equal(row, pressedRow, 'still there while the click that follows pointerup runs')
  fired.at(-1)!() // the next tick
  assert.deepEqual(paints, ['row-2', 'row-3'], 'then one paint with the newest data')
  // A press held too long (a drag, a release outside the panel) flushes anyway.
  gate.down()
  gate.draw()
  fired.at(-1)!()
  assert.deepEqual(paints, ['row-2', 'row-3', 'row-4'])
  gate.up()
  assert.equal(fired.length, 3, 'a release after the safety flush schedules nothing')
  gate.draw()
  assert.equal(paints.length, 4, 'and drawing is immediate again')
})

test("a menu's button toggles it: one click opens, the next click on it closes, never a reopen", () => {
  // The panel's order: a pointerdown records the press, then closes the open menu when the press is
  // outside it; the click that follows opens the button's menu unless that press just closed it.
  const toggle = openerToggle()
  let open: string | null = null
  const opened: string[] = []
  const clickButton = (key: string) => {
    toggle.press(open, key)
    open = null
    if (toggle.shouldOpen(key)) { open = key; opened.push(key) }
  }
  const clickInsideMenu = () => toggle.press(open, null) // pointerdown in the menu closes nothing
  const clickElsewhere = () => { toggle.press(open, null); open = null }

  clickButton('display')
  assert.equal(open, 'display', 'the first click opens Display')
  clickButton('display')
  assert.equal(open, null, 'the second click on the icon closes it')
  assert.deepEqual(opened, ['display'], 'and does not open it again')
  clickButton('display')
  assert.equal(open, 'display', 'a third click opens it again')

  clickInsideMenu()
  clickInsideMenu()
  assert.equal(open, 'display', 'Group by, Sort by, Show, projects and Reset keep it open')
  clickButton('display')
  assert.equal(open, null, 'the icon still closes it after clicks inside')

  clickButton('linear:ENG-1')
  clickButton('display')
  assert.equal(open, 'display', 'another menu open: the icon closes that one and opens Display')
  clickButton('linear:ENG-1')
  assert.equal(open, 'linear:ENG-1', 'and a row closes Display and opens its send menu')
  clickButton('linear:ENG-2')
  assert.equal(open, 'linear:ENG-2', 'a different row opens its own menu')
  clickButton('linear:ENG-2')
  assert.equal(open, null, 'the same row again closes it')
  clickElsewhere()
  clickButton('linear:ENG-2')
  assert.equal(open, 'linear:ENG-2')

  // A press that closed the menu but never became a click (dragged off the icon) is forgotten at the next press.
  toggle.press(open, 'linear:ENG-2')
  open = null
  clickButton('linear:ENG-2')
  assert.equal(open, 'linear:ENG-2', 'the next click opens it')
})

test('an ask wears its kind: an eye for a review, a check on amber for a yes/no, an arrow for an action, ? for a question', () => {
  const needs = (type: 'review' | 'approval' | 'decision' | 'info' | 'action') => summary({ glance: 'Look?', needs: { type, ask: 'Look?', options: [] } })
  const cases: [AgentInfo, string, RegExp, string][] = [
    [agent('p1', 'Checkout', 'done', { summary: needs('review') }), 'review', /class="review-badge"/, 'Wants a review'],
    [agent('p2', 'Checkout', 'done', { summary: needs('approval') }), 'approval', /class="approval-badge"/, 'Needs a yes\/no'],
    [agent('p3', 'Checkout', 'blocked'), 'approval', /class="approval-badge"/, 'Needs a yes\/no'],
    [agent('p4', 'Checkout', 'done', { summary: needs('decision') }), 'question', /class="ask-badge"/, 'Asks a question'],
    [agent('p5', 'Checkout', 'done', { summary: needs('info') }), 'question', /class="ask-badge"/, 'Asks a question'],
    [agent('p6', 'Checkout', 'waiting', { summary: needs('review') }), 'question', /class="ask-badge"/, 'Asks a question'],
    [agent('p7', 'Checkout', 'done', { summary: needs('action') }), 'action', /class="action-badge"/, 'Asks you to do something']
  ]
  for (const [a, kind, badge, tip] of cases) {
    assert.equal(faceOf(a), 'asks', `${a.paneKey} still counts as asking`)
    assert.equal(askKindOf(a), kind, a.paneKey)
    const main = render({ ...snap, rows: [row('w', 'shop', [a])] }, emptyUi()).main
    const line = /<button class="item[^"]*" data-open[\s\S]*?<\/button>/.exec(main)![0]
    assert.match(line, badge, `${a.paneKey} badge`)
    assert.match(line, new RegExp(`data-tip="${tip}"`), `${a.paneKey} tooltip`)
  }
  assert.match(character('#fff', 'solo', 'asks', 20), /class="ask-badge"/, 'a question by default')
})

test('a to-do for the user ("rename the project, tell me when done") is an action, not a question', () => {
  // A coordinator's "Your part: rename the project to katos in Orca's project settings. Tell me
  // when it's done." was shown as "ASKS · INFO — Rename cacasports to katos in Orca?" with a "?".
  const glance = 'Rename the project to katos in Orca settings.'
  const a = agent('p-act', 'Project rename', 'done', { summary: summary({ glance, needs: { type: 'action', ask: glance, options: ['Done'] } }) })
  assert.equal(faceOf(a), 'asks')
  assert.equal(askKindOf(a), 'action')
  const badge = character('#fff', 'solo', 'asks', 20, true, 'action')
  assert.match(badge, /class="action-badge"/)
  noMatch(badge, /ask-badge|>\?<\/text>/, 'not the question badge')
  assert.match(badge, /width="20" height="20"/, 'keeps the usual frame')
  const main = page({ ...snap, rows: [row('w', 'shop', [a])] }, emptyUi())
  assert.match(main, /data-tip="Asks you to do something" data-tone="action"[\s\S]*?class="action-badge"/)
  const brief = main.slice(main.indexOf('class="brief"'))
  assert.match(brief, /<span class="kicker">Needs you to act<\/span><span>Rename the project to katos in Orca settings\.<\/span>/)
  noMatch(brief, /Needs (info from you|your answer)/)
})

test('the review badge is a larger white eye, and only its frame grows to fit it', () => {
  const review = character('#fff', 'lead', 'asks', 20, true, 'review')
  assert.match(review, /class="review-badge"/)
  assert.match(review, /r="6" class="review-badge"/, '1.2x the usual badge radius of 5')
  assert.match(review, /fill="#fff" stroke="#161618"/, 'the eye is white, outlined')
  assert.match(review, /width="21.94" height="21.94" style="margin:0 -1.94px -1.94px 0" viewBox="-1.6 -3.2 27.2 27.2"/, 'room for the larger badge, laid out as 20 px')
  for (const ask of ['question', 'approval'] as const) {
    assert.match(character('#fff', 'lead', 'asks', 20, true, ask), /width="20" height="20" viewBox="-1.6 -3.2 24.8 24.8"/, `${ask} keeps its frame`)
  }
  assert.match(character('#fff', 'lead', 'asks', 20, false, 'review'), /width="20" height="20"/, 'no badge, no extra room')
})

test("a coordinator's badge is the kind of the ask it shows; a review with a PR offers Open PR", () => {
  const review = summary({ glance: 'Review the PR?', needs: { type: 'review', ask: 'Review the PR?', options: [] } })
  const session = agent('p-home', 'Home', 'done', { summary: review })
  const s: Snapshot = { ...snap, coordinators: [{ ...snap.coordinators[0], session }, snap.coordinators[1]] }
  const tree = render(s, emptyUi()).main.split('<span>Coordinators</span>')[1]
  const head = /<button class="coord-open"[^>]*>[\s\S]*?<\/button>/.exec(tree.split('data-menu="coordinator:alpha"')[1])![0]
  assert.match(head, /data-tip="Wants a review" data-tone="review"[\s\S]*?class="review-badge"/)
  const lead = agent('p-l', 'Checkout', 'done', { summary: review })
  const pr = { number: 7, url: 'https://pr/7', state: 'open', checks: 'success' as const }
  const withPr = page({ ...snap, rows: [row('w', 'shop', [lead], { pr })] }, emptyUi())
  assert.match(withPr, /class="jump" data-open="w">Jump to session<\/button><button class="jump" data-pr="https:\/\/pr\/7">Open PR<\/button>/)
  noMatch(page({ ...snap, rows: [row('w', 'shop', [lead])] }, emptyUi()), /Open PR/, 'no PR, no button')
  const question = agent('p-q', 'Checkout', 'waiting', { question: 'Which one?' })
  noMatch(page({ ...snap, rows: [row('w', 'shop', [question], { pr })] }, emptyUi()), /Open PR/, 'a question is answered in the session')
})

test('every asking face in the tree has an Up next entry, a coordinator asking you included', () => {
  const ask = summary({ glance: 'Unblock the worktree?', role: 'coordinator', priority: 'P1', needs: { type: 'decision', ask: 'Unblock the worktree?', options: [] } })
  const session = agent('p-home', 'Bounti coordination', 'done', { summary: ask, terminal: 'term-home' })
  const s: Snapshot = { ...snap, coordinators: [{ ...snap.coordinators[0], session }, snap.coordinators[1]] }
  const { main: tree, attention: upnext } = render(s, emptyUi())
  const askingInTree = (tree.match(/data-tip="(Asks a question|Wants a review|Needs a yes\/no)"/g) ?? []).length
  const entries = (upnext.match(/data-brief=/g) ?? []).length
  assert.equal(askingInTree, 3, 'two agents and the coordinator ask')
  assert.equal(entries, askingInTree, 'Up next lists each of them')
  assert.match(upnext, /data-menu="coordinator:alpha"[^>]*>[\s\S]*?<span class="t[^"]*">alpha<\/span><span class="r">coordinator · P1/)
  assert.match(upnext, /Unblock the worktree\?/)
  const ui = emptyUi()
  ui.opened.add('p-home')
  assert.match(render(s, ui).attention, /<button class="jump" data-coordinator="alpha">Jump to session<\/button>/, 'opens it the way its row does')
})

test('update button: hidden with nothing to update, then what the update needs or how it went', () => {
  assert.equal(updateButton(undefined), '', 'an older worker sends no update state')
  assert.equal(updateButton({ kind: 'none' }), '')

  const available = updateButton({ kind: 'available', version: '0.2.16' })
  assert.match(available, /^<button class="icon update available" data-update="available" data-tip="Update Orca Flow to 0\.2\.16" data-tone="ask"/)
  assert.match(available, /<svg[\s\S]*<\/svg><span class="dot"><\/span>/, 'a download arrow with an accent dot')
  assert.equal(updateButton({ kind: 'confirm', version: '0.2.16' }), available, "the status bar's pending second click still reads as available here")

  const updating = updateButton({ kind: 'updating', version: '0.2.16' })
  assert.match(updating, /data-update="updating" data-tip="Updating Orca Flow to 0\.2\.16…"/)
  assert.match(updating, /<span class="refreshing"><\/span>/, 'the panel\'s own spinner')

  assert.match(updateButton({ kind: 'updated', version: '0.2.16' }), /class="icon update updated"[^>]*data-tip="Orca Flow updated to 0\.2\.16"/)

  const approval = updateButton({ kind: 'approval', version: '0.2.16', reason: 'It asks for a new command.', command: 'orca plugin update cyucelen.flow --approve ap1-xyz' })
  assert.match(approval, /data-tip="Orca Flow 0\.2\.16 needs your approval\. Click for details\." data-tone="warn"/)
  assert.ok(!/--approve|new command/.test(approval), 'the tooltip never carries the host text or the command')

  const failed = updateButton({ kind: 'failed', version: '0.2.16', reason: 'Could not read <github.com>' })
  assert.match(failed, /data-tip="Update to 0\.2\.16 failed: Could not read &lt;github\.com&gt;\nClick to try again" data-tone="danger"/, 'the reason, escaped, and a retry')
  assert.match(failed, /class="icon update failed"/)
})

// ---------- Option+1..9 ----------

/** The tree's chat rows (coordinators and agents), top to bottom, by the data-menu key chatTargets uses. */
const treeChats = (main: string) => [...main.slice(main.indexOf('class="tree"')).matchAll(/data-menu="((?:coordinator|agent):[^"]+)"/g)].map((m) => m[1])

/** The fixture with alpha and main awake: each has a live session of its own. */
const awakeSnap: Snapshot = { ...snap, coordinators: snap.coordinators.map((c) => ({ ...c, session: agent(`p-own-${c.key}`, c.key, 'done') })) }

test('chat numbers follow the tree: each coordinator, its leads with their workers, your chats, then sleeping coordinators', () => {
  const sleepy = { ...awakeSnap, coordinators: [...awakeSnap.coordinators, { key: 'zzz', name: 'zzz', repos: [], workspaceId: 'ws-z' }] }
  const targets = chatTargets(sleepy, new Set(), true)
  assert.deepEqual(targets.map((t) => t.key), [
    'coordinator:alpha', 'agent:p-coord', 'agent:p-dup', // alpha, its lead and the worker nested under it
    'coordinator:main', 'agent:p-hook',
    'agent:p-cleanup', 'agent:p-pricing', // You has no session: only your chats, in start order, are numbered
    'coordinator:zzz' // asleep, below You
  ])
  // Each opens what a click on its row opens.
  assert.deepEqual(targets[0], { key: 'coordinator:alpha', coordinator: 'alpha' })
  assert.deepEqual(targets[1], { key: 'agent:p-coord', workspaceId: 'coord' })
  // Option+N opens the Nth row of the tree, top to bottom; the rows show no number.
  const { main, attention } = render(sleepy, { ...emptyUi(), sleepingOpen: true })
  assert.deepEqual(treeChats(main), targets.map((t) => t.key))
  noMatch(main, /⌥|class="num"|<kbd/, 'no shortcut labels on the rows')
  noMatch(attention, /⌥|class="num"|<kbd/, 'nor in Up next')
})

// ---- the "Sleeping coordinators" line ----
const line = (main: string) => main.match(/<div class="sleeping-coords">[\s\S]*?<\/button>/)?.[0] ?? ''
const withSleepers = (extra: Snapshot['coordinators'] = [], rows: Snapshot['rows'] = []): Snapshot => ({ ...awakeSnap, rows: [...awakeSnap.rows, ...rows], coordinators: [...awakeSnap.coordinators, { key: 'zzz', name: 'Zed', repos: [], workspaceId: 'ws-z' }, { key: 'yyy', name: 'Why', repos: [], workspaceId: 'ws-y' }, ...extra] })

test('sleeping coordinators fold under one closed line with their count', () => {
  const s = withSleepers()
  const { main } = render(s, closedUi())
  assert.match(line(main), /aria-expanded="false"[\s\S]*Sleeping coordinators<\/b> <span class="muted">2<\/span>/)
  noMatch(main, /data-coordinator="zzz"|data-coordinator="yyy"/, 'closed: the sleeping coordinators are hidden')
  assert.ok(main.indexOf('sleeping-coords') < main.indexOf('data-new-coordinator'), 'just above New coordinator')
  assert.ok(main.indexOf('data-coordinator="alpha"') < main.indexOf('sleeping-coords'), 'after the awake ones')
  assert.deepEqual(coordinatorOrder(s).map((c) => c.key).slice(-2), ['zzz', 'yyy'], 'the send menu still lists them all')
})

test('opened, the line shows the same coordinator blocks, with their children', () => {
  const lost = { ...withSleepers(), lostLeads: [{ dispatchId: 'd1', runId: 'r', taskId: 't', coordinator: 'zzz', title: 'Lost lead', agentType: 'claude', worktreeId: 'ws', path: null, repo: 'r', lostAt: 1, sender: null, cause: 'closed' }] } as unknown as Snapshot
  const { main } = render(lost, { ...closedUi(), sleepingOpen: true })
  assert.match(line(main), /aria-expanded="true"/)
  assert.match(main, /data-coordinator="zzz"/)
  assert.match(main, /data-coordinator="yyy"/)
  assert.ok(main.indexOf('Sleeping coordinators') < main.indexOf('data-coordinator="zzz"'))
  assert.match(main, /Lost lead/)
})

test('a sleeping coordinator with a working or asking lead stays outside the line', () => {
  const busyRow = row('busy-ws', 'shop', [agent('p-busy', 'Busy lead', 'working', { coordinator: 'zzz' })], { coordinator: 'zzz' } as never)
  const s = withSleepers([], [busyRow])
  const { main } = render(s, closedUi())
  assert.match(main, /data-coordinator="zzz"/, 'busy work is never hidden')
  assert.match(line(main), /muted">1<\/span>/, 'only yyy is inside')
  noMatch(main, /data-coordinator="yyy"/)
  const done = withSleepers([], [row('busy-ws', 'shop', [agent('p-busy', 'Busy lead', 'done', { coordinator: 'zzz' })], { coordinator: 'zzz' } as never)])
  assert.match(line(render(done, closedUi()).main), /muted">2<\/span>/, 'once its work is done it goes inside')
})

test('a coordinator that wakes leaves the line and the count drops', () => {
  const s = withSleepers()
  assert.match(line(render(s, closedUi()).main), /muted">2<\/span>/)
  const woke = { ...s, coordinators: s.coordinators.map((c) => (c.key === 'zzz' ? { ...c, session: agent('p-own-zzz', 'zzz', 'done') } : c)) }
  const { main } = render(woke, closedUi())
  assert.match(line(main), /muted">1<\/span>/)
  assert.match(main, /data-coordinator="zzz"/)
  assert.ok(main.indexOf('data-coordinator="zzz"') < main.indexOf('sleeping-coords'), 'it sits with the awake ones')
})

test('chat numbers skip sleeping coordinators while the line is closed, and take them while open', () => {
  const s = withSleepers()
  assert.deepEqual(chatTargets(s).map((t) => t.key).filter((k) => /zzz|yyy/.test(k)), [])
  assert.deepEqual(chatTargets(s, new Set(), true).map((t) => t.key).slice(-2), ['coordinator:zzz', 'coordinator:yyy'])
  const busy = withSleepers([], [row('busy-ws', 'shop', [agent('p-busy', 'Busy lead', 'working', { coordinator: 'zzz' })], { coordinator: 'zzz' } as never)])
  assert.ok(chatTargets(busy).some((t) => t.key === 'coordinator:zzz'), 'a busy one keeps its number')
})

test("a folded group's team gives its numbers to the rows below; a terminal goes along", () => {
  const withTerm = { ...awakeSnap, rows: snap.rows.map((r) => (r.id === 'pricing' ? { ...r, agents: [{ ...r.agents[0], terminal: 'term-p' }] } : r)) }
  const ui = emptyUi()
  ui.folded.add('alpha')
  const targets = chatTargets(withTerm, ui.folded)
  assert.deepEqual(targets.map((t) => t.key), ['coordinator:alpha', 'coordinator:main', 'agent:p-hook', 'agent:p-cleanup', 'agent:p-pricing'])
  assert.deepEqual(targets[4], { key: 'agent:p-pricing', workspaceId: 'pricing', terminal: 'term-p' })
  const { main } = render(withTerm, ui)
  assert.deepEqual(treeChats(main), targets.map((t) => t.key), 'the numbers still follow the rows shown')
  noMatch(main, /⌥|class="num"/)
})

test('only the first nine chats get a number', () => {
  const many = { ...snap, coordinators: [], rows: Array.from({ length: 12 }, (_, i) => row(`w${i}`, 'shop', [agent(`p${i}`, `Chat ${i}`, 'working')], { createdAt: i })) }
  const targets = chatTargets(many)
  assert.equal(targets.length, 9)
  assert.deepEqual(targets.map((t) => t.key).slice(-1), ['agent:p8'])
  const { main } = render(many, emptyUi())
  assert.deepEqual(treeChats(main).slice(0, 9), targets.map((t) => t.key), 'the first nine rows, top to bottom')
  assert.equal(treeChats(main).length, 12, 'the rest show, without a shortcut')
  noMatch(main, /⌥|class="num"/)
  assert.equal(chatTargets({ rows: [], coordinators: [] }).length, 0)
})

test('Option+digit by physical key, without other modifiers', () => {
  const key = (code: string, over: Partial<{ altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) =>
    chatDigit({ code, altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, ...over })
  assert.equal(key('Digit1'), 1)
  assert.equal(key('Digit9'), 9)
  assert.equal(key('Digit0'), null)
  assert.equal(key('KeyA'), null)
  assert.equal(key('Numpad1'), null)
  assert.equal(key('Digit1', { altKey: false }), null, 'a plain digit types')
  assert.equal(key('Digit1', { metaKey: true }), null, "Cmd+Option is Orca's")
  assert.equal(key('Digit1', { ctrlKey: true }), null)
  assert.equal(key('Digit1', { shiftKey: true }), null)
})

test('Remove worktree is offered only while no agent in the worktree is mid-turn', async () => {
  const { canRemove } = await import('./rank.ts')
  const done = agent('p-a', 'Collaborator main push access', 'done')
  for (const state of ['done', 'waiting', 'blocked'] as const)
    assert.equal(canRemove(row('w', 'web-app', [done, agent('p-b', 'Other', state)])), true, `${state}: offered`)
  assert.equal(canRemove(row('w', 'web-app', [done, agent('p-b', 'Alert watch', 'working', { workingMode: 'monitoring' })])), false, 'a monitoring chat in the same worktree hides it')
  assert.equal(canRemove(row('w', 'web-app', [done], { main: true })), false, 'never the main checkout')
})

// ---------- the Linear section ----------

const lin = (id: string, over: Partial<LinearIssue> = {}): LinearIssue => ({
  id, title: `Issue ${id}`, url: `https://linear.app/acme/issue/${id}`, state: { name: 'Todo', type: 'unstarted', color: '' },
  team: 'BOU', project: null, projectColor: '', assignee: { id: 'me', name: 'me' }, priority: 3, cycle: 'c1', updatedAt: 0, ...over
})
const linearData = (issues: LinearIssue[], over: Partial<LinearData> = {}): LinearData => ({
  me: 'me', teams: ['BOU'], issues, cycles: ['c1'], sent: {}, lastSent: {}, at: 0, ...over
})
const linearUi = (over: Partial<UiState> = {}): UiState => ({ ...emptyUi(), ...over })
/** The issue IDs a section shows, top to bottom. */
const shownIds = (html: string) => [...html.matchAll(/class="lid">([^<]+)</g)].map((m) => m[1])

test('the Linear section is hidden until Linear data comes, and while searching', () => {
  assert.equal(render(snap, emptyUi()).linear, '')
  assert.equal(render(snap, { ...emptyUi(), query: 'x' }, linearData([lin('BOU-1')])).linear, '')
  assert.match(render(snap, emptyUi(), linearData([lin('BOU-1')])).linear, /Linear · BOU/)
})

test('Settings → Features → Linear: off renders no section, folded or open, and no Linear label from its data; on is unchanged', () => {
  const data = linearData([lin('BOU-1')])
  const on = render(snap, emptyUi(), data).linear
  assert.equal(render({ ...snap, features: { linear: true, tokenSpeed: true } }, emptyUi(), data).linear, on, 'on, set or absent, draws the same')
  const off = { ...snap, features: { linear: false, tokenSpeed: true } }
  assert.equal(render(off, emptyUi(), data).linear, '')
  assert.equal(render(off, { ...emptyUi(), linearFolded: true }, data).linear, '')
  assert.equal(render({ ...snap, features: { linear: true, tokenSpeed: false } }, emptyUi(), data).linear, on, 'the other switch does not matter')
})

test('Linear rows: status and priority icons, ID and title, escaped; a linked issue shows its lead and coordinator and sorts last', () => {
  const lead = agent('p-lead', 'Raise the body limit', 'working', { coordinator: 'alpha', summary: summary({ role: 'lead' }), terminal: 'term-1' })
  const s: Snapshot = { ...snap, rows: [...snap.rows, row('wt-87', 'mono', [lead], { linearIssue: 'BOU-87' })] }
  const html = render(s, emptyUi(), linearData([
    lin('BOU-87', { priority: 1 }),
    lin('BOU-2', { title: '<img src=x onerror=alert(1)>', priority: 2 }),
    lin('BOU-3', { priority: 0 })
  ])).linear
  assert.deepEqual(shownIds(html), ['BOU-2', 'BOU-3', 'BOU-87'])
  noMatch(html, /<img/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  const linked = html.slice(html.indexOf('BOU-87'))
  assert.match(html, /class="item lrow linked" data-open="wt-87" data-terminal="term-1">/)
  assert.match(linked, /<span>alpha<\/span>/)
  noMatch(linked.slice(0, linked.indexOf('</button>')), /Send/)
  assert.match(html, /data-lsend="BOU-2"[^>]*>.*Send/)
})

test('the switch: Mine, Team and Cycle with their counts; Team and Cycle name the assignee when it is not me', () => {
  const d = linearData([lin('BOU-1'), lin('BOU-2', { assignee: { id: 'u2', name: 'ernst' } }), lin('BOU-3', { assignee: null, cycle: 'old' })])
  const mine = render(snap, emptyUi(), d).linear
  assert.match(mine, /data-lfilter="mine" aria-pressed="true">Mine 1</)
  assert.match(mine, /data-lfilter="team" aria-pressed="false">Team 3</)
  assert.match(mine, /data-lfilter="cycle" aria-pressed="false">Cycle 2</)
  noMatch(mine, /class="rest"/)
  const team = render(snap, linearUi({ linearFilter: 'team' }), d).linear
  assert.deepEqual(shownIds(team), ['BOU-3', 'BOU-2', 'BOU-1'])
  assert.match(team, /<span class="rest">ernst<\/span>/)
  assert.match(team, /<span class="rest">unassigned<\/span>/)
  assert.equal((team.match(/class="rest"/g) ?? []).length, 2, 'not on my own issue')
})

test('folded, the section is its header: the count and name of the filter, and what is starting', () => {
  const d = linearData([lin('BOU-1'), lin('BOU-2')], { sent: { 'BOU-2': { coordinator: 'alpha', at: 1 } } })
  const html = render(snap, linearUi({ linearFolded: true }), d).linear
  assert.match(html, /data-lfold aria-expanded="false"/)
  assert.match(html, /<span class="fc">2<\/span>/)
  assert.match(html, /1 starting<\/span><span class="sepd">Mine</)
  noMatch(html, /class="lid"|data-lfilter/)
})

test('Staging folds away at the end; a long list shows its first rows and how many more', () => {
  const many = Array.from({ length: LINEAR_ROWS + 5 }, (_, i) => lin(`BOU-${i + 1}`))
  const staging = [lin('BOU-900', { state: { name: 'Staging', type: 'started', color: '' } }), lin('BOU-901', { state: { name: 'Staging', type: 'started', color: '' } })]
  const html = render(snap, emptyUi(), linearData([...many, ...staging])).linear
  assert.equal(shownIds(html).length, LINEAR_ROWS)
  assert.match(html, /data-lmore="linear-all:status:Todo" aria-expanded="false">.*5 more<\/button>/)
  assert.match(html, /data-lmore="linear-hidden:staging" aria-expanded="false">.*2 on Staging<\/button>/)
  assert.ok(html.indexOf('5 more') < html.indexOf('on Staging'))
  const open = render(snap, linearUi({ unfolded: new Set(['linear-all:status:Todo', 'linear-hidden:staging']) }), linearData([...many, ...staging])).linear
  assert.equal(shownIds(open).length, LINEAR_ROWS + 7)
  assert.match(render(snap, linearUi({ linearFilter: 'cycle' }), linearData([lin('BOU-1')], { cycles: [] })).linear, /Nothing open: no active cycle found/)
})

test('a sent issue shows its coordinator starting until a worktree links it; then its lead', () => {
  const d = linearData([lin('BOU-5')], { sent: { 'BOU-5': { coordinator: 'alpha', at: 1 } } })
  const sent = render(snap, emptyUi(), d).linear
  assert.match(sent, /data-sessions="alpha"/)
  assert.match(sent, /alpha · recipient unrecorded · starting/)
  assert.match(sent, /data-tip="In Progress"/, 'shown In Progress, as the send moved it')
  const lead = agent('p-l', 'Hours', 'working', { coordinator: 'alpha', summary: summary({ role: 'lead' }) })
  const linked = render({ ...snap, rows: [...snap.rows, row('wt-5', 'mono', [lead], { linearIssue: 'BOU-5' })] }, emptyUi(), d).linear
  noMatch(linked, /starting/)
  assert.match(linked, /data-open="wt-5"/)
})

test("the tree shows a worktree's Linear issue on the right of its lead's row, before the PR, project and age; not on workers in the same worktree", () => {
  // main covers every project, so its rows name theirs.
  const lead = agent('p-l', 'Planner hours', 'working', { coordinator: 'main' })
  const worker = agent('p-w', 'Write tests', 'working', { coordinator: 'main', leadPane: 'p-l' })
  const pr = { number: 9, url: 'u', state: 'open', checks: 'success' as const }
  const { main } = render({ ...snap, rows: [row('wt', 'shop', [lead, worker], { linearIssue: 'BOU-4179', pr, lastActivityAt: 1 })] }, { ...emptyUi(), now: 3_600_001 })
  assert.equal((main.match(/class="idchip"/g) ?? []).length, 1)
  assert.match(main, /<span class="t">Planner hours<\/span><span class="r"><span class="idchip">.*?BOU-4179<\/span><span class="pr pr-ok"[^>]*>#9<\/span><span class="soft">shop<\/span><span class="age">1h<\/span><\/span>/)
  // A worker in a worktree of its own shows that worktree's issue, before its PR.
  const own = agent('p-o', 'Split', 'working', { coordinator: 'main', leadPane: 'p-l' })
  const split = render({ ...snap, rows: [row('wt', 'shop', [lead]), row('wt2', 'shop', [own], { linearIssue: 'BOU-7', pr })] }, emptyUi()).main
  assert.match(split, /<span class="t">Split<\/span><span class="r"><span class="idchip">.*?BOU-7<\/span><span class="pr pr-ok"/)
  // Below 300 px the chip gives its room to the title.
  assert.match(readFileSync(new URL('./panel/panel.css', import.meta.url).pathname, 'utf8'), /@media \(max-width: 300px\) \{ \.r > \.idchip \{ display: none; \} \}/)
})

test('coordinators in tree order: awake ones first, then sleeping', () => {
  const s: Snapshot = { ...awakeSnap, coordinators: [{ key: 'zz', name: 'zz', repos: [], workspaceId: null }, ...awakeSnap.coordinators] }
  assert.deepEqual(coordinatorOrder(s).map((c) => c.key), ['alpha', 'main', 'zz'])
})

test('a coordinator sorts by its own row status: a Sleeping one with a live team goes below You, its team with it', () => {
  // alpha shows Sleeping (no session of its own) while its lead and worker run; main is awake.
  const s: Snapshot = { ...snap, coordinators: [snap.coordinators[0], { ...snap.coordinators[1], session: agent('p-own-main', 'main', 'done') }, { key: 'new', name: 'new', repos: [], workspaceId: null, sessions: { version: 1, current: null, members: [] } }] }
  assert.deepEqual(coordinatorOrder(s).map((c) => c.key), ['main', 'alpha', 'new'], 'awake, then Sleeping and Not started in their saved order')
  assert.deepEqual(chatTargets(s, new Set(), true).map((t) => t.key), [
    'coordinator:main', 'agent:p-hook',
    'agent:p-cleanup', 'agent:p-pricing', // You
    'coordinator:alpha', 'agent:p-coord', 'agent:p-dup', // asleep, below You, with its whole team and parentage
    'coordinator:new'
  ])
  const { main } = render(s, emptyUi())
  const at = (k: string) => main.indexOf(`data-menu="coordinator:${k}"`)
  assert.ok(at('main') < main.indexOf('chats you started') && main.indexOf('chats you started') < at('alpha') && at('alpha') < at('new'))
  assert.match(main.slice(at('alpha'), at('new')), /data-menu="agent:p-coord"[^>]*data-depth="0"[\s\S]*data-menu="agent:p-dup"[^>]*data-depth="1"/, 'lead and worker keep their depth')
  assert.match(main.slice(at('alpha'), at('new')), /Sleeping/)
  // A refresh with the same states keeps the same order; waking alpha moves it up, nothing else.
  assert.deepEqual(coordinatorOrder({ ...s, rows: [...s.rows].reverse() }).map((c) => c.key), ['main', 'alpha', 'new'])
  const woke = { ...s, coordinators: s.coordinators.map((c) => c.key === 'alpha' ? { ...c, session: agent('p-own-alpha', 'alpha', 'working') } : c) }
  assert.deepEqual(coordinatorOrder(woke).map((c) => c.key), ['alpha', 'main', 'new'], 'each group keeps the saved order')
})

test('a worktree created without --linear-issue is linked by its branch: the section shows its lead, the tree its ID', () => {
  const lead = agent('p-l', 'Planner staff-hour totals', 'working', { coordinator: 'alpha', summary: summary({ role: 'lead' }) })
  const s: Snapshot = { ...snap, rows: [row('wt-hours', 'mono', [lead], { branch: 'bou-4179-planned-hours' })] }
  const r = render(s, emptyUi(), linearData([lin('BOU-4179'), lin('BOU-1')]))
  assert.match(r.linear, /class="item lrow linked" data-open="wt-hours"/)
  noMatch(r.linear.slice(r.linear.indexOf('BOU-4179')), /data-lsend="BOU-4179"/)
  assert.deepEqual(shownIds(r.linear), ['BOU-1', 'BOU-4179'])
  assert.match(r.main, /<span class="t">Planner staff-hour totals<\/span><span class="r"><span class="idchip"[^>]*>.*?BOU-4179<\/span>/)
  // Without Linear data no team is known, so a branch links nothing.
  noMatch(render(s, emptyUi()).main, /idchip/)
})

test('display: a Display button left of the switch, with a dot once anything differs from the default; none while folded', () => {
  const d = linearData([lin('BOU-1')])
  const plain = render(snap, emptyUi(), d).linear
  assert.match(plain, /data-ldisplay[^>]*aria-label="Display options"[^>]*>.*?<\/button><span class="seg"/)
  noMatch(plain, /class="dot"/)
  const changed = render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, sort: 'updated' } }), d).linear
  assert.match(changed, /aria-label="Display options \(changed\)"[^>]*>.*?<span class="dot"><\/span><\/button>/)
  noMatch(render(snap, linearUi({ linearFolded: true }), d).linear, /data-ldisplay/)
})

test('groups are sub-headers with a glyph, name and count; a folded group hides its rows; Backlog folds away at the end', () => {
  const d = linearData([
    lin('BOU-1', { state: { name: 'In Progress', type: 'started', color: '' } }),
    lin('BOU-2'), lin('BOU-3'),
    lin('BOU-4', { state: { name: 'Backlog', type: 'backlog', color: '' } })
  ])
  const html = render(snap, emptyUi(), d).linear
  assert.match(html, /data-lgroup="status:In Progress" aria-expanded="true">.*?<span class="lic"[^>]*>.*?<span class="gl">In Progress<\/span><span class="gc">1<\/span>/)
  assert.match(html, /data-lgroup="status:Todo" aria-expanded="true">.*?<span class="gc">2<\/span>/)
  assert.match(html, /data-lmore="linear-hidden:backlog" aria-expanded="false">.*1 in Backlog<\/button>/)
  assert.deepEqual(shownIds(html), ['BOU-1', 'BOU-3', 'BOU-2'])
  const folded = render(snap, linearUi({ linearGroupFolds: new Set(['status:Todo']) }), d).linear
  assert.match(folded, /data-lgroup="status:Todo" aria-expanded="false">/)
  assert.deepEqual(shownIds(folded), ['BOU-1'])
  const flat = render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, group: 'none' } }), d).linear
  noMatch(flat, /data-lgroup/)
  assert.deepEqual(shownIds(flat), ['BOU-1', 'BOU-3', 'BOU-2'])
})

test('grouped by project: a color dot per project, "No project" last; a project filter shows one chip that clears it', () => {
  const d = linearData([lin('BOU-1', { project: 'Shift <Scheduling>', projectColor: '#26b5ce' }), lin('BOU-2', { project: 'Shift <Scheduling>', projectColor: '#26b5ce' }), lin('BOU-3'), lin('BOU-4', { project: 'ISO', projectColor: 'red;}' })])
  const byProject = render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, group: 'project' } }), d).linear
  assert.deepEqual([...byProject.matchAll(/<span class="gl">([^<]*)<\/span>/g)].map((m) => m[1]), ['Shift &lt;Scheduling&gt;', 'ISO', 'No project'])
  assert.match(byProject, /<i class="pdot" style="background:#26b5ce"/)
  noMatch(byProject, /red;\}/)
  const one = render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, projects: ['Shift <Scheduling>'] } }), d).linear
  assert.match(one, /<div class="pchips"><button class="pchip" data-lprojects-clear[^>]*><i class="pdot" style="background:#26b5ce"[^>]*><\/i>Shift &lt;Scheduling&gt;<svg/)
  assert.deepEqual(shownIds(one).sort(), ['BOU-1', 'BOU-2'])
  assert.match(one, /Mine 2</)
  const two = render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, projects: ['ISO', ''] } }), d).linear
  assert.match(two, /data-lprojects-clear[^>]*>2 projects<svg/)
  assert.match(render(snap, linearUi({ linearDisplay: { ...DEFAULT_DISPLAY, projects: ['Gone'] } }), d).linear, /Nothing open in these projects/)
})

test('a Linear row keeps its height when hovered: rows are a fixed height, and the Send pill and right side fit in them', () => {
  const css = readFileSync(new URL('./panel/panel.css', import.meta.url).pathname, 'utf8')
  const px = (selector: string, prop: string) => {
    const rule = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    const m = new RegExp(`(?:^|;)\\s*${prop}:\\s*([\\d.]+)px`).exec(rule)
    return m ? Number(m[1]) : NaN
  }
  const row = px('.lrow', 'height'), line = px('.lrow .r', 'height'), pill = px(':is(.lrow, .gline) .send', 'height') // the Send pill, shared with the goal rows' Jump → and Assign →
  assert.ok(row > 0, '.lrow has a fixed height')
  assert.ok(line > 0 && pill > 0 && pill <= line, `the pill (${pill}px) fits the right side's line (${line}px)`)
  // .item pads a row 5px above and below.
  assert.ok(line + 10 <= row, `the line (${line}px) fits the row (${row}px)`)
})

test("IDs share their neighbours' baseline whatever the monospace font: the chip with the PR, project and age, a Linear row's ID with its title", () => {
  const css = readFileSync(new URL('./panel/panel.css', import.meta.url).pathname, 'utf8')
  assert.match(css, /\n\.r > :is\(\.idchip, \.pr, \.soft, \.age\) \{ align-self: baseline; \}/)
  assert.match(css, /\n\.lrow > :is\(\.lid, \.t\) \{ align-self: baseline; \}/)
  // The chip's baseline is its text's: one line box as tall as the chip, not a flex box centering it.
  const chip = /\n\.idchip \{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.match(chip, /display: inline-block;/)
  assert.match(chip, /height: 17px;[\s\S]*font: 10\.5px\/17px /)
})

test("a framed ask shows its Reply under it, small; Orca's own question does not", () => {
  const framed = summary({ glance: 'Which documents get this rule?', reply: 'A or B', source: 'frame', needs: { type: 'decision', ask: 'Which documents get this rule?', options: ['A. All documents', 'B. Short ones'] } })
  const brief = (a: AgentInfo) => { const p = page({ ...snap, rows: [row('w', 'shop', [a])] }, emptyUi()); return p.slice(p.indexOf('class="brief"')) }
  assert.match(brief(agent('p-f', 'Split lessons', 'done', { summary: framed })), /<span>Which documents get this rule\?<\/span><span class="reply">Reply: A or B<\/span><\/div>/)
  noMatch(brief(agent('p-f', 'Split lessons', 'done', { summary: { ...framed, reply: undefined } })), /class="reply"/, 'no Reply line, none shown')
  noMatch(brief(agent('p-f', 'Split lessons', 'waiting', { summary: framed, question: 'Allow the edit?' })), /class="reply"/, "Orca's question is another ask")
  noMatch(brief(agent('p-f', 'Split lessons', 'done', { summary: { ...framed, reply: 'look at /Users/me/x/y' } })), /class="reply"/, 'a path is never shown')
})

test('Up next labels an ask in plain words: the frame\'s status line, else the kind; never the kind\'s name', () => {
  const brief = (a: AgentInfo) => { const p = page({ ...snap, rows: [row('w', 'shop', [a])] }, emptyUi()); return p.slice(p.indexOf('class="brief"')) }
  const framed = summary({ glance: 'Where are the 2 source PDFs?', status: 'Needs 2 files from you', source: 'frame', needs: { type: 'info', ask: 'where are the 2 source PDFs?', options: [] } })
  assert.match(brief(agent('p-f', 'Split lessons', 'done', { summary: framed })), /<span class="kicker">Needs 2 files from you<\/span>/)
  const words: [AgentSummary['needs']['type'], string][] = [['decision', 'Needs your pick'], ['approval', 'Needs your yes'], ['review', 'Needs your review'], ['info', 'Needs info from you'], ['action', 'Needs you to act']]
  for (const [type, label] of words) {
    const html = brief(agent('p-h', 'Work', 'done', { summary: summary({ glance: 'Go?', source: 'summarizer', needs: { type, ask: 'Go?', options: [] } }) }))
    assert.match(html, new RegExp(`<span class="kicker">${label}</span>`), type)
    noMatch(html, /Asks ·|decision|approval/, `no kind name for ${type}`)
  }
})

test('a later ask comes after every ask that stops work, even from a working agent', async () => {
  const { upNextOrder } = await import('./view.ts')
  const later = (title: string) => summary({ glance: title, status: 'Working · needs 2 files later', source: 'frame', priority: 'P0', needs: { type: 'info', ask: title, options: [], blocking: false } })
  const rows = [
    row('w-later', 'shop', [agent('p-later', 'Plan eval', 'working', { summary: later('Where are the PDFs?') })], { priority: 'P0' }),
    row('w-done-later', 'shop', [agent('p-done-later', 'Plan eval 2', 'done', { summary: later('Where is the key?') })], { priority: 'P1' }),
    row('w-pick', 'blog', [agent('p-pick', 'Headline', 'done', { summary: asks('Pick a headline', 'P2') })], { priority: 'P2' }),
    row('w-yes', 'shop', [agent('p-yes', 'Merge', 'done', { summary: asks('Merge accounts?') })], { priority: 'P1' }),
    row('w-busy', 'shop', [agent('p-busy', 'Busy', 'working', { summary: asks('Stale ask?') })], { priority: 'P0' })
  ]
  const order = upNextOrder({ rows, coordinators: [] }).map((p) => p.a.paneKey)
  assert.deepEqual(order, ['p-yes', 'p-pick', 'p-later', 'p-done-later'], 'blocking by urgency first, then later asks; a working agent\'s blocking ask is stale')
  const html = page({ ...snap, rows }, emptyUi())
  const upnext = html.slice(html.indexOf('class="upnext"'))
  assert.ok(upnext.indexOf('Merge') < upnext.indexOf('Plan eval'), 'the P0 later ask still comes after the P1 blocking one')
  assert.match(upnext, /Up next · 4/)
})

test('Up next folds to its header like Bots and Linear: open by default, the count stays, empty stays hidden', () => {
  const open = render(snap, emptyUi()).attention
  assert.match(open, /data-ufold aria-expanded="true"/, 'open by default')
  assert.match(open, /<span>Up next · 2<\/span>/)
  assert.match(open, /class="group"/)
  assert.match(open, /data-brief=/)

  const folded = render(snap, { ...emptyUi(), upNextFolded: true }).attention
  assert.match(folded, /data-ufold aria-expanded="false"/)
  assert.match(folded, /<span>Up next · 2<\/span>/, 'the count stays while folded')
  noMatch(folded, /data-brief=|class="group"|Jump to session/, 'folded shows only the header')

  const none = { ...snap, rows: snap.rows.filter((r) => !r.agents.some((a) => a.summary?.needs.type === 'decision')) }
  assert.equal(render(none, { ...emptyUi(), upNextFolded: true }).attention, '', 'nothing to do: no section, folded or not')
})

test("Up next's fold is kept in plugin storage like Bots': read back on open, written on a click, open without one", () => {
  const app = readFileSync(new URL('./panel/app.ts', import.meta.url).pathname, 'utf8')
  assert.match(app, /orca\.storage\.get\(UP_NEXT_UI_KEY\)[\s\S]*?ui\.upNextFolded = \(stored as \{ folded\?: unknown \} \| null\)\?\.folded === true/, 'only a saved true folds it')
  assert.match(app, /closest\('\[data-ufold\]'\)[\s\S]*?ui\.upNextFolded = !ui\.upNextFolded[\s\S]*?orca\.storage\.set\(UP_NEXT_UI_KEY, \{ folded: ui\.upNextFolded \}\)/)
  assert.match(app, /attentionEl\.classList\.toggle\('folded', ui\.upNextFolded\)/)
  assert.equal(emptyUi().upNextFolded, false)
})

test("a row's Linear label opens the issue, like its PR chip: in a row, a coordinator-folder row, never as a dead link", async () => {
  const { externalLink } = await import('./panel/links.ts')
  const { idChip } = await import('./view.ts')
  const linear = (issues: Partial<LinearIssue>[]): LinearData => ({ at: 1, me: null, teams: ['BOU'], cycles: [], sent: {}, lastSent: {}, issues: issues.map((i) => ({ state: { name: 'In Progress', type: 'started', color: '#f2c94c' }, project: null, projectColor: '', assignee: null, priority: 0, cycle: null, updatedAt: 0, ...i }) as LinearIssue) })
  const day = { id: 'BOU-4242', title: 'Day view part ranges', url: 'https://linear.app/acme/issue/BOU-4242/day-view-part-ranges', team: 'BOU' }
  const rows = [
    row('wt-day', 'mono', [agent('p-day', 'Day view part ranges', 'working', { coordinator: 'alpha' })], { linearIssue: 'BOU-4242', pr: { number: 6290, url: 'https://github.com/o/r/pull/6290', state: 'open', checks: null } }),
    row('folder:alpha', 'alpha', [agent('p-f', 'Leave request limit', 'done', { coordinator: 'alpha' })], { branch: null, folderOf: 'alpha', linearIssue: 'BOU-4243' })
  ]
  const s: Snapshot = { ...snap, rows }
  const { main } = render(s, emptyUi(), linear([day, { id: 'BOU-1', title: 'Other', url: 'https://linear.app/acme/issue/BOU-1/other', team: 'BOU' }]))
  assert.match(main, /<span class="idchip" role="link" data-url="https:\/\/linear\.app\/acme\/issue\/BOU-4242\/day-view-part-ranges" data-tip="BOU-4242 · Day view part ranges" aria-label="Open BOU-4242 in Linear">/, "the issue's own page, its title in the tooltip")
  assert.match(main, /<span class="idchip" role="link" data-url="https:\/\/linear\.app\/acme\/issue\/BOU-4243" data-tip="Open BOU-4243 in Linear"/, 'an issue the data does not list: its page on the same workspace')
  assert.match(main, /data-pr="https:\/\/github\.com\/o\/r\/pull\/6290"/, 'the PR chip beside it is unchanged')
  const plain = render(s, emptyUi(), linear([])).main
  assert.match(plain, /<span class="idchip"><svg/, 'no workspace known: plain text')
  noMatch(plain, /data-url=/, 'not a dead link')
  assert.equal(idChip('BOU-9', { url: 'https://linear.app/a/issue/BOU-9', title: 'a "b" <c>' }).includes('data-tip="BOU-9 · a &quot;b&quot; &lt;c&gt;"'), true, 'the title is escaped')

  // A click inside the label (its icon or text) names the issue's page; the panel opens it and stops,
  // so the row's own click, focusing its session, does not run.
  const chip = { dataset: { url: 'https://linear.app/acme/issue/BOU-4242' } }
  const rowEl = { dataset: { open: 'wt-day', terminal: 'term_1' } }
  const inside = (found: Record<string, { dataset: Record<string, string> }>) => ({ closest: (sel: string) => found[sel] ?? null })
  assert.equal(externalLink(inside({ '[data-pr],[data-url]': chip })), 'https://linear.app/acme/issue/BOU-4242')
  assert.equal(externalLink(inside({ '[data-pr],[data-url]': { dataset: { pr: 'https://github.com/o/r/pull/6290' } } })), 'https://github.com/o/r/pull/6290')
  assert.equal(externalLink(inside({ '[data-open]': rowEl })), null, 'the rest of the row still opens the session')
  const app = readFileSync(new URL('./panel/app.ts', import.meta.url).pathname, 'utf8')
  const handler = app.slice(app.indexOf('const url = externalLink(event.target as Element)'))
  assert.ok(app.includes('const url = externalLink(event.target as Element)'), 'the click handler asks first')
  assert.match(handler, /^const url = externalLink\(event\.target as Element\)\n  if \(url\) \{\n    void orca\.shell\?\.openExternal\(url\)\n    return\n  \}\n  const el = \(event\.target as Element\)\.closest<HTMLElement>\('\[data-open\]/, 'opens the page, then returns before the row lookup')
})

test('Up next and search show no Linear label, so they have nothing to open', () => {
  const linear: LinearData = { at: 1, me: null, teams: ['BOU'], cycles: [], sent: {}, lastSent: {}, issues: [{ id: 'BOU-4242', title: 'Day', url: 'https://linear.app/acme/issue/BOU-4242', team: 'BOU', state: { name: 'In Progress', type: 'started', color: '#f2c94c' }, project: null, projectColor: '', assignee: null, priority: 0, cycle: null, updatedAt: 0 }] }
  const s: Snapshot = { ...snap, rows: [row('wt-day', 'mono', [agent('p-day', 'Day view part ranges', 'done', { coordinator: 'alpha', summary: asks('Which ranges?') })], { linearIssue: 'BOU-4242' })] }
  const { attention } = render(s, emptyUi(), linear)
  assert.match(attention, /Up next · 1/)
  noMatch(attention, /idchip/)
  noMatch(render(s, { ...emptyUi(), query: 'day view' }, linear).main, /idchip/)
})

test('a coordinator Orca lists twice (stale pane beside its live pane) sorts with the awake ones', async () => {
  const { fromPs, foldCoordinatorFolders } = await import('./worker.ts')
  const { assignCoordinators } = await import('./coordinators.ts')
  const DIR = '/fixture/coordinators/flow', WS = 'ws::flow', MAIN = 'main-conversation'
  const rows = fromPs([
    { worktreeId: WS, path: DIR, displayName: 'flow', repo: 'flow', liveTerminalCount: 1, agents: [
      { paneKey: 'stale:pane', orcaSessionId: MAIN, agentType: 'codex', state: 'done', conversationName: 'Old pane' },
      { paneKey: 'live:pane', orcaSessionId: MAIN, agentType: 'codex', state: 'working', hasLivePty: true, conversationName: 'Flow' }
    ] },
    { worktreeId: 'wt::mine', path: '/fixture/mine', displayName: 'mine', repo: 'shop', liveTerminalCount: 1, agents: [
      { paneKey: 'mine:1', orcaSessionId: 'mine', agentType: 'claude', state: 'working', hasLivePty: true, conversationName: 'My chat' }
    ] }
  ], { cards: {}, summaries: {} }, new Map([[DIR, WS]]))
  const id = JSON.stringify([WS, 'session', MAIN])
  const sessions = { version: 1 as const, current: id, members: [{ id, workspaceId: WS, workspacePath: DIR, orcaSession: MAIN, agentType: 'codex', title: 'Flow', paneKey: 'live:pane',
    bindings: [{ terminal: 'term_stale', paneKey: 'stale:pane', orcaSession: MAIN }, { terminal: 'term_live', paneKey: 'live:pane', orcaSession: MAIN }], terminals: ['term_stale', 'term_live'] }] }
  const asleep = { key: 'asleep', name: 'asleep', repos: [], workspaceId: null, dir: '/fixture/coordinators/asleep', about: '', sessions: { version: 1 as const, current: null, members: [] } }
  const flow = { key: 'flow', name: 'flow', repos: [], workspaceId: null, dir: DIR, about: '', sessions }
  const lineage = { paneOf: new Map([['term_live', 'live:pane']]), dispatcherOf: new Map<string, string>(), dispatchOf: new Map<string, 'open' | 'settled'>() }
  const all = assignCoordinators(rows, [asleep, flow], lineage)
  const coordinators = [{ ...asleep }, { ...flow }] as Snapshot['coordinators']
  const visible = foldCoordinatorFolders(all, coordinators, [asleep.dir, DIR])
  assert.equal(coordinators[1].session?.paneKey, 'live:pane', 'reconciled to the live pane')
  const s: Snapshot = { rows: visible, coordinators, source: 'cli', capacity: null }
  assert.deepEqual(coordinatorOrder(s).map((c) => c.key), ['flow', 'asleep'], 'listed after a sleeping one, shown above it')
  const { main } = render(s, emptyUi())
  const flowRow = main.slice(main.indexOf('data-menu="coordinator:flow"'), main.indexOf('</section>', main.indexOf('data-menu="coordinator:flow"')))
  assert.ok(main.indexOf('data-menu="coordinator:flow"') < main.indexOf('data-menu="coordinator:asleep"'), 'shown above the sleeping one')
  noMatch(flowRow, /Sleeping|Not started/, 'its row shows its live status')
})

test('an agent’s model is a badge between its avatar and title: the provider mark and the name, in the state its source says, no tooltip', () => {
  const route = 'Claude Sonnet · medium — standard task'
  const html = (model: any, extra: object = {}) => page({ ...snap, rows: [row('w', 'shop', [agent('p-w', 'Rename flag', 'working', { route, ...(model ? { model } : {}), ...extra })])] }, emptyUi())
  const seen = html({ name: 'Sonnet 5.5', effort: 'medium', source: 'seen' })
  assert.match(seen, /<span class="mbadge" aria-label="Claude · Sonnet 5\.5"><svg[\s\S]*?<\/svg><span class="mn">Sonnet 5\.5<\/span><\/span><span class="t">Rename flag<\/span>/, 'seen: the mark and the name, not pending, before the title')
  noMatch(seen, /<span class="mbadge[^"]*"[^>]*data-tip=/, 'the badge has no tooltip')
  const right = seen.slice(seen.indexOf('<span class="t">Rename flag'), seen.indexOf('</button>', seen.indexOf('<span class="t">Rename flag')))
  noMatch(right, /Sonnet 5\.5/, 'the right side no longer shows the model')
  assert.match(seen, /<span class="r"><span class="soft">shop<\/span>/, 'the right side keeps the repo and age')
  assert.match(seen, /data-tip="Working"/, 'the status tooltip still says Working')
  const asked = html({ name: 'Sonnet', source: 'asked' })
  assert.match(asked, /<span class="mbadge pending" aria-label="Claude · Sonnet"><svg[\s\S]*?<\/svg><span class="mn">Sonnet<\/span><\/span>/, 'asked: pending, the mark and the name')
  const dflt = html({ name: 'default', source: 'default', provider: 'Claude' }, { route: null })
  assert.match(dflt, /<span class="mbadge pending" aria-label="Claude · default"><svg[\s\S]*?<\/svg><span class="mn">default<\/span><\/span>/, 'default: pending, the mark and the name')
  noMatch(html(null, { route: null }), /mbadge|class="mn"/, 'nothing known: no badge, and the provider mark stays as before (not mixed: none)')
  assert.match(html(null), /data-tip="Working"/)
})

test('lead, worker and coordinator rows: the badge carries the provider mark even when providers are not mixed; the coordinator chip has no mark and its picker still renders', () => {
  const m = (name: string) => ({ name, source: 'seen' as const })
  const lead = agent('p-l', 'Lead title', 'working', { model: m('Opus 5.5') })
  const worker = agent('p-k', 'Worker title', 'working', { agentType: 'codex', leadPane: 'p-l', model: m('GPT-5.6 Sol') })
  const coordSnap: Snapshot = { ...snap, handoverProviders: ['claude', 'codex'], coordinators: [{ ...snap.coordinators[0], session: agent('p-c', 'Coordinator', 'done', { model: m('Opus 5.5') }), sessions: { version: 1, current: 'm1', members: [{ id: 'm1', agentType: 'claude' }] } as any }] }
  const out = page({ ...coordSnap, rows: [row('feat', 'shop', [lead, worker], { pr: { number: 7, url: 'u', state: 'open', checks: null } })] }, emptyUi())
  assert.match(out, /<span class="mbadge" aria-label="Claude · Opus 5\.5"><svg[\s\S]*?<\/svg><span class="mn">Opus 5\.5<\/span><\/span><span class="t">Lead title<\/span><span class="r"><span class="pr[^>]*>#7<\/span><span class="soft">shop<\/span><span class="age">/, 'the lead: badge before the title; its right side keeps PR, repo and age')
  assert.match(out, /<span class="mbadge" aria-label="Codex · GPT-5\.6 Sol"><svg[\s\S]*?<\/svg><span class="mn">GPT-5\.6 Sol<\/span><\/span><span class="t">Worker title<\/span><span class="r"><\/span>/, 'a worker: its own provider’s mark, and an empty right side')
  assert.match(out, /<span class="mbadge model-only"><span class="mn">Opus 5\.5<\/span><\/span>/, 'the coordinator chip: the model name alone')
  noMatch(out.slice(out.indexOf('class="mbadge model-only"') - 40, out.indexOf('class="mbadge model-only"') + 80), /<svg/, 'the coordinator chip has no mark')
  assert.match(out, /<button class="session-trigger" data-handover="alpha"/, 'the coordinator’s handover picker still renders')
  noMatch(out, /<span class="mbadge[^"]*"[^>]*data-tip=/, 'no badge has a tooltip, on any row')
})

test('the sidebar warns "Summaries failing" while the writer fails, and not otherwise', () => {
  const base: Snapshot = { rows: [], source: 'cli', capacity: null, coordinators: [] }
  assert.ok(!/Summaries failing/.test(render(base, emptyUi()).main))
  assert.ok(!/Summaries failing/.test(render({ ...base, summaryFailure: null }, emptyUi()).main))
  const html = render({ ...base, summaryFailure: { provider: 'haiku', reason: 'AWS credentials expired — run aws sso login' } }, emptyUi()).main
  assert.ok(html.includes('Summaries failing: AWS credentials expired — run aws sso login'))
  assert.ok(/class="sumfail" role="status"/.test(html))
  const escaped = render({ ...base, summaryFailure: { provider: 'haiku', reason: '<b>x</b>' } }, emptyUi()).main
  assert.ok(escaped.includes('&lt;b&gt;x&lt;/b&gt;') && !escaped.includes('<b>x</b>'))
})

test('the summaries notice shows the full reason, wrapping instead of truncating, with the detail as its tooltip', () => {
  const base: Snapshot = { rows: [], source: 'cli', capacity: null, coordinators: [] }
  const reason = 'Claude (Haiku) not logged in; fallback Codex Luna unavailable'
  const html = render({ ...base, summaryFailure: { provider: 'haiku', reason, detail: 'haiku: auth; check the provider login in Orca' } }, emptyUi()).main
  assert.ok(html.includes(`<span class="sumtext">Summaries failing: ${reason}</span>`))
  assert.ok(!/class="t"/.test(html.slice(0, html.indexOf('</div>'))), 'not the ellipsis-truncated .t text')
  assert.ok(/data-tip="haiku: auth; check the provider login in Orca/.test(html))
  const css = readFileSync(new URL('./panel/panel.css', import.meta.url).pathname, 'utf8')
  const rule = css.match(/\.sumfail \.sumtext \{[^}]*\}/)?.[0] ?? ''
  assert.ok(/white-space: normal/.test(rule) && !/text-overflow: ellipsis/.test(rule), 'the notice wraps')
})

// ---------- paired hosts (row.host, snapshot.hosts) ----------

const NOW = Date.parse('2026-11-28T12:00:00Z')
const MIN = 60_000
const caca = (over: Partial<HostView> = {}): HostView => ({ id: 'runtime:env-caca', name: 'caca', kind: 'paired', state: 'reachable', stale: false, checkedAt: NOW - 20_000, seenAt: NOW - 20_000, version: '1.4.232', reason: null,
  memory: { totalGB: 15.5, availableGB: 10.6, at: NOW }, agents: ['claude', 'codex'], remoteWorkers: true, nextCheckAt: NOW + 40_000, limits: ['keep-open', 'auto-release', 'direct mail'], ...over })
const thisMac: HostView = { id: 'local', name: 'This Mac', kind: 'local', state: 'reachable', stale: false, checkedAt: NOW, seenAt: NOW, version: '1.4.263', reason: null, memory: { totalGB: 16, availableGB: 7.5, at: NOW }, agents: ['claude', 'codex', 'cursor'], remoteWorkers: null }
const onCaca = (h: HostView) => ({ id: h.id, name: h.name, stale: h.stale, seenAt: h.seenAt })
/** A lead on this Mac with a worker it started on caca, and a chat of yours on caca. */
const hosted = (h: HostView, extra: Partial<Snapshot> = {}): Snapshot => ({
  ...snap,
  hosts: [thisMac, h],
  rows: [
    ...snap.rows,
    row('remote:runtime:env-caca|repo1::/home/c/mono', 'mono', [agent('runtime:env-caca|t:e2e', "Run mono's full e2e suite", 'working', { coordinator: 'alpha', leadPane: 'p-coord', live: true })], { host: onCaca(h), lastActivityAt: NOW - 2 * MIN }),
    row('remote:runtime:env-caca|repo1::/home/c/reputation', 'reputation', [agent('runtime:env-caca|t:rep', 'cyucelen/reputation', 'done', { live: true })], { host: onCaca(h), lastActivityAt: NOW - 39 * 24 * 60 * MIN })
  ],
  ...extra
})
const ui = (over: Partial<UiState> = {}): UiState => ({ ...emptyUi(), now: NOW, ...over })
const lineOf = (html: string, pane: string) => { const at = html.indexOf(`data-menu="agent:${pane}"`); return html.slice(html.lastIndexOf('<', at), html.indexOf('</button>', at)) }

test('no paired host: the panel is exactly as before (no chip, no card), even with the Hosts card asked open', () => {
  const before = render(snap, ui())
  assert.deepEqual(render({ ...snap, hosts: undefined }, ui({ hostsOpen: true })), before)
  assert.deepEqual(render({ ...snap, hosts: [thisMac] }, ui({ hostsOpen: true })), before)
  noMatch(before.cockpit, /hostchip|data-hosts/)
  assert.equal(before.copen, '')
  assert.equal(localView(snap), snap)
})

test('caca reachable: one chip with its free RAM; its rows carry a caca label beside the project, its worker nests under the local lead', () => {
  const s = hosted(caca())
  const r = render(s, ui())
  assert.match(r.cockpit, /<button class="hostchip reachable" data-hosts aria-expanded="false" data-tip="caca: 10.6 of 15.5 GB free"><i class="hdot reachable" aria-hidden="true"><\/i><span class="hname">caca<\/span><span class="hwhat">10.6 GB<\/span><\/button><span class="spacer">/)
  const worker = lineOf(r.main, 'runtime:env-caca|t:e2e')
  assert.match(worker, /data-depth="1"/, 'nested under its lead')
  assert.ok(r.main.indexOf('agent:p-coord') < r.main.indexOf('agent:runtime:env-caca|t:e2e'))
  assert.match(worker, /<span class="hostlbl">caca<\/span><span class="soft">mono<\/span><span class="age">2m<\/span>/)
  assert.match(worker, /aria-disabled="true" data-tip="caca&#39;s worktrees open from Orca&#39;s own sidebar, under their project with a caca label"/)
  noMatch(worker, /data-open=|disabled data-tip/)
  assert.match(lineOf(r.main, 'runtime:env-caca|t:rep'), /<span class="hostlbl">caca<\/span><span class="soft">reputation<\/span><span class="age">39d<\/span>/)
  for (const pane of ['runtime:env-caca|t:e2e', 'runtime:env-caca|t:rep']) noMatch(lineOf(r.main, pane), /Asleep|Sleeping|data-remove=/)
})

test('the Hosts card: This Mac and caca with state, free RAM, version, agents, worktrees, takes workers, room and older-Orca limits', () => {
  const s = hosted(caca())
  const r = render(s, ui({ hostsOpen: true }))
  assert.match(r.cockpit, /aria-expanded="true"/)
  const card = r.copen
  assert.match(card, /<span class="label">Hosts<\/span><span class="hright">checked 20 s ago<\/span>/)
  assert.ok(card.indexOf('This Mac') < card.indexOf('>caca<'), 'This Mac first with one paired host')
  assert.match(card, /This Mac<\/span><span class="hv">7.5 of 16 GB free<\/span>/)
  assert.match(card, /Orca 1.4.263 · Claude, Codex, Cursor · 6 worktrees/)
  assert.match(card, /caca<\/span><span class="hv">10.6 of 15.5 GB free<\/span>/)
  assert.match(card, /Orca 1.4.232 · Claude, Codex · 2 worktrees · takes workers/)
  // Room from caca's memory by the capacity formula: (10.6 − 2 GB margin) / 0.5 GB per agent.
  assert.equal(roomFor(caca(), snap.capacity), 17)
  assert.match(card, /<span class="hnote">Room for 17 more agents<\/span><span class="hnote warn">Older Orca: no keep-open, auto-release or direct mail<\/span>/)
  assert.match(card, /To start work there, tell a coordinator: "do it on caca". Flow never moves work to another host by itself./)
  // A newer host lists every capability: no amber note; a full one has no room.
  const newer = hostsCard(hosted(caca({ limits: [], memory: { totalGB: 16, availableGB: 1.5, at: NOW } })), ui())
  noMatch(newer, /Older Orca/)
  assert.match(newer, /No room for another agent/)
})

test('caca unavailable: a dashed chip, its rows kept dimmed with "seen 12m ago", the card says when, how much RAM then, why and the next check', () => {
  const down = caca({ state: 'unavailable', stale: true, seenAt: NOW - 12 * MIN, checkedAt: NOW - MIN, reason: 'Orca could not connect: connection refused', nextCheckAt: NOW + 2 * MIN })
  const r = render(hosted(down), ui({ hostsOpen: true }))
  assert.match(r.cockpit, /<button class="hostchip unavailable" data-hosts aria-expanded="true" data-tip="caca is unavailable: Orca could not connect: connection refused"><i class="hdot unavailable" aria-hidden="true"><\/i><span class="hname">caca<\/span><span class="hwhat">unavailable<\/span><\/button>/)
  for (const pane of ['runtime:env-caca|t:e2e', 'runtime:env-caca|t:rep']) {
    const line = lineOf(r.main, pane)
    assert.match(line, /class="item[^"]* remote stale"/)
    assert.match(line, /<span class="hostlbl stale">caca<\/span><span class="soft">[a-z]+<\/span><span class="age seen">seen 12m ago<\/span>/)
    noMatch(line, /Asleep|Sleeping|data-remove=/)
  }
  assert.match(r.copen, /caca<\/span><span class="hv down">unavailable<\/span>/)
  assert.match(r.copen, /Last seen 12m ago with 10.6 of 15.5 GB free. Orca could not connect: connection refused. Next check in 2m./)
  assert.match(r.copen, /New work cannot start there until it is back. 2 worktrees kept as last seen./)
  noMatch(r.copen, /do it on caca/, 'no host to start work on')
})

test('caca checking (not probed yet this session): a grey dot and "checking…" in the chip and the card', () => {
  const checking = caca({ state: 'checking', stale: true, checkedAt: null, nextCheckAt: null, seenAt: NOW - 3 * 60 * MIN })
  const r = render(hosted(checking), ui({ hostsOpen: true }))
  assert.match(r.cockpit, /<i class="hdot checking" aria-hidden="true"><\/i><span class="hname">caca<\/span><span class="hwhat">checking…<\/span>/)
  assert.match(r.copen, /<span class="hright">checking…<\/span>/)
  assert.match(r.copen, /caca<\/span><span class="hv">checking…<\/span>/)
  assert.match(r.copen, /Last seen 3h ago with 10.6 of 15.5 GB free; first check of this session pending. 2 worktrees kept as last seen./)
})

test('several hosts: one chip "N hosts · K down"; the card lists every host by free RAM, This Mac included', () => {
  const box = caca({ id: 'runtime:box', name: 'build-box', memory: { totalGB: 64, availableGB: 48.2, at: NOW }, version: '1.4.263', limits: [] })
  const old = caca({ id: 'runtime:old', name: 'old-laptop', state: 'unavailable', stale: true, seenAt: NOW - 2 * 24 * 60 * MIN, reason: 'timed out', memory: { totalGB: 8, availableGB: 6, at: NOW } })
  const s = { ...hosted(caca()), hosts: [thisMac, caca(), box, old] }
  const r = render(s, ui({ hostsOpen: true }))
  assert.match(r.cockpit, /<button class="hostchip several unavailable" data-hosts aria-expanded="true" data-tip="3 paired hosts, 1 unavailable"><i class="hdot unavailable" aria-hidden="true"><\/i><span class="hname">3 hosts<\/span><span class="hwhat down">· 1 down<\/span><\/button>/)
  assert.equal((r.cockpit.match(/data-hosts/g) ?? []).length, 1)
  assert.match(r.copen, /<span class="hright">most free RAM first<\/span>/)
  const order = [...r.copen.matchAll(/<span class="hn">([^<]+)<\/span>/g)].map((m) => m[1])
  assert.deepEqual(order, ['build-box', 'caca', 'This Mac', 'old-laptop'])
  assert.match(r.copen, /Last seen 2d ago with 6 of 8 GB free. Timed out. Next check in 1m./)
  assert.match(r.copen, /"do it on build-box"/, 'the host with the most room is the one named')
  // All up: a green dot, no "down".
  const up = hostChip({ hosts: [thisMac, caca(), box] }, {})
  assert.match(up, /hostchip several reachable[\s\S]*hdot reachable[\s\S]*3 hosts|2 hosts/)
  noMatch(up, /down/)
})

test("a caca agent that asks lands in Up next with its host label and summary; its button says where it opens and opens nothing", () => {
  const s = hosted(caca())
  s.rows.push(row('remote:runtime:env-caca|repo1::/home/c/ask', 'reputation', [agent('runtime:env-caca|t:ask', 'cyucelen/reputation', 'done', { summary: asks('Allow npm install for reputation?', 'P1') })], { host: onCaca(caca()), priority: 'P1', lastActivityAt: NOW }))
  assert.ok(askingRows(s).some((r) => r.host), 'counted in the queue like a local ask')
  const first = { ...ui(), opened: new Set([askKey(s.rows.at(-1)!, s.rows.at(-1)!.agents[0])]) }
  const up = render(s, first).attention
  const at = up.indexOf('data-menu="agent:runtime:env-caca|t:ask"')
  const item = up.slice(at, up.indexOf('</div></div>', at))
  assert.match(item, /<span class="hostlbl">caca<\/span>/)
  assert.match(item, /Allow npm install for reputation\?/)
  assert.match(item, /<button class="jump" aria-disabled="true" data-remote-jump data-tip="[^"]+">Open in Orca's sidebar, under caca<\/button>/)
  noMatch(item, /data-open=|Jump to session/)
  // The chat shortcuts still skip it (a key press never lands on something it cannot open).
  assert.ok(chatTargets(s).every((t) => !('workspaceId' in t) || !t.workspaceId.startsWith('remote:')))
})

test('remote rows never offer remove, never count as finished cleanup, and age by their own host\'s activity', () => {
  const host = onCaca(caca())
  const lead = agent('runtime:env-caca|tab1:leaf1', 'Onboarding', 'done', { coordinator: 'alpha', dispatch: 'settled', summary: summary({ role: 'lead' }) })
  const finished = agent('runtime:env-caca|tab1:leaf3', 'Done', 'done', { terminal: 'term-x' })
  const remote = [row('remote:runtime:env-caca|repo1::/w/ob', 'shop', [lead], { host, lastActivityAt: NOW - 5 * MIN }), row('remote:runtime:env-caca|repo1::/w/fin', 'blog', [finished], { host, liveTerminals: 1 })]
  const both: Snapshot = { ...snap, hosts: [thisMac, caca()], rows: [...snap.rows, ...remote] }
  assert.deepEqual(finishedAgents(both.rows).map((a) => a.paneKey), finishedAgents(snap.rows).map((a) => a.paneKey))
  assert.deepEqual(chatTargets(both), chatTargets(snap))
  const html = render(both, ui()).main
  noMatch(html, /data-remove=/)
  assert.match(lineOf(html, 'runtime:env-caca|tab1:leaf1'), /<span class="age">5m<\/span>/)
  // The same lead on this machine does offer remove.
  assert.match(render({ ...snap, rows: [row('ob', 'shop', [{ ...lead, paneKey: 'p-ob', terminal: 'term-1' }])] }, emptyUi()).main, /data-remove="ob"/)
})

test("a caca row Orca lists here (openId) opens like a local one: its row, Up next's Jump to session and the chat shortcuts", () => {
  const s = hosted(caca())
  s.rows = s.rows.map((r) => (r.host ? { ...r, openId: `ws-${r.agents[0].paneKey.split(':').at(-1)}` } : r))
  s.rows.push(row('remote:runtime:env-caca|repo1::/home/c/ask', 'reputation', [agent('runtime:env-caca|t:ask', 'cyucelen/reputation', 'done', { summary: asks('Allow npm install for reputation?', 'P1') })], { host: onCaca(caca()), openId: 'ws-ask', priority: 'P1', lastActivityAt: NOW }))
  const r = render(s, { ...ui(), opened: new Set([askKey(s.rows.at(-1)!, s.rows.at(-1)!.agents[0])]) })
  const worker = lineOf(r.main, 'runtime:env-caca|t:e2e')
  assert.match(worker, /data-open="remote:runtime:env-caca\|repo1::\/home\/c\/mono"/)
  noMatch(worker, /aria-disabled|data-terminal/)
  assert.match(worker, /<span class="hostlbl">caca<\/span>/, 'still labelled')
  const at = r.attention.indexOf('data-menu="agent:runtime:env-caca|t:ask"')
  const item = r.attention.slice(at, r.attention.indexOf('</div></div>', at))
  assert.match(item, /<button class="jump" data-open="remote:runtime:env-caca\|repo1::\/home\/c\/ask">Jump to session<\/button>/)
  noMatch(item, /Open in Orca's sidebar/)
  assert.ok(chatTargets(s).some((t) => 'workspaceId' in t && t.workspaceId === 'remote:runtime:env-caca|repo1::/home/c/mono'))
  // Without one, the same row keeps the refusal and its button text, and takes no shortcut.
  noMatch(render(hosted(caca()), ui()).main, /data-open="remote:/)
  assert.ok(chatTargets(hosted(caca())).every((t) => !('workspaceId' in t) || !t.workspaceId.startsWith('remote:')))
})

test('an Asleep row stays right-clickable: aria-disabled without a resume id, data-resume with one; the menu leads with Resume or the reason', () => {
  const sleeper = (pane: string, over: Partial<WorkspaceRow> = {}) => row('folder:shop', 'shop', [agent(pane, `Sleeper ${pane}`, 'done', { live: false })], { folderOf: 'shop', main: true, liveTerminals: 0, ...over })
  const withId = sleeper('with-id', { resumeId: 'provider-id' })
  const noId = sleeper('no-id')
  const q = (rows: WorkspaceRow[], query: string) => render({ ...snap, rows }, { ...emptyUi(), query }).main
  // Found by search, where an Asleep row always shows (the tree draws it only while it leads open workers).
  assert.match(q([withId], 'sleeper'), /data-resume="with-id" data-workspace="folder:shop"[^>]*data-tip="Asleep: click to resume this conversation"/)
  assert.match(q([noId], 'sleeper'), new RegExp(`aria-disabled="true" data-tip="${NO_RESUME_ID}"`))
  assert.ok(!/\sdisabled[\s>]/.test(q([noId], 'sleeper')), 'a disabled button would swallow the right-click')
  assert.ok(!q([noId], 'sleeper').includes('data-resume='), 'and a click resumes nothing')
  assert.deepEqual(asleepMenuHead(withId), { resume: true })
  assert.deepEqual(asleepMenuHead(noId), { cantResume: "Can't resume: no saved conversation", tip: NO_RESUME_ID })
  assert.equal(asleepMenuHead(row('wt', 'shop', [agent('awake', 'Awake', 'working')])), null, 'an awake row has no Resume line')
  const app = readFileSync(new URL('./panel/app.ts', import.meta.url).pathname, 'utf8')
  assert.match(app, /asleepMenuHead\(row\)/, 'agentMenu leads with it')
  assert.match(app, /resumeAsleep\(row\.id, a\.paneKey\)/, 'Resume runs what the row click runs')
})

test('the sidebar\'s scroll areas hide their bar but still scroll; the dialogs keep theirs', () => {
  const css = readFileSync(new URL('./panel/panel.css', import.meta.url).pathname, 'utf8')
  const areas = ['main', '.attention', '.lsec', '.gsec', '.gpop', '.ctx.display', '.ctx.session-menu']
  const list = /:is\(([^)]*)\) \{ scrollbar-width: none; \}/.exec(css)?.[1].split(',').map((s) => s.trim()) ?? []
  assert.deepEqual(list, areas, 'one shared rule lists every sidebar scroll area')
  assert.match(css, /:is\(main, \.attention, \.lsec, \.gsec, \.gpop, \.ctx\.display, \.ctx\.session-menu\)::-webkit-scrollbar \{ display: none; \}/, 'Chromium hides the bar for the same areas')
  for (const a of areas) {
    const rule = new RegExp(`(?:^|\\n)${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    assert.ok(rule.length > 0, `${a} has a rule`)
    assert.ok(!/overflow(-y)?:\s*hidden/.test(rule), `${a} does not clip (overflow: hidden)`)
  }
})
