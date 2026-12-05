// The automations poller (src/automations.ts) and the pane's automation rows, fold line, card and Up next items
// (src/view.ts). Fakes only: no real Orca, no real host, and never a real `orca automations run/edit`.
import { assert, test } from 'orca/testing'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automationArgv, actionLine, createAutomationsPoller, unavailableLine, viewsOf, type AutomationOwner } from './automations.ts'
import type { HostTarget } from './hosts.ts'
import type { AutomationView, Coordinator, Snapshot } from './protocol.ts'
import { automationLine, automationOrder, automationSummary, clockWords, emptyUi as closedUi, oldCopies, render, type UiState } from './view.ts'
/** These tests read sleeping coordinators' rows, so their UI keeps the "Sleeping coordinators" line open. */
const emptyUi = () => ({ ...closedUi(), sleepingOpen: true })
import { failedRun, recentRuns, missedRunInWords, displayName } from '../skills/orca-flow/scripts/automations.mjs'

// Times in this machine's zone, so the clock words read the same wherever the tests run.
const day = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime()
const NOW = day(28, 8)
const REP = 'github:cyucelen/reputation'
const COORDS: AutomationOwner[] = [
  { key: 'reputation', name: 'reputation', repos: ['reputation'], dir: '/c/reputation' },
  { key: 'firstview', name: 'firstview', repos: [], dir: '/c/firstview' }
]
const caca: HostTarget = { host: { id: 'runtime:env-caca', environmentId: 'env-caca', name: 'caca', runtimeId: null }, reachable: true, stale: false, seenAt: NOW }
const box: HostTarget = { host: { id: 'runtime:env-box', environmentId: 'env-box', name: 'box', runtimeId: null }, reachable: false, stale: true, seenAt: NOW - 3_600_000 }

const auto = (id: string, name: string, o: Record<string, unknown> = {}) => ({ id, name, prompt: 'SECRET PROMPT text', agentId: 'claude', enabled: true, rrule: '0 9,15,21 * * *', timezone: null, nextRunAt: day(28, 9), lastRunAt: null, missedRunPolicy: 'run_once_within_grace', missedRunGraceMinutes: 720, runContext: { projectId: REP, path: '/home/cacaking/reputation' }, sourceContext: null, ...o })

/** A fake Orca: per environment (or 'local') its automations, runs and projects; every call is recorded. */
function fakeOrca(data: Record<string, { automations: unknown[]; runs?: unknown[]; projects?: unknown[] } | 'fail'>) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push([...args])
    const i = args.indexOf('--environment')
    const env = i >= 0 ? args[i + 1] : 'local'
    const d = data[env]
    if (!d || d === 'fail') throw new Error(`no answer from ${env}`)
    if (args[0] === 'automations' && args[1] === 'list') return { automations: d.automations }
    if (args[0] === 'automations' && args[1] === 'runs') return { runs: d.runs ?? [] }
    if (args[0] === 'project' && args[1] === 'list') return { projects: d.projects ?? [{ id: REP, displayName: 'reputation' }] }
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  return { calls, run }
}

const LOCAL = {
  automations: [
    auto('l1', 'reputation: x batch', { enabled: false, runContext: { projectId: REP, path: '/Users/me/reputation' } }),
    auto('f1', 'Firstview provider low-balance alerts', { enabled: false, agentId: 'codex', rrule: '0 */6 * * *', runContext: { projectId: 'repo:a10c', path: '/c/firstview' } }),
    auto('u1', 'Tidy downloads', { enabled: false, runContext: { projectId: 'repo:zzz', path: '/Users/me/Downloads' } })
  ],
  runs: [{ automationId: 'l1', runNumber: 40, status: 'completed', trigger: 'scheduled', startedAt: day(20, 21) }]
}
const CACA = {
  automations: [auto('c1', 'reputation: x batch'), auto('c2', 'reputation: conversations', { nextRunAt: day(28, 15) })],
  runs: [
    { automationId: 'c1', runNumber: 118, status: 'completed', trigger: 'scheduled', startedAt: day(27, 21), workspaceId: 'r1::/home/cacaking/reputation' },
    { automationId: 'c1', runNumber: 117, status: 'skipped_precheck', trigger: 'scheduled', error: 'Precheck exited with code 1.', startedAt: day(27, 15) },
    { automationId: 'c1', runNumber: 116, status: 'completed', trigger: 'manual', startedAt: day(27, 9) },
    { automationId: 'c1', runNumber: 115, status: 'completed', trigger: 'scheduled', startedAt: day(26, 21) }
  ]
}

