// node --test test/*.test.mjs
// Automations with their hosts and owners (skills/orca-flow/scripts/automations.mjs) and the
// `orca-flow automations` command. Fakes only: no real Orca, no real host.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automationRow, automationsCommand, lastRunOf, paneRunsOf, matchAutomations, NEEDS_YES, ownerOf, readAutomations, scheduleInWords } from '../skills/orca-flow/scripts/automations.mjs'
import { pairedHosts } from '../skills/orca-flow/scripts/hosts.mjs'

const NOW = Date.UTC(2026, 10, 28, 12, 0)
const HOUR = 3_600_000
const PROJECTS = [
  { id: 'github:firstview-ai/mono', displayName: 'web-app' },
  { id: 'github:cyucelen/reputation', displayName: 'reputation' }
]
const COORDS = [
  { name: 'web', repos: ['web-app'], dir: '/c/web' },
  { name: 'rep', repos: ['reputation'], dir: '/c/rep' },
  { name: 'firstview', repos: [], dir: '/c/firstview' },
  { name: 'all', repos: [], dir: '/c/all' }
]
const auto = (o) => ({ id: 'a1', name: 'x', prompt: 'p', enabled: true, rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=3;BYMINUTE=0', timezone: 'Europe/Amsterdam', nextRunAt: NOW + HOUR, lastRunAt: null, runContext: {}, sourceContext: null, ...o })

test('ownerOf: the project (github id → display name) owns it on any host; the folder is the fallback; "all projects" never claims', () => {
  const rep = auto({ runContext: { projectId: 'github:cyucelen/reputation', path: '/elsewhere' } })
  assert.equal(ownerOf(rep, COORDS, PROJECTS), 'rep')
  // Same project on a paired host: its path is a different folder, the id is the same.
  assert.equal(ownerOf({ ...rep, runContext: { projectId: 'github:cyucelen/reputation', path: '/home/caca/reputation' } }, COORDS, PROJECTS), 'rep')
  assert.equal(ownerOf(auto({ sourceContext: { projectId: 'github:firstview-ai/mono' } }), COORDS, PROJECTS), 'web')
  // A folder project (repo:<id>) has no repos entry here: its path inside a coordinator's folder decides.
  assert.equal(ownerOf(auto({ runContext: { projectId: 'repo:zzz', path: '/c/firstview' } }), COORDS, PROJECTS), 'firstview')
  assert.equal(ownerOf(auto({ runContext: { projectId: 'repo:zzz', path: '/c/firstview/private/x' } }), COORDS, PROJECTS), 'firstview')
  assert.equal(ownerOf(auto({ runContext: { projectId: 'repo:zzz', path: '/c/firstview-other' } }), COORDS, PROJECTS), null)
  // Empty repos claim nothing by project: an unknown project, outside every folder, is unowned.
  assert.equal(ownerOf(auto({ runContext: { projectId: 'github:nobody/else', path: '/home/x' } }), COORDS, PROJECTS), null)
  assert.equal(ownerOf(auto({}), [], PROJECTS), null)
  // Several match: the first by name.
  assert.equal(ownerOf(rep, [{ name: 'zed', repos: ['reputation'] }, { name: 'abe', repos: ['Reputation'] }], PROJECTS), 'abe')
})

test('scheduleInWords: rrule and cron forms, and the raw string when not understood', () => {
  assert.equal(scheduleInWords('0 9,15,21 * * *', 'Europe/Amsterdam', 'Europe/Amsterdam'), 'daily 9 · 15 · 21')
  assert.equal(scheduleInWords('FREQ=WEEKLY;BYDAY=MO;BYHOUR=3;BYMINUTE=0', 'Europe/Amsterdam', 'Europe/Amsterdam'), 'Mon 03:00')
  assert.equal(scheduleInWords('FREQ=WEEKLY;BYDAY=WE;BYHOUR=20;BYMINUTE=0'), 'Wed 20:00')
  assert.equal(scheduleInWords('0 */6 * * *'), 'every 6 h')
  assert.equal(scheduleInWords('FREQ=HOURLY;INTERVAL=6'), 'every 6 h')
  assert.equal(scheduleInWords('FREQ=DAILY;BYHOUR=9;BYMINUTE=30'), 'daily 09:30')
  assert.equal(scheduleInWords('30 8 * * 1-5'), '30 8 * * 1-5', 'a range is not understood: raw')
  assert.equal(scheduleInWords('0 8 * * 1,2,3,4,5'), 'weekdays 08:00')
  assert.equal(scheduleInWords('weird thing'), 'weird thing')
  assert.equal(scheduleInWords(null), 'no schedule')
  assert.equal(scheduleInWords('0 9 * * *', 'Asia/Tokyo', 'Europe/Amsterdam'), 'daily 09:00 (Asia/Tokyo)')
})

test('lastRunOf: the newest run of that automation, with status, trigger and time', () => {
  const runs = [
    { automationId: 'a', status: 'completed', trigger: 'scheduled', startedAt: 100, runNumber: 1 },
    { automationId: 'a', status: 'failed', trigger: 'manual', startedAt: 300, runNumber: 3, error: 'boom' },
    { automationId: 'b', status: 'completed', trigger: { kind: 'scheduled' }, startedAt: 900 }
  ]
  assert.deepEqual(lastRunOf(runs, 'a'), { status: 'failed', trigger: 'manual', at: 300, runNumber: 3, error: 'boom' })
  assert.equal(lastRunOf(runs, 'b').trigger, 'scheduled', 'trigger.kind reads too')
  assert.equal(lastRunOf(runs, 'zz'), null)
  assert.equal(lastRunOf(undefined, 'a'), null)
})

test('paneRunsOf: only runs that name their session pane count; a legacy run proves nothing', () => {
  const runs = [
    { automationId: 'a', runNumber: 2, status: 'completed', startedAt: 20, terminalPaneKey: 'tab:leaf', terminalSessionId: 's' },
    { automationId: 'a', runNumber: 1, status: 'completed', startedAt: 10, terminalPaneKey: null },
    { automationId: 'a', runNumber: 0, status: 'completed', startedAt: 5 },
    { runNumber: 9, terminalPaneKey: 'orphan:pane' },
    { automationId: 'b', runNumber: 3, status: 'failed', createdAt: 30, terminalPaneKey: '' }
  ]
  assert.deepEqual(paneRunsOf(runs), [{ automationId: 'a', runNumber: 2, status: 'completed', paneKey: 'tab:leaf', at: 20 }])
  assert.deepEqual(paneRunsOf(undefined), [])
})

// ---------- a fake machine with automations ----------

const A = {
  local: [
    auto({ id: 'l1', name: 'reputation: x batch', runContext: { projectId: 'github:cyucelen/reputation', path: '/Users/me/reputation' }, prompt: 'p'.repeat(200) }),
    auto({ id: 'l2', name: 'Firstview alerts', enabled: false, rrule: '0 */6 * * *', runContext: { projectId: 'repo:fv', path: '/c/firstview' } }),
    auto({ id: 'l3', name: 'stray', runContext: { projectId: 'repo:none', path: '/tmp' } })
  ],
  'env-caca': [
    auto({ id: 'c1', name: 'reputation: x batch', runContext: { projectId: 'github:cyucelen/reputation', path: '/home/caca/reputation' } }),
    auto({ id: 'c2', name: 'Daily content', runContext: { projectId: 'github:firstview-ai/mono', path: '/home/caca/mono' } })
  ]
}
const RUNS = { local: [{ automationId: 'l1', status: 'completed', trigger: 'scheduled', startedAt: NOW - 2 * HOUR }], 'env-caca': [{ automationId: 'c2', status: 'failed', trigger: 'scheduled', startedAt: NOW - 5 * HOUR, error: 'wss://10.0.0.9:7 token=abc broke' }] }

function fake({ hosts = [{ id: 'env-caca', name: 'caca' }], down = [], extra = [] } = {}) {
  const calls = []
  const orca = async (args) => {
    calls.push(args)
    const at = args.indexOf('--environment')
    const env = at === -1 ? 'local' : args[at + 1]
    if (args[0] === 'environment') return { environments: hosts.map((h) => ({ ...h, runtimeId: 'rt', endpoints: [{ url: 'ws://10.0.0.9:7777' }], pairedDeviceId: 'secret' })) }
    if (down.includes(env)) throw new Error('connect ECONNREFUSED ws://10.0.0.9:7777 token=hush')
    if (args[0] === 'project') return { projects: PROJECTS }
    if (args[1] === 'list') return { automations: [...(A[env] ?? []), ...extra.filter((e) => e.env === env).map((e) => e.a)] }
    if (args[1] === 'runs') return { runs: RUNS[env] ?? [] }
    return {}
  }
  return { orca, calls, changes: () => calls.filter((c) => c[0] === 'automations' && !['list', 'runs'].includes(c[1])) }
}

function deps(f, { hostsEnabled = true, coordinators = COORDS } = {}) {
  const out = []
  const err = []
  return { orca: f.orca, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date(NOW), hostsEnabled, coordinators, o: out, e: err }
}
const call = (argv, d) => {
  const i = argv.indexOf('--')
  const flags = i === -1 ? argv : argv.slice(0, i)
  const args = { _: ['automations'] }
  for (let k = 0; k < flags.length; k++) {
    if (!flags[k].startsWith('--')) args._.push(flags[k])
    else if (flags[k + 1] === undefined || flags[k + 1].startsWith('--')) args[flags[k].slice(2)] = true
    else args[flags[k].slice(2)] = flags[++k]
  }
  if (i !== -1) args.passthrough = argv.slice(i + 1)
  return automationsCommand(args, d)
}

test('readAutomations: this Mac and a paired host, keyed by host; a failing host is an error entry, not a throw; no endpoint leaks', async () => {
  const f = fake({ hosts: [{ id: 'env-caca', name: 'caca' }, { id: 'env-down', name: 'down' }], down: ['env-down'] })
  const hosts = pairedHosts(await f.orca(['environment', 'list']))
  const r = await readAutomations({ run: f.orca, hosts })
  assert.deepEqual(r.hosts.map((h) => [h.host.name, h.ok]), [['this Mac', true], ['caca', true], ['down', false]])
  assert.match(r.hosts[2].error, /ECONNREFUSED/)
  assert.doesNotMatch(JSON.stringify(r.hosts[2]), /10\.0\.0\.9|hush/)
  const keys = r.items.map((i) => i.key)
  assert.deepEqual(keys, ['l1', 'l2', 'l3', 'runtime:env-caca|c1', 'runtime:env-caca|c2'])
  assert.equal(r.items[3].host.name, 'caca')
  assert.equal(r.items[0].lastRun.status, 'completed')
  assert.equal(r.items[0].promptStart.length, 80)
  assert.ok(f.calls.some((c) => c[1] === 'runs' && c.includes('60')), 'the newest 60 runs (pane keys of run sessions)')
})

test('readAutomations: at most 2 hosts at once, and a hung call times out', async () => {
  let live = 0
  let peak = 0
  const run = async (args) => {
    if (args[1] === 'list') {
      live++
      peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 15))
      live--
    }
    return args[1] === 'list' ? { automations: [] } : args[1] === 'runs' ? { runs: [] } : { projects: [] }
  }
  const hosts = ['a', 'b', 'c', 'd'].map((n) => ({ id: `runtime:${n}`, environmentId: n, name: n }))
  await readAutomations({ run, hosts })
  assert.equal(peak, 2)
  const hang = () => new Promise(() => {})
  const r = await readAutomations({ run: hang, hosts: [], timeoutMs: 20 })
  assert.equal(r.hosts[0].ok, false)
  assert.match(r.hosts[0].error, /no answer/)
})

