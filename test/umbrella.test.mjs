// node --test test/*.test.mjs
// Umbrella leads from the skill script: `orca-flow dispatch --role lead --umbrella <lead>` and
// `orca-flow umbrella link|unlink|show|notify`, through injected fakes (test/fake-orca.mjs): a
// recording Orca, a fixed lineage and fixed worktree rows. The store goes to each test's temp folder.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeDeps } from './fake-orca.mjs'
import { dispatchCommand, Refused, UsageError } from '../skills/orca-flow/scripts/dispatch.mjs'
import { notifyTarget, resolveLead, umbrellaCommand, UmbrellaUsage } from '../skills/orca-flow/scripts/umbrella.mjs'
import { readUmbrellas } from '../src/umbrella.ts'

const argsOf = (flags, ...positional) => ({ _: positional, ...flags })
const starts = (deps) => deps.calls.filter((c) => c.args[1] === 'worker-start')
const store = (deps) => readUmbrellas(join(deps.dir, 'umbrellas.json'))
const LEAD = { role: 'lead', worktree: 'new-top-level', repo: 'id:r1', name: 'acme-4354', 'keep-open': true, 'task-title': 'ACME-4354 print margins', spec: 'Your role: lead.' }

/** The acme coordinator's run: the triage lead (pane triage, term_triage) and two build leads. */
const LINEAGE = {
  paneOf: new Map([['term_triage', 'triage'], ['term_4354', 'b4354'], ['term_4286', 'b4286']]),
  dispatchIdOf: new Map([['triage', 'ctx_triage'], ['b4354', 'ctx_4354'], ['b4286', 'ctx_4286']]),
  attemptOf: new Map([['triage', { dispatchId: 'ctx_triage', runId: 'run_1', taskId: 'task_triage', keptOpen: true }]])
}
const agent = (paneKey, title, over = {}) => ({ paneKey, title, orcaSession: `s-${paneKey}`, state: 'working', live: true, ...over })
const ROWS = [
  { repo: 'acme', name: 'acme', pr: null, agents: [agent('triage', 'Northwind print feedback triage')] },
  { repo: 'mono', name: 'acme-4354', pr: { number: 6400, url: 'https://x/6400', state: 'open', checks: 'pending' }, agents: [agent('b4354', 'ACME-4354 print margins')] },
  { repo: 'mono', name: 'acme-4286', pr: null, agents: [agent('b4286', 'ACME-4286 logo size', { state: 'waiting' })] }
]
/** Fake machine with the lineage and rows the umbrella commands read; `pane` is the terminal it runs in. */
function umbrellaDeps({ pane, orca, ...rest } = {}) {
  const deps = fakeDeps({ orca, ...rest })
  let reads = 0
  Object.assign(deps, {
    lineage: async () => { reads++; deps.lineageReads = reads; return LINEAGE },
    rows: async () => ROWS,
    env: pane ? { ORCA_AGENT_PANE: pane, ORCA_TERMINAL_HANDLE: `term_${pane === 'triage' ? 'triage' : pane.slice(1)}` } : {}
  })
  return deps
}

test('dispatch --umbrella links the new lead under the asking lead once Orca confirms the start', async () => {
  const deps = umbrellaDeps()
  assert.equal(await dispatchCommand(argsOf({ ...LEAD, umbrella: 'ctx_triage' }, 'dispatch'), deps), 0)
  assert.ok(!starts(deps)[0].args.includes('--umbrella'), 'not a worker-start flag')
  assert.match(deps.output[0], /^Started ctx_1 on .*\n.*\numbrella: ctx_1 is linked under ctx_triage$/s)
  assert.deepEqual(store(deps).links.ctx_1, { child: { dispatch: 'ctx_1', session: null }, umbrella: { dispatch: 'ctx_triage', session: null }, by: 'dispatch', at: '2026-11-22T10:00:00.000Z', seen: '2026-11-22' })
  assert.equal(deps.lineageReads, undefined, 'a dispatch id needs no lookup')
  // The asking lead named by its terminal handle (the `from` of its ask) or task id.
  const byTerm = umbrellaDeps()
  await dispatchCommand(argsOf({ ...LEAD, umbrella: 'term_triage', json: true }, 'dispatch'), byTerm)
  assert.deepEqual(store(byTerm).links.ctx_1.umbrella, { dispatch: 'ctx_triage', session: 's-triage' })
  assert.equal(JSON.parse(byTerm.output[0]).umbrella, 'umbrella: ctx_1 is linked under ctx_triage')
  const byTask = umbrellaDeps()
  await dispatchCommand(argsOf({ ...LEAD, umbrella: 'task_triage' }, 'dispatch'), byTask)
  assert.equal(store(byTask).links.ctx_1.umbrella.dispatch, 'ctx_triage')
})

