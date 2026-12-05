#!/usr/bin/env node
// An Orca restart, outside Orca: do interrupted leads stay visible, under the right coordinator, while
// Orca's inventory settles, and does nothing saved get overwritten meanwhile?
//
//   node scripts/restart-check.mjs           run every step; exit 1 when a check fails
//   node scripts/restart-check.mjs --json    also print what each step's snapshot showed
//
// 1. A throwaway HOME holds what was saved before the restart: two coordinators (acme, mono) with saved
//    session terminals, the lead ledger (~/.orca-flow/leads.json: run, task, path, branch, conversation),
//    the leads the sidebar showed (leads-shown.json), an umbrella link and a workstream card with a pending
//    decision. Nothing is read from or written to the real HOME.
// 2. A child process with HOME set to it runs the worker's own snapshot() (src/worker.ts), with
//    child_process stubbed so nothing reaches the live Orca. A fake Orca CLI answers in steps, as Orca does
//    while it starts: ps failing (cold), everything empty, one run listed (partial), every run listed
//    (settled), then one lead restored. Each step advances a fake clock past the lineage and lost-lead
//    retry intervals, takes a snapshot (which starts the background reads), waits for them, and checks the
//    next snapshot and the panel's rendering of it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TODAY = new Date().toISOString().slice(0, 10)
const RESTART_ERROR = 'The assigned worker terminal is no longer live after orchestration recovery.'