test('list: grouped by owner across a local and a paired host, one host failing, with last run and next run', async () => {
  const f = fake({ hosts: [{ id: 'env-caca', name: 'caca' }, { id: 'env-down', name: 'down' }], down: ['env-down'] })
  const d = deps(f)
  assert.equal(await call([], d), 0)
  const text = d.o.join('\n')
  const groups = text.split('\n').filter((l) => /^\S/.test(l))
  assert.deepEqual(groups, ['firstview:', 'rep:', 'web:', 'unowned:', 'down: unavailable (connect ECONNREFUSED <endpoint> token=<hidden>)'])
  assert.match(text, /reputation: x batch  \[this Mac\]  on  Mon 03:00  last: completed 2 h ago  next: in 1 h/)
  assert.match(text, /reputation: x batch  \[caca\]  on/)
  assert.match(text, /Daily content  \[caca\]  on  Mon 03:00  last: failed 5 h ago  next: in 1 h  ⚠/)
  assert.match(text, /Firstview alerts  \[this Mac\]  off  every 6 h  last: never ran  next: off/)
  assert.doesNotMatch(text, /pppp|10\.0\.0\.9|secret/)
  assert.equal(f.changes().length, 0)
})

test('list --coordinator, --host and --json', async () => {
  const f = fake()
  let d = deps(f)
  await call(['--coordinator', 'rep'], d)
  assert.doesNotMatch(d.o.join('\n'), /Daily content|Firstview/)
  d = deps(f)
  await call(['--host', 'CACA', '--json'], d)
  const j = JSON.parse(d.o[0])
  assert.deepEqual(j.automations.map((a) => a.name), ['reputation: x batch', 'Daily content'])
  assert.equal(j.automations[1].owner, 'web')
  assert.equal(j.automations[1].lastRun.status, 'failed')
  assert.ok(j.automations[0].promptStart.length <= 80)
  assert.doesNotMatch(d.o[0], /"prompt"|10\.0\.0\.9|secret|"endpoints"/)
  d = deps(f)
  assert.equal(await call(['--host', 'nope'], d), 1)
  assert.match(d.e[0], /No paired host "nope" \(known: caca\)/)
})

