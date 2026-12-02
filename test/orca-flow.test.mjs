// node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { botDirectory, briefOf, decide, digest, formatBots, formatCapacity, formatQueue, lostWorkers, normalizePriority, nothingToResume, openWorkOf, recoveryLines, resumePlan, roleOf } from '../skills/orca-flow/scripts/orca-flow.mjs'
import { fakeOrcaCli } from './fake-orca-cli.mjs'

test('priority accepts levels and words, refuses anything else', () => {
  assert.equal(normalizePriority('now'), 'P0')
  assert.equal(normalizePriority('Someday'), 'P3')
  assert.equal(normalizePriority('p1'), 'P1')
  assert.throws(() => normalizePriority('urgent'), /now\/today\/soon\/someday/)
})

test('capacity: the shared memory decision, critical pressure overrides, warn adds headroom', () => {
  const at = (availableGB, pressure = 'normal') => decide({ availableGB, pressure, config: { marginGB: 2 }, agentGB: 0.5, envGB: 2 }).verdict
  assert.equal(at(8), 'ok')
  assert.equal(at(4), 'agents-only')
  assert.equal(at(2.2), 'full')
  assert.equal(at(8, 'critical'), 'pressure')
  assert.equal(at(8, 'warn'), 'ok', 'warn: 6 GB free covers 0.5 + 2 + 2 GB headroom')
  assert.equal(at(6, 'warn'), 'agents-only', 'warn: 4 GB free does not')
})

test('capacity text: the price says which checkouts it is the median of, and an idle environment lists its parts', () => {
  const c = {
    verdict: 'ok', freeGB: 11.4, marginGB: 2, pressure: 'normal', info: { swap: null },
    costs: { agentGB: 0.3, envGB: { mono: 3.5 }, priced: { repo: 'mono', envGB: 3.5, samples: [{ worktree: 'mono/des-340', gb: 4, at: 't' }, { worktree: 'mono/old', gb: 3, at: 't' }] } },
    reclaimable: {
      idleEnvironments: [{ worktree: 'mono/des-340', process: '3 process groups: node, qemu-system-aarch64, next-server', gb: 3.5, footprintGB: 20.1, parts: [{ process: 'node', gb: 2.4 }, { process: 'qemu-system-aarch64', gb: 0.7 }, { process: 'next-server', gb: 0.4 }] }],
      finishedSessions: []
    }
  }
  assert.equal(formatCapacity(c), [
    'verdict: ok',
    'free: 11.4 GB (after a 2 GB margin)  memory pressure: normal',
    'costs here: an agent ~0.3 GB, a new mono worktree ~3.8 GB',
    "  mono's environment: the median of 2 recent checkouts (hot in RAM): des-340 4 GB, old 3 GB",
    'environments with no agent working:',
    '  mono/des-340: 3.5 GB hot in RAM (20.1 GB footprint with compressed pages)',
    '    node 2.4 GB',
    '    qemu-system-aarch64 0.7 GB',
    '    next-server 0.4 GB'
  ].join('\n'))
  // A result from an older orca-flow (no parts, no footprint) still prints.
  const old = { ...c, costs: { ...c.costs, priced: { repo: 'mono', envGB: 3.5 } }, reclaimable: { idleEnvironments: [{ worktree: 'mono/x', process: 'next dev', gb: 3.1 }], finishedSessions: [] } }
  assert.match(formatCapacity(old), /  mono\/x: 3\.1 GB hot in RAM\n    next dev 3\.1 GB$/)
})

const line = (type, content, extra = {}) => JSON.stringify({ type, message: { content }, timestamp: extra.at ?? 't', ...extra })