// ---------- step 2, in the child ----------
if (process.argv[2] === '--steps') {
  const { createRequire, syncBuiltinESMExports } = await import('node:module')
  const cp = createRequire(import.meta.url)('node:child_process')
  const refuse = () => { throw new Error('blocked: the restart check never runs a command') }
  cp.execFileSync = refuse
  cp.execSync = refuse
  cp.spawnSync = refuse
  cp.spawn = refuse
  /** What Orca answers at the current step (set below). */
  let orcaNow = { terminals: [], runs: [], workers: {}, tasks: {} }
  const recent = new Date(Date.now() - 10 * 60_000).toISOString()
  const shown = (w) => ({
    dispatch: { id: w.dispatchId, runId: w.runId, taskId: w.taskId, assigneePaneKey: w.pane, status: w.workerState === 'succeeded' ? 'completed' : 'failed', lastFailure: w.workerState === 'abandoned' ? RESTART_ERROR : null },
    worker: { state: w.workerState, stage: w.workerState === 'abandoned' ? 'terminal_missing' : 'done', lastError: w.workerState === 'abandoned' ? RESTART_ERROR : null, updatedAt: recent, worktreeId: w.resource?.worktreeId, startOptions: { agent: w.agent } }
  })
  const answer = (args) => {
    const flag = (f) => args[args.indexOf(f) + 1]
    const verb = args.slice(0, 2).join(' ')
    const all = () => Object.values(orcaNow.workers).flat()
    switch (verb) {
      case 'terminal list': return { terminals: orcaNow.terminals }
      case 'orchestration run-list': return { runs: orcaNow.runs }
      case 'orchestration worker-list': {
        const rows = orcaNow.workers[flag('--run')] ?? []
        return { workers: args.includes('--terminal-state') ? rows.filter((w) => w.terminalState === 'retained') : rows, page: { hasMore: false } }
      }
      case 'orchestration worker-show': { const w = all().find((x) => x.dispatchId === flag('--dispatch')); return w ? shown(w) : undefined }
      case 'orchestration task-list': return { tasks: orcaNow.tasks[flag('--run')] ?? [] }
      case 'orchestration dispatch-show': { const w = all().filter((x) => x.taskId === flag('--task')).at(-1); return w ? { dispatch: { id: w.dispatchId } } : undefined }
      default: return undefined
    }
  }
  cp.execFile = (file, args, ...rest) => {
    const cb = rest.find((a) => typeof a === 'function')
    const result = Array.isArray(args) ? answer(args.filter((a) => a !== '--json')) : undefined
    setImmediate(() => (result ? cb?.(null, JSON.stringify({ ok: true, result }), '') : cb?.(new Error(`fake orca: no answer for ${args?.join(' ')}`), '', '')))
    return { on() {}, kill() {}, stdin: null }
  }
  cp.exec = cp.execFile
  syncBuiltinESMExports()
  process.removeAllListeners('warning')

  const home = process.env.HOME
  // The leads' worktrees, made on disk in step 1: a lead whose worktree is gone is never offered.
  const fx = join(home, 'fixture')
  const data = join(home, '.orca-flow')
  const src = (f) => pathToFileURL(join(ROOT, f)).href
  const worker = await import(src('src/worker.ts'))
  const { render, emptyUi } = await import(src('src/view.ts'))
  let clock = 1_000_000
  worker.lostSeam.now = () => clock
  // Each step moves the clock a minute; the settle cap (lostScanSettled) is checked on its own in the tests.
  worker.lostSeam.settleMs = 60 * 60_000
  worker.remoteHold.now = () => clock
  const logs = []
  const workspaces = [{ id: 'folder-acme', kind: 'folder', name: 'acme', path: join(home, 'orca', 'coordinators', 'acme'), branch: '', hostId: 'local' }]
  const orca = { host: { call: async (name) => (name === 'workspace.list' ? { workspaces, truncated: false } : null) }, log: (m) => logs.push(m), panels: { post() {} } }
  const coord = (name) => join(home, 'orca', 'coordinators', name)
  const coordinatorRow = (name, pane, session) => ({ path: coord(name), displayName: name, repo: name, liveTerminalCount: 1, agents: [{ paneKey: pane, orcaSessionId: session, agentType: 'claude', state: 'done', hasLivePty: true, conversationName: `${name} coordinator` }] })
  const checkout = (agents = []) => ({ identity: { key: 'wt-checkout' }, path: `${fx}/acme/checkout`, displayName: 'checkout', repo: 'acme', branch: 'refs/heads/checkout-rewrite', liveTerminalCount: agents.length, lastActivityAt: Date.now(), agents })
  const build = { identity: { key: 'wt-build' }, path: `${fx}/mono/build`, displayName: 'build', repo: 'mono', branch: 'refs/heads/build-fix', liveTerminalCount: 0, lastActivityAt: Date.now(), agents: [] }
  // The workers Orca's restart recovery left: abandoned with their terminal retained (a lead kept open), or finished.
  const lead = (dispatchId, runId, taskId, pane, agent, worktreeId, workerState = 'abandoned') => ({
    dispatchId, runId, taskId, pane, agent, workerState, terminalState: workerState === 'abandoned' ? 'retained' : 'released', agentTerminalHandle: `term-${dispatchId}`,
    resource: { ownershipState: 'owned', retainedReason: 'user_requested', worktreeId, endpointId: 'rt-before' }, projection: { stage: { detail: workerState === 'abandoned' ? 'terminal_missing' : 'done' }, parent: null }
  })
  const L1 = lead('ctx_L1', 'run_1', 'task_1', 'tab-L1:1', 'claude', `repo-acme::${fx}/acme/checkout`)
  const L4 = lead('ctx_L4', 'run_1', 'task_4', 'tab-L4:1', 'claude', `repo-acme::${fx}/acme/docs`, 'succeeded')
  const L2 = lead('ctx_L2', 'run_2', 'task_2', 'tab-L2:1', 'codex', `repo-mono::${fx}/mono/build`)
  const runs = { run_1: { id: 'run_1', objective: 'Ship the checkout', coordinator_handle: 'term-acme-old' }, run_2: { id: 'run_2', objective: 'Fix the build', coordinator_handle: 'term-mono-old' } }
  const tasks = { run_1: [{ id: 'task_1', status: 'ready', title: 'Checkout rewrite lead' }, { id: 'task_4', status: 'completed', title: 'Docs lead' }], run_2: [{ id: 'task_2', status: 'ready', title: 'Mono build lead' }] }
  const acmeTerminal = { handle: 'term-acme-new', tabId: 'tab-acme', leafId: '1' }
  const monoTerminal = { handle: 'term-mono-new', tabId: 'tab-mono', leafId: '1' }

  const files = () => ({ leads: readFileSync(join(data, 'leads.json'), 'utf8'), umbrellas: readFileSync(join(data, 'umbrellas.json'), 'utf8'), card: readFileSync(join(data, 'cards', 'wt-checkout.json'), 'utf8'), shown: readFileSync(join(data, 'leads-shown.json'), 'utf8') })
  const before = files()
  const wait = () => new Promise((r) => setTimeout(r, 150))
  const view = (snap) => {
    const lost = (snap.lostLeads ?? []).map((l) => ({ id: l.dispatchId, coordinator: l.coordinator, checking: Boolean(l.checking), resumable: l.resumable ?? null, restorable: Boolean(l.sender) && !l.checking, branch: l.branch ?? null, taskId: l.taskId }))
    const html = render(snap, { ...emptyUi(), sleepingOpen: true }).main
    const card = snap.rows.find((r) => r.id === 'identity:wt-checkout')?.card ?? null
    return { source: snap.source, ready: snap.ready ?? null, lost, html, card }
  }
  /** One step: Orca answers `state`, ps answers `ps`; the clock moves past every retry interval. */
  const step = async (state, ps) => {
    orcaNow = state
    clock += 61_000
    await worker.snapshot(orca, ps, () => {}, false, () => null)
    await wait()
    await worker.snapshot(orca, ps, () => {}, false, () => null)
    await wait()
    return view(await worker.snapshot(orca, ps, () => {}, false, () => null))
  }
  const out = {}
  const failPs = () => Promise.reject(new Error('orca CLI not ready'))
  // Cold: ps fails (the CLI is not ready) and Orca lists nothing yet.
  out.cold = await step({ terminals: [], runs: [], workers: {}, tasks: {} }, failPs)
  out.coldFiles = files()
  // Empty: ps answers with no worktrees; Orca's run and terminal lists are empty.
  out.empty = await step({ terminals: [], runs: [], workers: {}, tasks: {} }, () => Promise.resolve([]))
  out.emptyFiles = files()
  // Partial: acme's coordinator is open again; Orca lists run_1 only (run_2 answers later).
  const partialPs = [coordinatorRow('acme', 'tab-acme:1', 'conv-acme'), checkout()]
  out.partial = await step({ terminals: [acmeTerminal], runs: [runs.run_1], workers: { run_1: [L1, L4] }, tasks }, () => Promise.resolve(partialPs))
  out.partialFiles = files()
  // Settled: every run listed.
  const settledPs = [...partialPs, coordinatorRow('mono', 'tab-mono:1', 'conv-mono'), build]
  out.settled = await step({ terminals: [acmeTerminal, monoTerminal], runs: [runs.run_1, runs.run_2], workers: { run_1: [L1, L4], run_2: [L2] }, tasks }, () => Promise.resolve(settledPs))
  out.settledFiles = files()
  // Restored: Restore brought L1 back as ctx_L1b (the ledger says so, as Restore writes it) and it runs again;
  // the last scan still lists L1 until its next read.
  const ledger = JSON.parse(readFileSync(join(data, 'leads.json'), 'utf8'))
  ledger.ctx_L1 = { ...ledger.ctx_L1, restoredAs: 'ctx_L1b', links: ['ctx_L1', 'ctx_L1b'] }
  writeFileSync(join(data, 'leads.json'), JSON.stringify(ledger, null, 2))
  const L1b = { ...lead('ctx_L1b', 'run_1', 'task_1b', 'tab-L1b:1', 'claude', `repo-acme::${fx}/acme/checkout`), workerState: 'working', terminalState: 'active', terminal: 'term-L1b' }
  const restoredPs = [settledPs[0], checkout([{ paneKey: 'tab-L1b:1', orcaSessionId: 'conv-L1', agentType: 'claude', state: 'working', hasLivePty: true, conversationName: 'Checkout rewrite lead' }]), ...settledPs.slice(2)]
  out.restored = await step({ terminals: [acmeTerminal, monoTerminal, { handle: 'term-L1b', tabId: 'tab-L1b', leafId: '1' }], runs: [runs.run_1, runs.run_2], workers: { run_1: [L1, L4, L1b], run_2: [L2] }, tasks }, () => Promise.resolve(restoredPs))
  out.restoredRow = (await worker.snapshot(orca, () => Promise.resolve(restoredPs), () => {}, false, () => null)).rows.flatMap((r) => r.agents).find((a) => a.paneKey === 'tab-L1b:1')?.coordinator ?? null
  out.before = before
  out.logs = logs
  process.stdout.write(JSON.stringify(out))
  process.exit(0)
}