const poller = (o: { run: (args: string[]) => Promise<unknown>; targets: () => HostTarget[] | null; file?: string | null; now?: () => number; localList?: () => { automations: unknown[]; at: number } | null }) =>
  createAutomationsPoller({ run: o.run, targets: o.targets, file: o.file ?? null, now: o.now ?? (() => NOW), localList: o.localList })

test('Paired hosts off: this Mac only, never --environment, and no saved host is shown', async () => {
  const f = fakeOrca({ local: LOCAL, 'env-caca': CACA })
  const p = poller({ run: f.run, targets: () => null })
  p.tick()
  await p.idle()
  assert.ok(f.calls.length > 0)
  assert.ok(f.calls.every((a) => !a.includes('--environment')), 'no --environment while Paired hosts is off')
  assert.deepEqual(f.calls.map((a) => a.slice(0, 2).join(' ')).sort(), ['automations list', 'automations runs', 'project list'])
  assert.ok(p.view(COORDS).every((a) => a.host.id === 'local'))
})

test('Paired hosts on: the reachable host is read with --environment; an unreachable one is not read', async () => {
  const f = fakeOrca({ local: LOCAL, 'env-caca': CACA, 'env-box': CACA })
  const p = poller({ run: f.run, targets: () => [caca, box] })
  p.tick()
  await p.idle()
  assert.ok(f.calls.some((a) => a[0] === 'automations' && a[1] === 'list' && a.join(' ').endsWith('--environment env-caca')))
  assert.ok(!f.calls.some((a) => a.includes('env-box')), 'box is unreachable: not read')
  const views = p.view(COORDS)
  assert.deepEqual(views.filter((a) => a.host.id === caca.host.id).map((a) => a.key), ['runtime:env-caca|c1', 'runtime:env-caca|c2'])
  // Nothing more is read until READ_EVERY_MS has passed: a view or tick in between starts nothing.
  const n = f.calls.length
  p.view(COORDS); p.tick()
  await p.idle()
  assert.equal(f.calls.length, n)
})

test('this Mac reuses the bots read\'s fresh automations list instead of reading it again', async () => {
  const f = fakeOrca({ local: LOCAL })
  const p = poller({ run: f.run, targets: () => null, localList: () => ({ automations: LOCAL.automations, at: NOW - 60_000 }) })
  p.tick()
  await p.idle()
  assert.ok(!f.calls.some((a) => a[0] === 'automations' && a[1] === 'list'), 'the list came from the bots read')
  assert.ok(f.calls.some((a) => a[0] === 'automations' && a[1] === 'runs' && a.includes('60')), 'its runs are read (--limit 60: pane keys of run sessions)')
  assert.equal(p.view(COORDS).length, 3)
})