test('dispatch refuses --umbrella for a worker, without a value, or naming no lead; nothing starts', async () => {
  const deps = umbrellaDeps()
  await assert.rejects(dispatchCommand(argsOf({ role: 'worker', worktree: 'current', spec: 's', umbrella: 'ctx_triage' }, 'dispatch'), deps), (e) => e instanceof UsageError && /--umbrella is for --role lead/.test(e.message))
  await assert.rejects(dispatchCommand(argsOf({ ...LEAD, umbrella: true }, 'dispatch'), deps), /--umbrella needs the asking lead/)
  await assert.rejects(dispatchCommand(argsOf({ ...LEAD, umbrella: 'term_gone' }, 'dispatch'), deps), (e) => e instanceof UsageError && /--umbrella: No open terminal term_gone/.test(e.message))
  await assert.rejects(dispatchCommand(argsOf({ ...LEAD, umbrella: 'checkout' }, 'dispatch'), deps), /"checkout" names no lead/)
  assert.equal(starts(deps).length, 0)
  assert.equal(existsSync(join(deps.dir, 'umbrellas.json')), false)
  // --dry-run says so and links nothing.
  const dry = umbrellaDeps()
  await dispatchCommand(argsOf({ ...LEAD, umbrella: 'ctx_triage', 'dry-run': true }, 'dispatch'), dry)
  assert.match(dry.output[0], /umbrella: would link the new lead under ctx_triage$/)
  assert.equal(existsSync(join(dry.dir, 'umbrellas.json')), false)
})

const REQ = '0b8f3c1e-2d4a-4e6f-8a9b-1c2d3e4f5a6b'
const unknownStart = () => Object.assign(new Error('start: timed out waiting for the agent'), { result: { state: 'outcome_unknown', dispatchId: 'ctx_u', taskId: 'task_u' }, data: { orchestrationRequestId: REQ } })

test('an unknown start (exit 4) links nothing; its replay links it once, also when the re-run omits --umbrella', async () => {
  let first = true
  const deps = umbrellaDeps({ orca: async (args) => {
    if (args[1] === 'worker-start' && first) { first = false; throw unknownStart() }
  } })
  await assert.rejects(dispatchCommand(argsOf({ ...LEAD, umbrella: 'ctx_triage' }, 'dispatch'), deps), (e) => e instanceof Refused && e.code === 4)
  assert.equal(existsSync(join(deps.dir, 'umbrellas.json')), false, 'not confirmed: not linked')
  assert.deepEqual(JSON.parse(readFileSync(join(deps.dir, 'pending-starts.json'), 'utf8'))[REQ].umbrella, { dispatch: 'ctx_triage', session: null })
  assert.equal(await dispatchCommand(argsOf(LEAD, 'dispatch'), deps), 0)
  assert.match(deps.output.at(-1), /^Replayed request .*\numbrella: ctx_1 is linked under ctx_triage$/s)
  assert.deepEqual(Object.keys(store(deps).links), ['ctx_1'])

  // The next identical command finds the earlier start running in Orca: linked then, once.
  let again = true
  const running = umbrellaDeps({ dispatches: { ctx_u: 'dispatched' }, orca: async (args) => {
    if (args[1] === 'worker-start' && again) { again = false; throw unknownStart() }
  } })
  await assert.rejects(dispatchCommand(argsOf({ ...LEAD, umbrella: 'ctx_triage' }, 'dispatch'), running), (e) => e.code === 4)
  assert.equal(await dispatchCommand(argsOf({ ...LEAD, umbrella: 'ctx_triage' }, 'dispatch'), running), 0)
  assert.match(running.output.at(-1), /^Already started: .*\numbrella: ctx_u is linked under ctx_triage$/s)
  assert.equal(starts(running).length, 1, 'never a second start')
  assert.deepEqual(Object.keys(store(running).links), ['ctx_u'])
})

test('umbrella link, unlink and show from the CLI; a loop is refused', async () => {
  const deps = umbrellaDeps({ pane: 'triage' })
  assert.equal(await umbrellaCommand(argsOf({ under: 'current' }, 'umbrella', 'link', 'ctx_4354'), deps), 0)
  assert.equal(await umbrellaCommand(argsOf({ under: 'ctx_triage' }, 'umbrella', 'link', 'term_4286'), deps), 0)
  assert.match(deps.output[0], /^Linked ctx_4354 under current\./)
  assert.deepEqual(store(deps).links.ctx_4354.umbrella, { dispatch: 'ctx_triage', session: 's-triage' })
  assert.equal(store(deps).links.ctx_4354.by, 'cli')
  await assert.rejects(umbrellaCommand(argsOf({ under: 'ctx_4354' }, 'umbrella', 'link', 'ctx_triage'), deps), (e) => e instanceof UmbrellaUsage && /^Not linked: ctx_4354 is already under ctx_triage/.test(e.message))
  await assert.rejects(umbrellaCommand(argsOf({ under: 'ctx_triage' }, 'umbrella', 'link', 'ctx_triage'), deps), /its own umbrella/)
  await assert.rejects(umbrellaCommand(argsOf({}, 'umbrella', 'link', 'ctx_4354'), deps), /usage: orca-flow umbrella link <lead> --under/)

  // The umbrella's view: its builds with their state and PR.
  await umbrellaCommand(argsOf({}, 'umbrella', 'show'), deps)
  assert.equal(deps.output.at(-1), [
    'Northwind print feedback triage (ctx_triage)',
    'Umbrella: none (progress notes go to your coordinator)',
    'Builds (2):',
    '  ACME-4354 print margins (ctx_4354) · working · mono/acme-4354 · PR #6400 open, checks pending',
    '  ACME-4286 logo size (ctx_4286) · waiting · mono/acme-4286 · no PR'
  ].join('\n'))
  // A build lead's view.
  const build = umbrellaDeps({ pane: 'b4354' })
  writeFileSync(join(build.dir, 'umbrellas.json'), readFileSync(join(deps.dir, 'umbrellas.json')))
  await umbrellaCommand(argsOf({ json: true }, 'umbrella', 'show'), build)
  const shown = JSON.parse(build.output[0])
  assert.equal(shown.umbrella.title, 'Northwind print feedback triage')
  assert.deepEqual(shown.builds, [])

  assert.equal(await umbrellaCommand(argsOf({}, 'umbrella', 'unlink', 'ctx_4354'), deps), 0)
  assert.match(deps.output.at(-1), /^Unlinked ctx_4354/)
  await umbrellaCommand(argsOf({}, 'umbrella', 'unlink', 'ctx_4354'), deps)
  assert.match(deps.output.at(-1), /has no umbrella; nothing changed/)
  assert.deepEqual(Object.keys(store(deps).links), ['ctx_4286'])
  await assert.rejects(umbrellaCommand(argsOf({}, 'umbrella', 'show'), umbrellaDeps()), /Orca names no terminal here/)
})