// ---------- step 1: the fixture HOME ----------
const home = mkdtempSync(join(tmpdir(), 'orca-flow-restart-'))
const data = join(home, '.orca-flow')
const coordinators = join(home, 'orca', 'coordinators')
// The leads' worktrees are on disk, as a real checkout is (a lead whose worktree is gone is never offered).
const fx = join(home, 'fixture')
for (const wt of ['acme/checkout', 'acme/docs', 'acme/platform', 'mono/build']) mkdirSync(join(fx, wt), { recursive: true })
const coordinator = (name, oldTerminal) => {
  const dir = join(coordinators, name)
  mkdirSync(dir, { recursive: true })
  const member = { id: JSON.stringify([`folder-${name}`, 'session', `conv-${name}`]), workspaceId: `folder-${name}`, workspacePath: dir, orcaSession: `conv-${name}`, agentType: 'claude', title: `${name} coordinator`, paneKey: `tab-${name}:1`, terminals: [oldTerminal] }
  writeFileSync(join(dir, 'coordinator.json'), JSON.stringify({ name, repos: [name], sessions: { version: 1, current: member.id, members: [member] } }, null, 2))
}
coordinator('acme', 'term-acme-old')
coordinator('mono', 'term-mono-old')
const entry = (dispatchId, o) => ({ dispatchId, coordinatorHandle: null, coordinatorPane: null, orcaSession: null, seen: TODAY, ...o })
const ledger = {
  ctx_L1: entry('ctx_L1', { runId: 'run_1', taskId: 'task_1', coordinator: 'acme', coordinatorHandle: 'term-acme-old', coordinatorPane: 'tab-acme:1', title: 'Checkout rewrite lead', agentType: 'claude', path: `${fx}/acme/checkout`, branch: 'checkout-rewrite', paneKey: 'tab-L1:1', orcaSession: 'conv-L1', conversation: { agent: 'claude', id: 'claude-L1' } }),
  ctx_L2: entry('ctx_L2', { runId: 'run_2', taskId: 'task_2', coordinator: 'mono', coordinatorHandle: 'term-mono-old', coordinatorPane: 'tab-mono:1', title: 'Mono build lead', agentType: 'codex', path: `${fx}/mono/build`, branch: 'build-fix', paneKey: 'tab-L2:1', orcaSession: 'conv-L2' }),
  ctx_L4: entry('ctx_L4', { runId: 'run_1', taskId: 'task_4', coordinator: 'acme', title: 'Docs lead', agentType: 'claude', path: `${fx}/acme/docs`, paneKey: 'tab-L4:1', orcaSession: 'conv-L4' }),
  ctx_U: entry('ctx_U', { runId: 'run_1', taskId: 'task_u', coordinator: 'acme', title: 'Platform lead', agentType: 'claude', path: `${fx}/acme/platform`, paneKey: 'tab-U:1', orcaSession: 'conv-U' })
}
mkdirSync(join(data, 'cards'), { recursive: true })
writeFileSync(join(data, 'leads.json'), JSON.stringify(ledger, null, 2))
writeFileSync(join(data, 'leads-shown.json'), JSON.stringify({ live: ['ctx_L1', 'ctx_L2', 'ctx_L4', 'ctx_U'], lost: [] }))
writeFileSync(join(data, 'umbrellas.json'), JSON.stringify({ version: 1, links: { ctx_L1: { child: { dispatch: 'ctx_L1', session: 'conv-L1' }, umbrella: { dispatch: 'ctx_U', session: 'conv-U' }, by: 'dispatch', at: `${TODAY}T08:00:00.000Z`, seen: TODAY } } }, null, 2))
writeFileSync(join(data, 'cards', 'wt-checkout.json'), JSON.stringify({ worktree: 'wt-checkout', goal: 'Ship the checkout rewrite', priority: 'P1', needs: { type: 'decision', ask: 'Merge the payment change first?', options: ['Merge it', 'Wait'] }, updatedAt: 1 }, null, 2))