test('run, on, off and edit act on the automation\'s own host: argv, with --environment only for a paired one', async () => {
  const f = fake()
  let d = deps(f)
  assert.equal(await call(['run', 'Firstview alerts'], d), 0)
  assert.deepEqual(f.changes(), [['automations', 'run', 'l2']])
  assert.equal(d.o[0], 'Firstview alerts on this Mac: started a run')

  const g = fake()
  d = deps(g)
  assert.equal(await call(['off', 'daily content'], d), 0)
  assert.deepEqual(g.changes(), [['automations', 'edit', 'c2', '--disabled', '--environment', 'env-caca']])
  assert.equal(d.o[0], 'Daily content on caca: turned off')

  const h = fake()
  d = deps(h)
  await call(['on', 'x batch', '--host', 'caca'], d)
  assert.deepEqual(h.changes(), [['automations', 'edit', 'c1', '--enabled', '--environment', 'env-caca']])
  assert.equal(d.o[0], 'reputation: x batch on caca: turned on')

  const e = fake()
  d = deps(e)
  await call(['edit', 'c2', '--', '--trigger', '0 9 * * *', '--model', 'opus'], d)
  assert.deepEqual(e.changes(), [['automations', 'edit', 'c2', '--trigger', '0 9 * * *', '--model', 'opus', '--environment', 'env-caca']])
  assert.equal(d.o[0], 'Daily content on caca: changed (--trigger --model)')
  d = deps(e)
  assert.equal(await call(['edit', 'c2'], d), 1, 'edit without flags is a usage error')
})