test('digest keeps the latest turn apart from the earlier one, skips tool results and sidechains, and finds the role', () => {
  const lines = [
    line('user', 'Task T1, Dispatch ID d-9: fix the login bug', { at: '1' }),
    line('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } }]),
    line('user', [{ type: 'tool_result', content: 'ok' }]),
    line('assistant', [{ type: 'text', text: 'side' }], { isSidechain: true }),
    line('user', 'now ship it', { at: '2' }),
    line('assistant', [{ type: 'text', text: 'PR #12 opened. Merge it?' }], { at: '3' })
  ]
  const d = digest(lines)
  assert.equal(d.role, 'worker')
  assert.match(d.firstPrompt, /fix the login bug/)
  assert.match(d.context, /→ Bash: pnpm test/, 'the earlier turn is context')
  assert.doesNotMatch(d.turn, /pnpm test/, 'and not part of the latest turn')
  assert.match(d.turn, /^USER: now ship it$/)
  assert.doesNotMatch(d.context + d.turn, /side/)
  assert.equal(d.lastAssistant, 'PR #12 opened. Merge it?')
  assert.equal(d.turnAt, '3')
})

test('an agent that starts workers is a coordinator', () => {
  const d = digest([
    line('user', 'split this up'),
    line('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'orca orchestration worker-start --spec x --agent claude' } }])
  ])
  assert.equal(d.role, 'coordinator')
})

test('mentioning worker-start in a file or heredoc does not make a coordinator', () => {
  const d = digest([
    line('user', 'write tests'),
    line('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: "cat > t.mjs <<'EOF'\n orca orchestration worker-start --spec x\nEOF" } }]),
    line('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'grep -n "orchestration worker-start" SKILL.md' } }])
  ])
  assert.equal(d.role, 'solo')
})

test('a chained worker-start still counts', () => {
  const d = digest([
    line('user', 'go'),
    line('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'cd /repo && orca orchestration worker-start --spec x' } }])
  ])
  assert.equal(d.role, 'coordinator')
})

test('plain Node can load the plugin code orca-flow queue uses', async () => {
  // orca-flow imports the plugin's TypeScript directly; extensionless imports break it.
  const worker = await import('../src/worker.ts')
  const view = await import('../src/view.ts')
  assert.equal(typeof worker.fromPs, 'function')
  assert.equal(typeof view.render, 'function')
})

test('a dispatched worker is summarized from its brief, not the Orca preamble', () => {
  const preamble = 'You are a dispatched worker. Your Dispatch ID is ctx_1. ' + 'Report with worker_done. '.repeat(80) + '\n---\n\n=== TASK ===\nEnd your turn asking: Should I merge the test branch now?\n</pasted_content>'
  assert.equal(briefOf(preamble), 'End your turn asking: Should I merge the test branch now?')
  const d = digest([line('user', preamble), line('assistant', [{ type: 'text', text: 'Should I merge the test branch now? Yes or no.' }])])
  assert.equal(d.role, 'worker', 'the Dispatch id in the preamble still marks it a worker')
  assert.match(d.firstPrompt, /^End your turn asking/)
  assert.doesNotMatch(d.turn, /worker_done/)
})

const coordinatorsFixture = [
  { key: 'acme', name: 'acme', dir: '/c/acme', sessions: { members: [{ terminals: ['term_f25c19ed', 'term_1ac75815'], bindings: [{ terminal: 'term_bound_old' }] }] } },
  { key: 'orca-flow', name: 'orca-flow', dir: '/c/orca-flow', sessions: { members: [{ terminals: ['term_1806655a'] }] } }
]
const work = (n) => ({ total: n, text: n ? `${n} ready task` : 'no open work' })

test('resume plan: a saved session terminal finds the run from coordinator.json, without asking Orca about the dead handle', () => {
  const asked = []
  const runs = [
    { id: 'run_ready', coordinator_handle: 'term_f25c19ed' },
    { id: 'run_bound', coordinator_handle: 'term_bound_old' },
    { id: 'run_done', coordinator_handle: 'term_1ac75815' },
    { id: 'run_theirs', coordinator_handle: 'term_1806655a' },
    { id: 'run_live', coordinator_handle: 'term_open' },
    { id: 'run_here', coordinator_handle: 'term_new' },
    { id: 'run_none', coordinator_handle: null },
    { id: 'run_lost', coordinator_handle: 'term_unknown' }
  ]
  const plan = resumePlan({
    runs, me: 'term_new', here: '/c/acme', live: new Set(['term_new', 'term_open']), coordinators: coordinatorsFixture,
    // Orca would even say the other coordinator's terminal ran here: coordinator.json wins, and is never overridden.
    shown: (h) => { asked.push(h); return h === 'term_1806655a' ? '/c/acme' : null },
    openWork: (id) => work(id === 'run_done' ? 0 : 1)
  })
  assert.equal(plan.take.run.id, 'run_ready', 'a run with only a ready task is taken back')
  assert.match(plan.take.from, /term_f25c19ed, a saved session of this coordinator/)
  assert.deepEqual(plan.others.map((r) => r.run.id), ['run_bound'], 'a saved binding counts as the session terminal too')
  assert.deepEqual(asked, ['term_unknown'], 'terminal show only for a handle no saved coordinator session lists')
  const why = Object.fromEntries(plan.skipped.map((s) => [s.run.id, s.why]))
  assert.match(why.run_done, /this coordinator's .* no open work/)
  assert.match(why.run_theirs, /^orca-flow's/, "another coordinator's run is never taken")
  assert.match(why.run_live, /held by the live terminal term_open/)
  assert.match(why.run_here, /already bound to this terminal/)
  assert.match(why.run_none, /no coordinator terminal/)
  assert.match(why.run_lost, /no saved coordinator session lists and Orca no longer knows/)
})

test("resume plan: a terminal no saved session lists is still found by Orca's record of its folder", () => {
  const plan = resumePlan({ runs: [{ id: 'r', coordinator_handle: 'term_x' }], me: 'me', here: '/c/acme', live: new Set(), coordinators: coordinatorsFixture, shown: () => '/c/acme', openWork: () => work(1) })
  assert.equal(plan.take.run.id, 'r')
  const elsewhere = resumePlan({ runs: [{ id: 'r', coordinator_handle: 'term_x' }], me: 'me', here: '/c/acme', live: new Set(), coordinators: coordinatorsFixture, shown: () => '/c/main', openWork: () => work(1) })
  assert.equal(elsewhere.take, null)
  assert.match(elsewhere.skipped[0].why, /in \/c\/main/)
})

test('open work: live and retained workers and unsettled tasks count; released workers and settled tasks do not', () => {
  const workers = [
    { dispatchId: 'lead', state: 'abandoned', terminalState: 'retained', terminal: 't1' },
    { dispatchId: 'old', state: 'abandoned', terminalState: 'released', terminal: 't2' },
    { dispatchId: 'live', state: 'ready', terminalState: 'active', terminal: 't3' }
  ]
  assert.deepEqual(lostWorkers(workers).map((w) => w.dispatchId), ['lead'])
  const tasks = ['ready', 'blocked', 'dispatched', 'completed', 'failed', 'ready'].map((status, i) => ({ id: `t${i}`, status }))
  const w = openWorkOf(workers, tasks)
  assert.equal(w.total, 6)
  assert.equal(w.text, '2 workers (1 closed by a restart), 2 ready tasks, 1 blocked task, 1 dispatched task')
  assert.equal(openWorkOf([{ terminal: 't', terminalState: 'released' }], [{ status: 'completed' }]).total, 0)
})

test('nothing to resume is never unexplained', () => {
  assert.match(nothingToResume({ skipped: [] }, 0), /Orca lists no runs.*again in a minute/s)
  const text = nothingToResume({ skipped: [
    { run: { id: 'run_a', objective: 'Ship' }, why: "this coordinator's (from term_a), but it has no open work", mine: true },
    { run: { id: 'run_b' }, why: "orca-flow's (its saved session ran term_b)" },
    { run: { id: 'run_c' }, why: 'no coordinator terminal' }
  ] }, 3)
  assert.match(text, /none of the 3 runs Orca lists/)
  assert.match(text, /run_a  Ship: this coordinator's \(from term_a\), but it has no open work/)
  assert.match(text, /Other runs: 1 belong to other coordinators; 1 have no coordinator terminal\./)
})

test('recovery lines: a known conversation is restored, an unknown one names its task, a ready task is started once with --task', () => {
  const ledger = {
    ctx_a: { dispatchId: 'ctx_a', taskId: 'task_a', title: 'Checkout lead', conversation: { agent: 'claude', id: 'c1' } },
    ctx_b: { dispatchId: 'ctx_b', taskId: 'task_b', title: 'Pricing lead' },
    ctx_c: { dispatchId: 'ctx_c', taskId: 'task_c', title: 'Exited lead' }
  }
  const workers = [
    { dispatchId: 'ctx_a', taskId: 'task_a', state: 'abandoned', terminalState: 'retained', terminal: 't1' },
    { dispatchId: 'ctx_b', taskId: 'task_b', state: 'abandoned', terminalState: 'retained', terminal: 't2' },
    { dispatchId: 'ctx_c', taskId: 'task_c', state: 'failed', terminalState: 'released', terminal: 't3' }
  ]
  const tasks = [{ id: 'task_a', status: 'ready' }, { id: 'task_b', status: 'ready' }, { id: 'task_c', status: 'ready', title: 'Exited lead' }, { id: 'task_d', status: 'completed' }]
  const lines = recoveryLines({ workers, tasks, ledger })
  assert.equal(lines.length, 3, 'a lead kept for Restore is not offered a second start from its task')
  assert.match(lines[0], /Checkout lead \(ctx_a\): .*conversation is known, so Restore continues it/)
  assert.match(lines[1], /Pricing lead \(ctx_b\): .*not recorded.*may start it fresh.*orca-flow dispatch --role lead --task task_b/)
  assert.match(lines[2], /Exited lead \(task_c\): ready, and nothing runs it \(its lead ctx_c exited\)\. Start it once: orca-flow dispatch --role lead --task task_c/)
})

/** A coordinator folder in a fixture HOME whose saved member ran `terminals`; returns the HOME and the folder. */
function coordinatorHome(name, terminals) {
  const home = mkdtempSync(join(tmpdir(), 'flow-resume-home-'))
  const dir = join(home, 'orca', 'coordinators', name)
  mkdirSync(dir, { recursive: true })
  const member = { id: 'm1', workspaceId: `folder-${name}`, workspacePath: dir, orcaSession: `conv-${name}`, agentType: 'claude', title: name, paneKey: `tab-${name}:1`, terminals }
  writeFileSync(join(dir, 'coordinator.json'), JSON.stringify({ name, repos: [name], sessions: { version: 1, current: 'm1', members: [member] } }))
  return { home, dir: realpathSync(dir) }
}
const resumeCli = fileURLToPath(new URL('../skills/orca-flow/scripts/orca-flow.mjs', import.meta.url))
const runResume = (fixture, orca, me) => spawnSync(process.execPath, [resumeCli, 'resume'], { cwd: fixture.dir, encoding: 'utf8', env: { ...process.env, ...orca.env, HOME: fixture.home, ORCA_FLOW_DIR: join(fixture.home, '.orca-flow'), ORCA_TERMINAL_HANDLE: me } })

test('resume after an Orca restart (fake Orca): a dead coordinator terminal, a lead that exited and a ready task; taken back once', () => {
  const fixture = coordinatorHome('acme', ['term_old'])
  mkdirSync(join(fixture.home, '.orca-flow'), { recursive: true })
  writeFileSync(join(fixture.home, '.orca-flow', 'leads.json'), JSON.stringify({ ctx_lead: { dispatchId: 'ctx_lead', runId: 'run_1', taskId: 'task_1', coordinator: 'acme', title: 'Checkout lead', seen: '2026-11-30' } }))
  // As seen: the old coordinator terminal is in no `terminal list` and `terminal show` fails for it.
  const orca = fakeOrcaCli({
    terminals: [{ handle: 'term_new' }], failing: ['terminal show'],
    runs: [{ id: 'run_other', objective: 'Theirs', coordinator_handle: 'term_gone' }, { id: 'run_1', objective: 'Ship the checkout', coordinator_handle: 'term_old' }],
    workers: { run_1: [{ dispatchId: 'ctx_lead', taskId: 'task_1', agentTerminalHandle: 'term_lead', terminalState: 'released', workerState: 'failed', resource: { retainedReason: 'user_requested' } }] },
    tasks: { run_1: [{ id: 'task_1', status: 'ready', title: 'Checkout lead' }] }
  })
  try {
    const first = runResume(fixture, orca, 'term_new')
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.stdout, /Resumed coordinating \(its coordinator terminal was term_old, a saved session of this coordinator\):\n  run_1  Ship the checkout \(1 ready task\)/)
    assert.match(first.stdout, /Checkout lead \(task_1\): ready, and nothing runs it \(its lead ctx_lead exited\)\. Start it once: orca-flow dispatch --role lead --task task_1/)
    assert.equal(orca.state().current, 'run_1')
    assert.ok(!orca.calls().some((c) => c[0] === 'terminal' && c[1] === 'show' && c.includes('term_old')), 'the saved member is enough: the dead handle is not looked up')
    // A second run of the same command: already bound, nothing changes.
    const again = runResume(fixture, orca, 'term_new')
    assert.match(again.stdout, /Already coordinating run_1\./)
    assert.equal(orca.calls().filter((c) => c[1] === 'run-use').length, 1)
  } finally { rmSync(fixture.home, { recursive: true }); rmSync(orca.dir, { recursive: true }) }
})

test("resume (fake Orca): another coordinator's run is never taken, and Nothing to resume says why", () => {
  const fixture = coordinatorHome('acme', ['term_old'])
  const other = join(fixture.home, 'orca', 'coordinators', 'mono')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, 'coordinator.json'), JSON.stringify({ name: 'mono', repos: ['mono'], sessions: { version: 1, current: 'm', members: [{ id: 'm', workspaceId: 'w', workspacePath: other, orcaSession: 's', agentType: 'claude', title: 'mono', paneKey: 'p', terminals: ['term_mono'] }] } }))
  const orca = fakeOrcaCli({
    terminals: [{ handle: 'term_new' }],
    // Even with Orca's record of the other coordinator's terminal pointing here, the saved sessions decide.
    shown: { term_mono: { handle: 'term_mono', worktreePath: fixture.dir } },
    runs: [{ id: 'run_mono', objective: 'Mono work', coordinator_handle: 'term_mono' }, { id: 'run_done', objective: 'Old work', coordinator_handle: 'term_old' }],
    workers: { run_mono: [{ dispatchId: 'w', taskId: 't', terminal: 'term_w', terminalState: 'retained', state: 'abandoned' }] },
    tasks: { run_mono: [{ id: 't', status: 'ready' }], run_done: [{ id: 'd', status: 'completed' }] }
  })
  try {
    const out = runResume(fixture, orca, 'term_new')
    assert.equal(out.status, 0, out.stderr)
    assert.match(out.stdout, /Nothing to resume: none of the 2 runs Orca lists is this coordinator's with open work\./)
    assert.match(out.stdout, /run_done  Old work: this coordinator's \(from term_old, a saved session of this coordinator\), but it has no open work/)
    assert.match(out.stdout, /Other runs: 1 belong to other coordinators\./)
    assert.equal(orca.state().current ?? null, null)
    assert.ok(!orca.calls().some((c) => c[1] === 'run-use'))
  } finally { rmSync(fixture.home, { recursive: true }); rmSync(orca.dir, { recursive: true }) }
})

test('resume preserves an existing binding and refuses an unreadable binding before searching for another run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-resume-'))
  try {
    const cli = fileURLToPath(new URL('../skills/orca-flow/scripts/orca-flow.mjs', import.meta.url))
    writeFileSync(join(dir, 'orca'), '#!/bin/sh\n[ "$*" = "orchestration run-current --json" ] || exit 2\necho "$FIXTURE_CURRENT"\n', { mode: 0o700 })
    for (const result of [{ runId: 'run-held' }, {}]) {
      const proc = spawnSync(process.execPath, [cli, 'resume'], { encoding: 'utf8',
        env: { ...process.env, ORCA_CLI_BIN_DIR: dir, ORCA_TERMINAL_HANDLE: 'fixture', FIXTURE_CURRENT: JSON.stringify({ ok: true, result }) } })
      assert.equal(proc.status, result.runId ? 0 : 1)
      assert.match(proc.stdout + proc.stderr, result.runId ? /Already coordinating run-held/ : /could not verify/)
    }
  } finally { rmSync(dir, { recursive: true }) }
})

test('a lead is known from the role line its coordinator gives it', () => {
  assert.equal(roleOf('Your role: lead. Load the orca-flow skill and follow roles/lead.md.\nShip the checkout', []), 'lead')
  assert.equal(roleOf('=== TASK === Dispatch id ctx_1: fix the button', []), 'worker')
  assert.equal(roleOf('help me with this bug', []), 'solo')
})

test("the queue points to a lead's chat without its question, and shows a coordinator's own ask", () => {
  const ask = (asker, name, ask) => ({ worktree: `wt-${name}`, name: `repo/${name}`, priority: 'P2', state: 'done', title: name, needs: { type: 'decision', ask, options: ['Allow it', 'Block it'] }, asker, effort: 'quick', since: 'ran the tests', goal: null })
  const lead = formatQueue({ scope: 'all', waiting: [ask('lead', 'checkout', 'May a manager save No budget?')], working: [] })
  assert.match(lead, /repo\/checkout: checkout\n   the lead waits on your pick \(quick\) · answer in its chat \(or Up next\)\n   since: ran the tests\n   open: wt-checkout/)
  assert.doesNotMatch(lead, /No budget|Allow it|Block it|options:/, "a lead's question and options are not printed for a coordinator to restate")
  const own = formatQueue({ scope: 'all', waiting: [ask('coordinator', 'home', 'Can I stop the idle dev server?')], working: [] })
  assert.match(own, /repo\/home: home\n   decision \(quick\): Can I stop the idle dev server\?\n   options: Allow it \| Block it/, "a coordinator's own ask is answered here")
})

test('bots: a project sees its coordinator\'s bots and the Personal ones, each with the exact send command', () => {
  const listed = [
    { id: 'q', name: 'super-agent-live-qa', specialty: 'Live **regression** sentinel for `super-core-01`.' },
    { id: 'r', name: 'Replies you owe' },
    { id: 't', name: 'tayfa-qa', paused: true },
    { name: 'stray' }
  ]
  const folders = [{ folder: 'replies-you-owe', path: '/b/replies-you-owe', id: 'r', name: 'Replies you owe', avatar: null, soul: '# Replies you owe\n\nReminds you of replies you still owe.\n' }]
  const coordinators = [
    { key: 'super-agent-coordinator', repos: ['super-agent', 'super-agent-infra'], bots: ['SUPER-AGENT-LIVE-QA'] },
    { key: 'tayfa', repos: ['tayfa'], bots: ['tayfa-qa'] },
    { key: 'lean', repos: ['lean-lab'], bots: ['super-agent-live-qa'] }
  ]
  const forRepo = botDirectory({ listed, folders, coordinators, repo: 'Super-Agent' })
  assert.deepEqual(forRepo.map((b) => [b.name, b.coordinator, b.crossProject]), [
    ['super-agent-live-qa', 'super-agent-coordinator', false],
    ['Replies you owe', null, true],
    ['stray', null, true]
  ], 'the first coordinator keeps a bot two list; another project\'s bot stays out')
  assert.equal(forRepo[0].purpose, 'Live regression sentinel for super-core-01.')
  assert.equal(forRepo[1].purpose, 'Reminds you of replies you still owe.', 'from SOUL.md, its folder found by id')
  assert.equal(forRepo[0].delegate, 'orca orchestration send --to bot:super-agent-live-qa --chat new --type handoff --subject "<outcome>" --body "<spec>"')
  assert.equal(forRepo[0].ask, 'orca orchestration send --to bot:super-agent-live-qa --chat new --type question --subject "<question>" --body "<details>"')
  assert.match(forRepo[1].delegate, /--to 'bot:Replies you owe' --chat new --type handoff/, 'a name with spaces is quoted for the shell')
  const all = botDirectory({ listed, folders, coordinators })
  assert.deepEqual(all.map((b) => [b.name, b.coordinator, b.paused]), [['super-agent-live-qa', 'super-agent-coordinator', false], ['tayfa-qa', 'tayfa', true], ['Replies you owe', null, false], ['stray', null, false]])
  const anyProject = botDirectory({ listed, folders, coordinators: [{ key: 'main', repos: [], bots: ['replies-you-owe'] }], repo: 'shop' })
  assert.equal(anyProject.find((b) => b.name === 'Replies you owe').coordinator, 'main', 'matched by folder; a coordinator with no repos takes every project')
  const text = formatBots({ repo: 'super-agent', bots: forRepo })
  assert.match(text, /^Bots for super-agent:\n\nsuper-agent-coordinator:\n  super-agent-live-qa: Live regression sentinel/)
  assert.match(text, /Personal \(cross-project\):\n  Replies you owe: Reminds you/)
  assert.match(formatBots({ repo: 'shop', bots: [] }), /No bots for shop/)
})

// A disposable paired runtime: a fake `orca` on ORCA_CLI_BIN_DIR that answers this machine's and
// one paired host's (caca's) read-only commands, logs every call, and fails anything else.
const FAKE_ORCA = (node) => `#!${node}
const fs = require('fs')
const args = process.argv.slice(2).filter((a) => a !== '--json')
fs.appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(args) + '\\n')
const GiB = 1024 ** 3
const remote = args.includes('--environment')
if (remote && args[args.indexOf('--environment') + 1] !== 'env-caca') return fail('Unknown environment')
const caps = ['orchestration.federation.v1'].concat(remote ? [] : ['orchestration.peer-mail.v1', 'orchestration.remote-owned-workers.v1', 'orchestration.worker-auto-release.v1', 'orchestration.worker-keep-open.v1'])
const what = args.slice(0, 2).join(' ')
const answers = {
  'environment list': { environments: [{ id: 'env-caca', name: 'caca', runtimeId: 'rt', endpoints: [{ url: 'ws://10.1.2.3:7777' }] }] },
  'status --environment': { runtime: { reachable: true, connectionState: 'connected', appVersion: '1.4.232', capabilities: caps } },
  status: { runtime: { reachable: true, connectionState: 'connected', appVersion: '1.4.263', capabilities: caps } },
  'worktree ps': { worktrees: remote ? [{ worktreeId: 'r::/home/a', hostId: 'local', agents: [{ paneKey: 'p1' }] }] : [{ worktreeId: 'l::/a', agents: [] }, { worktreeId: 'l::/b', agents: [] }] },
  'agent installed': { agents: [{ id: 'claude' }, { id: 'codex' }] },
  'diagnostics memory': remote ? { host: { totalMemory: 16 * GiB, availableMemory: 8 * GiB }, worktrees: [{ sessions: [{ paneKey: 'p1', memory: 0.5 * GiB }] }] } : { host: { totalMemory: 64 * GiB, availableMemory: 20 * GiB }, worktrees: [] },
  'repo show': remote && (args.includes('name:mono') || args.includes('mono')) ? { repo: { id: 'r', displayName: 'mono' } } : null
}
const result = answers[what] !== undefined ? answers[what] : answers[args[0]]
if (!result) return fail('not in the fixture: ' + args.join(' '))
console.log(JSON.stringify({ ok: true, result }))
function fail(message) { console.log(JSON.stringify({ ok: false, error: { code: 'fixture', message } })); process.exit(1) }
`.replace(/^(const fs)/m, '(() => {\n$1') + '})()\n'

test('end to end: `orca-flow dispatch --on caca --dry-run` and `orca-flow hosts` against a fake orca start nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-hosts-'))
  try {
    const cli = fileURLToPath(new URL('../skills/orca-flow/scripts/orca-flow.mjs', import.meta.url))
    writeFileSync(join(dir, 'orca'), FAKE_ORCA(process.execPath), { mode: 0o700 })
    // Model discovery from the cache, so no real agent CLI runs (Codex home unknown: key null).
    writeFileSync(join(dir, 'models-cache.json'), JSON.stringify({ at: Date.now(), key: null, avail: { agents: ['claude', 'codex'], models: { claude: null, codex: null } } }))
    const log = join(dir, 'calls.jsonl')
    const env = { ...process.env, ORCA_CLI_BIN_DIR: dir, ORCA_FLOW_DIR: dir, FAKE_ORCA_LOG: log }
    const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ features: { hosts: true } }))

    const dry = run('dispatch', '--on', 'caca', '--dry-run', '--role', 'lead', '--kind', 'simple', '--worktree', 'new-top-level', '--repo', 'name:mono', '--spec', 'x')
    assert.equal(dry.status, 0, dry.stderr)
    const lines = dry.stdout.trim().split('\n')
    assert.equal(lines[0], 'Would start on Claude (default model) on caca — provider default model (none set for leads)')
    assert.equal(lines[1], "capacity: ok (caca's verdict: 6 GB free there after a 2 GB margin, 8 of 16 GB available; this machine's memory is not part of it)")
    assert.match(lines[2], /^caca: Orca 1\.4\.232\. The model is not verified there/)
    // A lead is kept open by default; caca's Orca does not list keep-open, so the dry run says so.
    assert.equal(lines[3], "note: caca's Orca does not list orchestration.worker-keep-open.v1, so --keep-open may not hold there.")
    assert.equal(lines[4], `${join(dir, 'orca')} orchestration worker-start --on env-caca --worktree new-top-level --spec x --repo name:mono --keep-open --agent claude --json`)

    const hosts = run('hosts')
    assert.equal(hosts.status, 0, hosts.stderr)
    assert.match(hosts.stdout, /^This machine and 1 paired host:\nthis machine: reachable · Orca 1\.4\.263 · RAM 20 of 64 GB available · 2 worktrees\n {2}agents: claude, codex\ncaca: reachable · Orca 1\.4\.232 · RAM 8 of 16 GB available · 1 worktree · takes remote workers\n/)
    assert.doesNotMatch(dry.stdout + hosts.stdout, /10\.1\.2\.3/)

    const unknown = run('dispatch', '--on', 'nope', '--role', 'lead', '--worktree', 'new-top-level', '--repo', 'name:mono', '--spec', 'x')
    assert.equal(unknown.status, 3)
    assert.match(unknown.stderr, /no paired host "nope"\. Paired hosts: caca\./)
    const worker = run('dispatch', '--on', 'caca', '--role', 'worker', '--worktree', 'new-top-level', '--repo', 'name:mono', '--spec', 'x')
    assert.equal(worker.status, 1)
    assert.equal(worker.stderr.trim(), 'Only a lead starts on a paired host: a coordinator starts the lead there (--role lead), and its workers run with it.')
    const cap = run('capacity', '--on', 'caca', '--repo', 'mono')
    assert.equal(cap.status, 0, cap.stderr)
    assert.match(cap.stdout, /^host: caca .*\nverdict: ok\nfree: 6 GB/)

    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(calls.filter((a) => a[1] === 'worker-start').length, 0, 'nothing started')
    for (const a of calls) assert.match(a.slice(0, 2).join(' '), /^(environment list|status|worktree ps|agent installed|diagnostics memory|repo show|account list)/, 'read-only commands only')
  } finally { rmSync(dir, { recursive: true }) }
})