let out
try {
  out = JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--steps'], { env: { ...process.env, HOME: home }, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'inherit'] }))
} catch (e) {
  console.error(`the worker's snapshots failed in the fixture HOME: ${e.message}`)
  rmSync(home, { recursive: true, force: true })
  process.exit(1)
}

const checks = []
const check = (name, fn) => {
  try { fn(); checks.push([name, true]) } catch (e) { checks.push([name, false, e.message]) }
}
const ids = (s) => s.lost.map((l) => l.id).sort()
const one = (s, id) => s.lost.find((l) => l.id === id)

check('cold (ps failing): every lead shown before stays, checking, under the coordinator it was under', () => {
  assert.equal(out.cold.source, 'api')
  assert.deepEqual(ids(out.cold), ['ctx_L1', 'ctx_L2', 'ctx_L4', 'ctx_U'])
  assert.ok(out.cold.lost.every((l) => l.checking && !l.restorable))
  assert.equal(one(out.cold, 'ctx_L1').coordinator, 'acme')
  assert.equal(one(out.cold, 'ctx_L2').coordinator, 'mono')
  assert.match(out.cold.html, /Checking…/)
})
check('empty (Orca lists no runs yet): the same leads stay, checking; none moves or doubles', () => {
  assert.deepEqual(ids(out.empty), ['ctx_L1', 'ctx_L2', 'ctx_L4', 'ctx_U'])
  assert.ok(out.empty.lost.every((l) => l.checking))
  assert.equal(one(out.empty, 'ctx_L1').branch, 'checkout-rewrite', "the ledger's branch is read back")
})
check('partial (run_1 listed): its lead is confirmed and restorable on its own conversation; run_2\'s lead still checking under mono; a finished lead of run_1 goes', () => {
  const l1 = one(out.partial, 'ctx_L1')
  assert.equal(l1.checking, false)
  assert.equal(l1.resumable, true)
  assert.equal(l1.coordinator, 'acme')
  assert.equal(l1.restorable, true, "Restore sends from acme's reopened coordinator pane")
  assert.equal(one(out.partial, 'ctx_L2')?.checking, true)
  assert.equal(one(out.partial, 'ctx_L2')?.coordinator, 'mono')
  assert.equal(one(out.partial, 'ctx_L4'), undefined, 'Orca says it finished: not a lost lead')
  assert.equal(out.partial.card?.goal, 'Ship the checkout rewrite', "the worktree's card is read back")
  assert.equal(out.partial.card?.needs?.ask, 'Merge the payment change first?', 'with its pending decision')
  assert.match(out.partial.html, /Asleep · Restore/)
})
check('settled (every run listed): each lead once, under its coordinator; the one with no recorded conversation says so', () => {
  assert.deepEqual(ids(out.settled), ['ctx_L1', 'ctx_L2'], 'the umbrella lead Orca does not list as lost is not shown as one')
  assert.ok(out.settled.lost.every((l) => !l.checking))
  assert.equal(one(out.settled, 'ctx_L2').coordinator, 'mono')
  assert.equal(one(out.settled, 'ctx_L2').resumable, false)
  assert.match(out.settled.html, /Asleep · chat unknown/)
  assert.match(out.settled.html, /orca-flow dispatch --role lead --task task_2/)
  assert.equal(new Set(out.settled.lost.map((l) => l.id)).size, out.settled.lost.length)
})
check('restored: a lead brought back is shown once, live under acme, not also as lost', () => {
  assert.deepEqual(ids(out.restored), ['ctx_L2'])
  assert.equal(out.restoredRow, 'acme')
})
check('nothing saved is overwritten while Orca settles: ledger, umbrella link and card unchanged until inventory settles', () => {
  for (const at of ['coldFiles', 'emptyFiles']) {
    assert.equal(out[at].leads, out.before.leads, `${at}: leads.json`)
    assert.equal(out[at].umbrellas, out.before.umbrellas, `${at}: umbrellas.json`)
    assert.equal(out[at].card, out.before.card, `${at}: the card`)
    assert.equal(out[at].shown, out.before.shown, `${at}: the shown leads`)
  }
  for (const at of ['partialFiles', 'settledFiles']) {
    assert.equal(out[at].umbrellas, out.before.umbrellas, `${at}: umbrellas.json`)
    assert.equal(out[at].card, out.before.card, `${at}: the card`)
    const leads = JSON.parse(out[at].leads)
    for (const id of ['ctx_L1', 'ctx_L2', 'ctx_L4', 'ctx_U']) assert.deepEqual(leads[id], JSON.parse(out.before.leads)[id], `${at}: ledger entry ${id}`)
  }
  assert.equal(out.partialFiles.shown, out.before.shown, 'partial is not settled: the shown leads stay as they were')
  assert.deepEqual(JSON.parse(out.settledFiles.shown), { live: [], lost: ['ctx_L1', 'ctx_L2'] }, 'settled: what is shown now is saved for the next start')
})

const json = process.argv.includes('--json')
if (json) console.log(JSON.stringify(Object.fromEntries(Object.entries(out).filter(([k]) => !k.endsWith('Files') && k !== 'before').map(([k, v]) => [k, v?.lost ?? v])), null, 2))
for (const [name, ok, why] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     ${why}`}`)
const failed = checks.filter(([, ok]) => !ok).length
console.log(failed ? `restart check: ${failed} of ${checks.length} failed (fixture HOME kept: ${home})` : `restart check: ${checks.length} checks passed`)
if (!failed) rmSync(home, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