test('a name with or without its "<project>: " prefix matches; the same name on two hosts is refused with both listed', async () => {
  const items = [
    { id: 'i1', name: 'reputation: x batch', host: { name: 'caca' } },
    { id: 'i2', name: 'other: ship', host: { name: 'caca' } }
  ]
  assert.deepEqual(matchAutomations(items, 'X BATCH').map((i) => i.id), ['i1'])
  assert.deepEqual(matchAutomations(items, 'reputation: x batch').map((i) => i.id), ['i1'])
  assert.deepEqual(matchAutomations(items, 'i2').map((i) => i.id), ['i2'])
  assert.deepEqual(matchAutomations(items, 'x'), [])
  assert.deepEqual(matchAutomations(items, ''), [])

  const f = fake()
  const d = deps(f)
  assert.equal(await call(['off', 'x batch'], d), 1)
  assert.match(d.e[0], /"x batch" matches 2 automations; pass --host <host> or the id:/)
  assert.match(d.e[0], /l1 {2}reputation: x batch {2}on this Mac/)
  assert.match(d.e[0], /c1 {2}reputation: x batch {2}on caca/)
  assert.equal(f.changes().length, 0)
  // Two automations with one name on one host are ambiguous too.
  const g = fake({ extra: [{ env: 'env-caca', a: auto({ id: 'c9', name: 'Daily content' }) }] })
  const d2 = deps(g)
  assert.equal(await call(['run', 'Daily content', '--host', 'caca'], d2), 1)
  assert.match(d2.e[0], /matches 2 automations/)
  assert.equal(g.changes().length, 0)
  const d3 = deps(f)
  assert.equal(await call(['run', 'no such'], d3), 1)
  assert.match(d3.e[0], /No automation "no such"/)
})