test('last-known: a host that stops answering keeps its rows, stale, "seen" at its last answer; the file keeps no prompt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-flow-automations-'))
  const file = join(dir, 'automations.json')
  try {
    let t = NOW
    const data: Record<string, any> = { local: LOCAL, 'env-caca': CACA }
    const f = fakeOrca(data)
    const p = poller({ run: f.run, targets: () => [caca], file, now: () => t })
    p.tick()
    await p.idle()
    const text = readFileSync(file, 'utf8')
    assert.ok(!/SECRET PROMPT|promptStart|"prompt"/.test(text), 'no prompt in automations.json')
    assert.match(text, /"environmentId":"env-caca"/)
    data['env-caca'] = 'fail'
    t = NOW + 6 * 60_000
    p.tick()
    await p.idle()
    const kept = p.view(COORDS).filter((a) => a.host.id === caca.host.id)
    assert.equal(kept.length, 2, 'never dropped')
    assert.ok(kept.every((a) => a.stale && a.seenAt === NOW), 'stale, seen at its last answer')
    assert.ok(kept.every((a) => a.enabled), 'never shown as off because its host is away')
    // A new session shows the file at once, stale, before anything answers.
    const fresh = poller({ run: async () => new Promise(() => {}), targets: () => [{ ...caca, reachable: null, stale: true }], file, now: () => t })
    const shown = fresh.view(COORDS).filter((a) => a.host.id === caca.host.id)
    assert.equal(shown.length, 2)
    assert.ok(shown.every((a) => a.stale))
    // Paired hosts off: the saved host is not shown (and not forgotten).
    assert.equal(poller({ run: f.run, targets: () => null, file, now: () => t }).view(COORDS).filter((a) => a.host.id !== 'local').length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('ownership: the project or the folder decides the coordinator; the rest go under You; "<project>: " is dropped', async () => {
  const f = fakeOrca({ local: LOCAL, 'env-caca': CACA })
  const p = poller({ run: f.run, targets: () => [caca] })
  p.tick()
  await p.idle()
  const v = p.view(COORDS)
  const by = (key: string) => v.find((a) => a.key === key)!
  assert.equal(by('runtime:env-caca|c1').ownerKey, 'reputation')
  assert.equal(by('runtime:env-caca|c1').name, 'x batch', 'the owner\'s project prefix is dropped')
  assert.equal(by('l1').ownerKey, 'reputation', 'the same project on this Mac')
  assert.equal(by('f1').ownerKey, 'firstview', 'by folder')
  assert.equal(by('f1').owner, 'firstview')
  assert.equal(by('u1').ownerKey, null, 'nobody owns it: You')
  assert.equal(by('u1').name, 'Tidy downloads')
  assert.equal(by('runtime:env-caca|c1').host.name, 'caca')
  assert.equal(by('l1').host.name, 'This Mac')
  assert.equal(by('runtime:env-caca|c1').missedRun, 'a missed run catches up once within 12 h')
  assert.equal(by('runtime:env-caca|c1').schedule, 'daily 9 · 15 · 21')
  assert.deepEqual(by('runtime:env-caca|c1').runs.map((r) => r.runNumber), [118, 117, 116], 'the last 3 runs, newest first')
  assert.equal(by('runtime:env-caca|c1').runs[0].workspaceId, 'r1::/home/cacaking/reputation')
  assert.equal(displayName('reputation: x', { name: 'other', repos: ['web'] }), 'reputation: x', 'another project keeps its prefix')
})

test('failed vs skipped_precheck: a precheck with nothing to do is normal; anything else that is not done, or has an error, failed', () => {
  assert.equal(failedRun({ status: 'skipped_precheck', error: 'Precheck exited with code 1.' }), false)
  assert.equal(failedRun({ status: 'completed', error: null }), false)
  assert.equal(failedRun({ status: 'dispatched', error: null }), false)
  assert.equal(failedRun({ status: 'running', error: null }), false)
  assert.equal(failedRun({ status: 'failed', error: null }), true)
  assert.equal(failedRun({ status: 'completed', error: 'agent exited 1' }), true)
  assert.equal(failedRun({ status: 'timed_out', error: null }), true)
  assert.equal(failedRun(null), false)
  assert.deepEqual(recentRuns([{ automationId: 'a', status: 'failed', startedAt: 5, error: 'boom at ws://10.0.0.5:9' }], 'a')[0].error, 'boom at <endpoint>', 'errors are safe to show')
  assert.equal(missedRunInWords('run_once_within_grace', 90), 'a missed run catches up once within 90 min')
  assert.equal(missedRunInWords(null, null), '')
})

test('action argv: run, on and off by id; --environment only on a paired host', () => {
  const local = { id: 'a1', host: { id: 'local' }, environmentId: null }
  const remote = { id: 'c1', host: { id: 'runtime:env-caca' }, environmentId: 'env-caca' }
  assert.deepEqual(automationArgv(local, 'run'), ['automations', 'run', 'a1'])
  assert.deepEqual(automationArgv(local, 'on'), ['automations', 'edit', 'a1', '--enabled'])
  assert.deepEqual(automationArgv(local, 'off'), ['automations', 'edit', 'a1', '--disabled'])
  assert.deepEqual(automationArgv(remote, 'run'), ['automations', 'run', 'c1', '--environment', 'env-caca'])
  assert.deepEqual(automationArgv(remote, 'off'), ['automations', 'edit', 'c1', '--disabled', '--environment', 'env-caca'])
  assert.equal(actionLine('x batch', 'caca', 'off'), 'x batch on caca: turned off')
})

test('a host that is not answering: find() says stale (the worker refuses), and reread reads only that host', async () => {
  const f = fakeOrca({ local: LOCAL, 'env-caca': CACA })
  let target = caca
  const p = poller({ run: f.run, targets: () => [target] })
  p.tick()
  await p.idle()
  assert.equal(p.find('runtime:env-caca|c1')?.stale, false)
  assert.equal(p.find('runtime:env-caca|c1')?.environmentId, 'env-caca')
  f.calls.length = 0
  await p.reread(caca.host.id)
  assert.ok(f.calls.length > 0 && f.calls.every((a) => a.includes('--environment')), 'only caca is read again')
  target = { ...caca, reachable: false, stale: true }
  assert.equal(p.find('runtime:env-caca|c1')?.stale, true)
  assert.equal(unavailableLine('caca'), 'caca is unavailable; try when it is back.')
  assert.equal(p.find('l1')?.stale, false, 'this Mac is never refused as unavailable')
})

// ---------- the pane ----------

const view = (o: Partial<AutomationView> & { key: string; name: string }): AutomationView => ({
  id: o.key, owner: 'reputation', ownerKey: 'reputation', host: { id: 'runtime:env-caca', name: 'caca' }, agent: 'claude', enabled: true, schedule: 'daily 9 · 15 · 21',
  nextRunAt: day(28, 9), path: '/home/cacaking/reputation', missedRun: 'a missed run catches up once within 12 h',
  runs: [{ runNumber: 118, status: 'completed', trigger: 'scheduled', at: day(27, 21), error: null, workspaceId: 'r::/home/cacaking/reputation' }],
  failed: false, stale: false, seenAt: NOW, ...o
})
const here = { id: 'local', name: 'This Mac' }
/** Today's shape: reputation with 3 on and 3 off on caca, 4 old copies on This Mac; firstview with its 2 off. */
const TODAY: AutomationView[] = [
  view({ key: 'c1', name: 'x batch' }),
  view({ key: 'c2', name: 'conversations', nextRunAt: day(28, 15), schedule: 'daily 15:00' }),
  view({ key: 'c3', name: 'weekly digest', nextRunAt: day(30, 3), schedule: 'Mon 03:00' }),
  view({ key: 'c4', name: 'old scrape', enabled: false, runs: [] }),
  view({ key: 'c5', name: 'reach report', enabled: false, runs: [{ runNumber: 9, status: 'completed', trigger: 'manual', at: day(27, 21, 3), error: null, workspaceId: null }] }),
  view({ key: 'c6', name: 'mentions', enabled: false, runs: [] }),
  ...['x batch', 'conversations', 'weekly digest', 'reach report'].map((name, i) => view({ key: `l${i}`, name, host: here, enabled: false, runs: [{ runNumber: 3, status: 'completed', trigger: 'scheduled', at: day(10, 9), error: null, workspaceId: null }] })),
  view({ key: 'f1', name: 'Firstview provider low-balance alerts', owner: 'firstview', ownerKey: 'firstview', host: here, enabled: false, agent: 'codex', schedule: 'every 6 h' }),
  view({ key: 'f2', name: 'Firstview invoices', owner: 'firstview', ownerKey: 'firstview', host: here, enabled: false, agent: 'codex', schedule: 'Mon 03:00', runs: [] })
]
const coordinators: Coordinator[] = [
  { key: 'reputation', name: 'reputation', repos: ['reputation'], workspaceId: 'ws-rep', look: { color: '#4cb782', shape: 'hex' } },
  { key: 'firstview', name: 'firstview', repos: [], workspaceId: 'ws-fv', look: { color: '#e0457b', shape: 'pentagon' } }
]
const snapOf = (automations: AutomationView[], on = true): Snapshot => ({ source: 'cli', capacity: null, coordinators, rows: [], features: { linear: false, tokenSpeed: false, automations: on }, ...(on ? { automations } : {}) })
const ui = (over: Partial<UiState> = {}): UiState => ({ ...emptyUi(), now: NOW, ...over })
const page = (s: Snapshot, u: UiState) => { const r = render(s, u); return r.main + r.attention }

test('the coordinator line: a clock with "3 on", "2 off", or "1 failed" in red; the folded line with its summary', () => {
  const html = page(snapOf(TODAY), ui())
  const rep = html.slice(html.indexOf('data-menu="coordinator:reputation"'), html.indexOf('data-menu="coordinator:firstview"'))
  assert.match(rep, /class="acount" [^>]*>.*?3 on<\/span>/)
  assert.match(rep, /data-auto-fold="automations:reputation" aria-expanded="false">.*<b>Automations<\/b> <span class="muted">3 on · next x batch 09:00 on caca<\/span>/)
  assert.ok(!/data-auto="c1"/.test(rep), 'folded by default: no rows')
  const fv = html.slice(html.indexOf('data-menu="coordinator:firstview"'))
  assert.match(fv, /class="acount" [^>]*>.*?2 off<\/span>/)
  assert.match(fv, /<span class="muted">2 off<\/span>/)
  const failed = page(snapOf([...TODAY.slice(0, 1).map((a) => ({ ...a, failed: true, runs: [{ runNumber: 119, status: 'failed', trigger: 'scheduled', at: day(28, 7), error: 'agent exited 1', workspaceId: null }] })), ...TODAY.slice(1)]), ui())
  assert.match(failed, /class="acount bad" [^>]*>.*?1 failed<\/span>/)
  assert.match(failed, /3 on · 1 failed/)
})

test('expanded: rows like agent rows, on ones by next run then off ones; old copies fold into one line', () => {
  const html = page(snapOf(TODAY), ui({ unfolded: new Set(['automations:reputation']) }))
  const keys = [...html.matchAll(/data-auto="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(keys, ['c1', 'c2', 'c3', 'c6', 'c4', 'c5'], 'on ones by next run, then off ones by name')
  assert.ok(!keys.includes('l0'), 'old copies are folded')
  assert.match(html, /\+ 4 old copies on This Mac, all off/)
  const c1 = html.slice(html.indexOf('data-auto="c1"'), html.indexOf('</button>', html.indexOf('data-auto="c1"')))
  assert.match(c1, /class="who aav"/)
  assert.match(c1, /fill="#4cb782"/, 'the coordinator\'s color')
  assert.match(c1, /<span class="mn">Claude<\/span>/)
  assert.match(c1, /<span class="t">x batch<\/span>/)
  assert.match(c1, /<span class="hostlbl">caca<\/span>/)
  assert.match(c1, /<span class="soft asched">daily 9 · 15 · 21<\/span>/)
  assert.match(c1, /Last ran yesterday 21:00, done · next 09:00/)
  assert.match(html, /data-auto="c5" [^>]*>.*Off · you ran it by hand at yesterday 21:03, done/)
  assert.match(html, /data-auto="c4" [^>]*>.*Off · never ran/)
  assert.match(html, /class="item auto off indent" data-auto="c4"/, 'off ones are dimmed')
  // Opening the copies shows them, with "This Mac" since reputation spans two hosts.
  const copies = page(snapOf(TODAY), ui({ unfolded: new Set(['automations:reputation', 'copies:reputation:local']) }))
  assert.match(copies, /data-auto="l0"[^>]*>.*<span class="soft">This Mac<\/span>/)
  // firstview's automations are on one host: no "This Mac" label.
  const fv = page(snapOf(TODAY), ui({ unfolded: new Set(['automations:firstview']) }))
  const f1 = fv.slice(fv.indexOf('data-auto="f1"'), fv.indexOf('</button>', fv.indexOf('data-auto="f1"')))
  assert.ok(!/This Mac/.test(f1))
  assert.match(f1, /<span class="mn">Codex<\/span>/)
})

test('a stale host\'s rows stay, dimmed, "seen 12 min ago"', () => {
  const stale = TODAY.map((a) => (a.host.id === 'local' ? a : { ...a, stale: true, seenAt: NOW - 12 * 60_000 }))
  const html = page(snapOf(stale), ui({ unfolded: new Set(['automations:reputation']) }))
  assert.match(html, /class="item auto stale indent" data-auto="c1"[^>]*>.*<span class="hostlbl stale">caca<\/span>.*seen 12 min ago/)
})

test('clicking a row opens its card: name and host, what and when, recent runs, the three buttons and who to tell', () => {
  const html = page(snapOf(TODAY), ui({ unfolded: new Set(['automations:reputation']), automationOpen: 'c1' }))
  const card = html.slice(html.indexOf('class="hosts acard"'), html.indexOf('</div></div>', html.indexOf('class="hosts acard"')))
  assert.match(card, /<span class="hn">x batch<\/span><span class="hostlbl">caca<\/span>/)
  assert.match(card, /On · daily 9 · 15 · 21 · Claude in \/home\/cacaking\/reputation · a missed run catches up once within 12 h/)
  assert.match(card, /<div class="label">Recent runs<\/div>/)
  assert.match(card, /✓<\/span><span>Run 118 · yesterday 21:00<\/span><span class="soft">scheduled<\/span>/)
  assert.match(card, /data-auto-act="run" data-key="c1">Run now</)
  assert.match(card, /data-auto-act="off" data-key="c1">Turn off</)
  assert.match(card, /data-auto-last="c1">Open last run</)
  assert.match(card, /tell the reputation coordinator\./)
  const runs = page(snapOf([view({ key: 'c1', name: 'x batch', runs: [{ runNumber: 117, status: 'skipped_precheck', trigger: 'scheduled', at: day(28, 7), error: 'Precheck exited with code 1.', workspaceId: null }] })]), ui({ unfolded: new Set(['automations:reputation']), automationOpen: 'c1' }))
  assert.match(runs, /Run 117 · today 07:00<\/span><span class="soft">scheduled · skipped \(precheck\)</)
  assert.match(runs, /Last ran 07:00, skipped \(precheck\)/)
  const off = page(snapOf([view({ key: 'u', name: 'Tidy', owner: null, ownerKey: null, enabled: false, host: here })]), ui({ unfolded: new Set(['automations:you']), automationOpen: 'u' }))
  assert.match(off, /data-auto-act="on" data-key="u">Turn on</)
  assert.match(off, /tell a coordinator\./)
  assert.match(off, /data-fold="you"/, 'You shows for automations no coordinator owns')
})

test('a failed run: red ring and its error on the row; an Up next item with Open run and Ask its coordinator, gone once a newer run completes', () => {
  const failedRunView: AutomationView = view({ key: 'c1', name: 'x batch', failed: true, runs: [{ runNumber: 119, status: 'failed', trigger: 'scheduled', at: day(28, 7), error: 'agent exited with code 1', workspaceId: 'r::/home/cacaking/reputation' }] })
  const html = page(snapOf([failedRunView]), ui({ unfolded: new Set(['automations:reputation']) }))
  assert.match(html, /class="who aav failed"/)
  assert.match(html, /Run 119 failed at 07:00: agent exited with code 1/)
  const upnext = render(snapOf([failedRunView]), ui()).attention
  assert.match(upnext, /Up next · 1/)
  assert.match(upnext, /x batch failed<\/span><span class="r"><span class="hostlbl">caca<\/span>reputation<\/span>/)
  assert.match(upnext, /<span class="kicker">Run 119 failed · today 07:00<\/span><span>agent exited with code 1<\/span>/)
  assert.match(upnext, /data-auto-last="c1">Open run</)
  assert.match(upnext, /data-coordinator="reputation">Ask reputation's coordinator</)
  // A newer run completed: the worker's view is no longer failed, and the item is gone.
  const fixed = { ...failedRunView, failed: false, runs: [{ runNumber: 120, status: 'completed', trigger: 'scheduled', at: day(28, 7, 30), error: null, workspaceId: null }, ...failedRunView.runs] }
  assert.equal(render(snapOf([fixed]), ui()).attention, '')
})

test('switch off: no counts, fold lines, rows or Up next items, even with automations in hand', () => {
  const failed = TODAY.map((a, i) => (i === 0 ? { ...a, failed: true } : a))
  const s = { ...snapOf(failed, false), automations: failed }
  const html = page(s, ui({ unfolded: new Set(['automations:reputation']) }))
  assert.ok(!/acount|autosum|data-auto|failed<\/span>/.test(html))
})

test('the words: clock, summary, order and old copies', () => {
  assert.equal(clockWords(day(28, 9), NOW), '09:00')
  assert.equal(clockWords(day(29, 9), NOW), 'tomorrow 09:00')
  assert.equal(clockWords(day(28, 7), NOW, true), 'today 07:00')
  assert.equal(automationSummary(TODAY.filter((a) => a.ownerKey === 'reputation'), NOW), '3 on · next x batch 09:00 on caca')
  assert.deepEqual(automationOrder(TODAY.slice(0, 3)).map((a) => a.key), ['c1', 'c2', 'c3'])
  assert.equal(oldCopies(TODAY).copies[0].items.length, 4)
  assert.equal(automationLine(view({ key: 'z', name: 'z', enabled: false, runs: [] }), NOW), 'Off · never ran')
  // Two off copies with the same name: only the older one folds, never both.
  const a = view({ key: 'a', name: 'n', enabled: false, runs: [{ runNumber: 1, status: 'completed', trigger: 'scheduled', at: day(1, 9), error: null, workspaceId: null }] })
  const b = view({ key: 'b', name: 'n', enabled: false, host: here, runs: [{ runNumber: 1, status: 'completed', trigger: 'scheduled', at: day(2, 9), error: null, workspaceId: null }] })
  assert.deepEqual(oldCopies([a, b]).rows.map((x) => x.key), ['b'])
  assert.deepEqual(viewsOf([], null, [], NOW), [])
})