test('notify mails the umbrella’s current dispatch (after Restore) as a status note from this terminal', async () => {
  const deps = umbrellaDeps({ pane: 'b4354', orca: async (args) => (args[1] === 'send' ? { delivery: 'delivered' } : undefined) })
  // No umbrella: refused, nothing sent.
  await assert.rejects(umbrellaCommand(argsOf({ subject: 'PR #6400 open', body: 'b' }, 'umbrella', 'notify'), deps), (e) => e instanceof UmbrellaUsage && /You have no umbrella: send progress notes to your coordinator/.test(e.message))
  await umbrellaCommand(argsOf({ under: 'ctx_triage' }, 'umbrella', 'link', 'current'), deps)
  // The triage lead was restored twice since.
  writeFileSync(join(deps.dir, 'leads.json'), JSON.stringify({ ctx_triage: { dispatchId: 'ctx_triage', restoredAs: 'ctx_t2' }, ctx_t2: { dispatchId: 'ctx_t2', restoredAs: 'ctx_t3' } }))
  assert.equal(await umbrellaCommand(argsOf({ subject: 'PR #6400 open', body: 'Touches src/print.ts, as ACME-4286 does.' }, 'umbrella', 'notify'), deps), 0)
  const sends = deps.calls.filter((c) => c.args[1] === 'send')
  assert.deepEqual(sends.map((c) => c.args), [['orchestration', 'send', '--from', 'term_4354', '--to', 'dispatch:ctx_t3', '--type', 'status', '--subject', 'PR #6400 open', '--body', 'Touches src/print.ts, as ACME-4286 does.']])
  assert.equal(deps.output.at(-1), 'Sent to your umbrella (dispatch ctx_t3): delivered.')
  await assert.rejects(umbrellaCommand(argsOf({ body: 'x' }, 'umbrella', 'notify'), deps), /usage: orca-flow umbrella notify --subject/)
})

test('notifyTarget and resolveLead: what a note goes to, and what a selector names', async () => {
  const ledger = { ctx_u: { restoredAs: 'ctx_u2' } }
  const store = { version: 1, links: {
    ctx_b: { child: { dispatch: 'ctx_b', session: null }, umbrella: { dispatch: 'ctx_u', session: null }, by: 'dispatch', at: 'a', seen: 'a' },
    'session:s-c': { child: { dispatch: null, session: 's-c' }, umbrella: { dispatch: null, session: 's-u' }, by: 'user', at: 'b', seen: 'b' }
  } }
  assert.deepEqual(notifyTarget(store, { dispatch: 'ctx_b', session: null }, ledger), { ok: true, dispatch: 'ctx_u2' })
  assert.match(notifyTarget(store, { dispatch: null, session: 's-c' }, ledger).error, /has no Orca dispatch to mail/)
  assert.equal(notifyTarget(store, { dispatch: 'ctx_x', session: null }, ledger).ok, false)
  const deps = umbrellaDeps({ pane: 'b4286' })
  assert.deepEqual(await resolveLead('current', deps), { dispatch: 'ctx_4286', session: 's-b4286' })
  assert.deepEqual(await resolveLead('pane:b4354', deps), { dispatch: 'ctx_4354', session: 's-b4354' })
  assert.deepEqual(await resolveLead('session:s-x', deps), { dispatch: null, session: 's-x' })
  // Only the terminal handle known: Orca's lineage names the pane.
  const byHandle = umbrellaDeps()
  byHandle.env = { ORCA_TERMINAL_HANDLE: 'term_triage' }
  assert.deepEqual(await resolveLead('current', byHandle), { dispatch: 'ctx_triage', session: 's-triage' })
  await assert.rejects(resolveLead('task_none', deps), /No open lead runs task task_none/)
})