test('remove and create are refused without --user-said-yes: exit 1, one line, nothing read or changed', async () => {
  for (const argv of [['remove', 'Daily content'], ['create', '--', '--name', 'x', '--prompt', 'p'], ['remove', 'Daily content', '--host', 'caca']]) {
    const f = fake()
    const d = deps(f)
    assert.equal(await call(argv, d), 1)
    assert.deepEqual(d.e, [NEEDS_YES])
    assert.equal(f.calls.length, 0, 'not even a read')
  }
  const f = fake()
  let d = deps(f)
  assert.equal(await call(['remove', 'Daily content', '--user-said-yes'], d), 0, d.e.join())
  assert.deepEqual(f.changes(), [['automations', 'remove', 'c2', '--environment', 'env-caca']])
  assert.equal(d.o[0], 'Daily content on caca: removed')
  // The flag before the name (parseArgs hands the name to the flag).
  const g = fake()
  d = deps(g)
  assert.equal(await call(['remove', '--user-said-yes', 'Firstview alerts'], d), 0)
  assert.deepEqual(g.changes(), [['automations', 'remove', 'l2']])
  const h = fake()
  d = deps(h)
  assert.equal(await call(['create', '--user-said-yes', '--host', 'caca', '--', '--name', 'n', '--trigger', '0 9 * * *', '--prompt', 'p'], d), 0)
  assert.deepEqual(h.changes(), [['automations', 'create', '--name', 'n', '--trigger', '0 9 * * *', '--prompt', 'p', '--environment', 'env-caca']])
  assert.equal(d.o[0], 'n on caca: created')
})

test('Paired hosts off: this Mac only, one note, and no --environment call at all', async () => {
  const f = fake()
  const d = deps(f, { hostsEnabled: false })
  assert.equal(await call([], d), 0)
  const text = d.o.join('\n')
  assert.doesNotMatch(text, /caca/)
  assert.match(text, /Paired hosts is off .*this Mac only/)
  assert.ok(!f.calls.some((c) => c.includes('--environment') || c[0] === 'environment'))
  assert.equal(await call(['off', 'Daily content'], deps(f, { hostsEnabled: false })), 1, 'a caca automation is not found')
  const d2 = deps(f, { hostsEnabled: false })
  assert.equal(await call(['off', 'x', '--host', 'caca'], d2), 1)
  assert.match(d2.e[0], /Paired hosts is off/)
  assert.ok(!f.calls.some((c) => c.includes('--environment')))
  assert.equal(f.changes().length, 0)
  // --host local still works while off.
  const d3 = deps(f, { hostsEnabled: false })
  assert.equal(await call(['off', 'Firstview alerts', '--host', 'local'], d3), 0)
})

test('automationRow keeps the prompt to 80 characters', () => {
  const row = automationRow({ id: 'x', name: 'n', host: { id: 'local', name: 'this Mac' }, owner: null, enabled: true, rrule: '0 9 * * *', timezone: null, agentId: null, nextRunAt: NOW + HOUR, lastRunAt: null, lastRun: null, promptStart: 'a'.repeat(80) }, NOW)
  assert.equal(row.promptStart.length, 80)
  assert.equal(row.next, 'in 1 h')
  assert.equal(row.lastRun, null)
})