test('Paired hosts switch off: `hosts`, `dispatch --on` and `capacity --on` refuse with one line and exit 1, touching no Orca', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-hosts-off-'))
  try {
    const cli = fileURLToPath(new URL('../skills/orca-flow/scripts/orca-flow.mjs', import.meta.url))
    const log = join(dir, 'calls.jsonl')
    writeFileSync(join(dir, 'orca'), FAKE_ORCA(process.execPath), { mode: 0o700 })
    const env = { ...process.env, ORCA_CLI_BIN_DIR: dir, ORCA_FLOW_DIR: dir, FAKE_ORCA_LOG: log }
    const line = 'Paired hosts is off (Orca Flow Settings → Features); nothing started.'
    for (const config of [null, { features: { hosts: false } }, { features: { hosts: 'true' } }]) {
      if (config) writeFileSync(join(dir, 'config.json'), JSON.stringify(config))
      for (const args of [['hosts'], ['dispatch', '--on', 'caca', '--role', 'lead', '--worktree', 'new-top-level', '--repo', 'name:mono', '--spec', 'x'], ['capacity', '--on', 'caca']]) {
        const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env })
        assert.equal(r.status, 1, args.join(' '))
        assert.equal(r.stderr.trim(), line)
        assert.equal(r.stdout, '')
      }
    }
    assert.equal(existsSync(log), false, 'no orca command ran')
  } finally { rmSync(dir, { recursive: true }) }
})
