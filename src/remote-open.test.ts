// A click on a live paired-host agent opens that exact agent's tab here: `terminal switch --environment <id> --terminal
// <address>`, decided from a fresh `worktree ps` of that host at click time (src/worker.ts openRemoteAgent). Fixtures only:
// two hosts and this Mac with the SAME pane ids and the SAME terminal handle, never a live host.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker.ts'
import { emptyUi, render, chatTargets } from './view.ts'
import type { RemoteHosts } from './hosts.ts'
import type { Snapshot } from './protocol.ts'
import { relabelWorktrees } from '../skills/orca-flow/scripts/hosts.mjs'

const ONE = { id: 'runtime:env-one', name: 'macbook-2', environmentId: 'env-one' }
const TWO = { id: 'runtime:env-two', name: 'macbook-2', environmentId: 'env-two' } // the same NAME: environment ids tell them apart
const notMatch = (text: string, re: RegExp) => assert.ok(!re.test(text), `${text} should not match ${re}`)
const SESSION = 'sess-1'
const PANE = 'tabA:leafA'
const HANDLE = 'term_same'

/** One workspace with several tabs: the agent under test, a second agent, and a Setup pane (no agent). Same ids on each host. */
const psOf = (agent: Partial<main.PsAgent> = {}, extra: main.PsAgent[] = []): main.PsWorktree[] => [{
  hostId: 'local', worktreeId: 'web::/srv/web-app', path: '/srv/web-app', repo: 'web-app', branch: 'refs/heads/main', displayName: 'web-app', liveTerminalCount: 3,
  agents: [
    { paneKey: PANE, address: HANDLE, state: 'working', agentType: 'claude', conversationName: 'GTM two-pipeline refactor', orcaSessionId: SESSION, hasLivePty: true, ...agent },
    { paneKey: 'tabB:leafB', address: 'term_other', state: 'waiting', agentType: 'claude', conversationName: 'Another chat', orcaSessionId: 'sess-2', hasLivePty: true },
    ...extra
  ]
}]

type Call = string[]
/** A fake `orca`: ps by environment id, switch by environment id; records every argv. */
function fake(opts: { ps?: Record<string, () => unknown>; switched?: unknown | (() => never) } = {}) {
  const calls: Call[] = []
  const run = async (args: string[]) => {
    calls.push(args)
    const env = args[args.indexOf('--environment') + 1]
    if (args[0] === 'worktree' && args[1] === 'ps') {
      const read = opts.ps?.[env]
      if (!read) throw new Error('host unreachable')
      return { worktrees: read() }
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      if (typeof opts.switched === 'function') return (opts.switched as () => never)()
      // Orca's real routing: without --here the host's own window moves (navigated:true, nothing here); with it, reveal here.
      if (!args.includes('--here')) return { focus: { navigated: true } }
      return 'switched' in opts ? opts.switched : { focus: { navigated: true, revealedHere: true } }
    }
    throw new Error(`unexpected orca ${args.join(' ')}`)
  }
  return { calls, run, hosts: [{ host: ONE }, { host: TWO }] }
}
const forbidden = (calls: Call[]) => calls.filter((c) => c[0] === 'workspace' || c[0] === 'agent' || c.includes('resume') || c.includes('launch') || c.includes('create'))
const input = (host = ONE, session: string | null = SESSION) => ({ pane: `${host.id}|${PANE}`, session })
const switches = (calls: Call[]) => calls.filter((c) => c[0] === 'terminal')

test('exact switch: the clicked row\'s host (by environment id), that agent\'s address, never another pane of the workspace', async () => {
  const f = fake({ ps: { 'env-one': () => psOf(), 'env-two': () => psOf() } })
  assert.deepEqual(await main.openRemoteAgent(f, input(TWO)), { opened: true })
  assert.deepEqual(switches(f.calls), [['terminal', 'switch', '--environment', 'env-two', '--terminal', HANDLE, '--here']])
  assert.deepEqual(f.calls[0], ['worktree', 'ps', '--environment', 'env-two']) // read fresh, from that host only
  assert.deepEqual(forbidden(f.calls), [])
  const g = fake({ ps: { 'env-one': () => psOf({ address: 'term_moved' }), 'env-two': () => psOf() } })
  assert.deepEqual(await main.openRemoteAgent(g, input(ONE)), { opened: true })
  assert.deepEqual(switches(g.calls), [['terminal', 'switch', '--environment', 'env-one', '--terminal', 'term_moved', '--here']]) // the handle is read now, not remembered
})

test('pane gone, Orca session changed, no live PTY: the session is closed, nothing opens', async () => {
  const cases: [string, () => unknown][] = [
    ['pane gone', () => psOf().map((w) => ({ ...w, agents: w.agents!.slice(1) }))],
    ['session changed', () => psOf({ orcaSessionId: 'sess-new' })],
    ['no live PTY', () => psOf({ hasLivePty: false })],
    ['no live PTY (absent)', () => psOf({ hasLivePty: undefined })]
  ]
  for (const [name, ps] of cases) {
    const f = fake({ ps: { 'env-one': ps } })
    const r = await main.openRemoteAgent(f, input(ONE))
    assert.equal(r.opened, false, name)
    assert.match(r.reason ?? '', /closed on macbook-2/, name)
    assert.deepEqual(switches(f.calls), [], name)
    assert.deepEqual(forbidden(f.calls), [], name)
  }
  // The same pane on the OTHER host does not stand in for it.
  const f = fake({ ps: { 'env-one': () => [], 'env-two': () => psOf() } })
  assert.equal((await main.openRemoteAgent(f, input(ONE))).opened, false)
  assert.deepEqual(switches(f.calls), [])
})

test('an address another agent on that host shares is never switched to', async () => {
  const f = fake({ ps: { 'env-one': () => psOf({}, [{ paneKey: 'tabC:leafC', address: HANDLE, state: 'done', hasLivePty: true, orcaSessionId: 'sess-3' }]) } })
  const r = await main.openRemoteAgent(f, input(ONE))
  assert.equal(r.opened, false)
  assert.match(r.reason ?? '', /cannot tell which tab/)
  assert.deepEqual(switches(f.calls), [])
  assert.deepEqual(forbidden(f.calls), [])
  // The same handle on ANOTHER host is fine: handles are only unique per host.
  const g = fake({ ps: { 'env-one': () => psOf(), 'env-two': () => psOf() } })
  assert.equal((await main.openRemoteAgent(g, input(ONE))).opened, true)
})

test('host unreachable, switch refused, navigated:false: say so, with where it opens instead; never workspace.open', async () => {
  const down = fake({ ps: {} })
  const r1 = await main.openRemoteAgent(down, input(ONE))
  assert.equal(r1.opened, false)
  assert.match(r1.reason ?? '', /macbook-2 did not answer \(host unreachable\)\. Open it in Orca's sidebar, under macbook-2\./)
  assert.deepEqual(switches(down.calls), [])

  const refused = fake({ ps: { 'env-one': () => psOf() }, switched: () => { throw Object.assign(new Error('terminal handle is not available'), { code: 'not_found' }) } })
  const r2 = await main.openRemoteAgent(refused, input(ONE))
  assert.equal(r2.opened, false)
  assert.match(r2.reason ?? '', /could not switch to macbook-2's tab \(terminal handle is not available\)\. Open it in Orca's sidebar/)
  assert.deepEqual(forbidden(refused.calls), [])

  const unseen = fake({ ps: { 'env-one': () => psOf() }, switched: { focus: { navigated: false, revealedHere: false } } })
  const r3 = await main.openRemoteAgent(unseen, input(ONE))
  assert.equal(r3.opened, false)
  assert.match(r3.reason ?? '', /did not show macbook-2's tab on this Mac\. Open it in Orca's sidebar, under macbook-2\./)
  assert.deepEqual(forbidden(unseen.calls), [])
  // Anything but navigated:true AND revealedHere:true is not opened.
  for (const shape of [{}, { focus: {} }, null, { navigated: 'yes' }, { focus: { navigated: true } }, { focus: { navigated: true, revealedHere: 'yes' } }]) assert.equal((await main.openRemoteAgent(fake({ ps: { 'env-one': () => psOf() }, switched: shape }), input(ONE))).opened, false)
})

test('never sends a terminal switch without --here (the legacy call moves the host\'s own window)', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() } })
  await main.openRemoteAgent(f, input(ONE))
  assert.ok(switches(f.calls).length > 0)
  for (const c of switches(f.calls)) assert.ok(c.includes('--here'), c.join(' '))
})

test('host with its own desktop: --here reveals on this Mac, so it is opened', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() }, switched: { focus: { handle: HANDLE, navigated: true, revealedHere: true } } })
  assert.deepEqual(await main.openRemoteAgent(f, input(ONE)), { opened: true })
  assert.equal(switches(f.calls).length, 1)
})

test('client-local reveal failure: --here answers navigated:false, not opened, toast says it did not show it on this Mac', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() }, switched: { focus: { navigated: false } } })
  const r = await main.openRemoteAgent(f, input(ONE))
  assert.equal(r.opened, false)
  assert.match(r.reason ?? '', /did not show macbook-2's tab on this Mac\. Open it in Orca's sidebar, under macbook-2\./)
  assert.deepEqual(forbidden(f.calls), [])
})

test('Orca without --here support: says it cannot open the tab here yet (no update advice), exactly one switch attempt, no workspace.open', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() }, switched: () => { throw Object.assign(new Error('Unknown flag --here for command: terminal switch'), { code: 'invalid_argument' }) } })
  const r = await main.openRemoteAgent(f, input(ONE))
  assert.equal(r.opened, false)
  assert.equal(r.reason, "Orca can't open macbook-2's tab here yet. Open it in Orca's sidebar, under macbook-2.")
  assert.ok(!/update|too old/i.test(r.reason ?? ''), r.reason)
  assert.equal(switches(f.calls).length, 1)
  assert.deepEqual(forbidden(f.calls), [])
})

test('navigated:true without revealedHere (a CLI that routed to the host) is not opened', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() }, switched: { focus: { navigated: true } } })
  const r = await main.openRemoteAgent(f, input(ONE))
  assert.equal(r.opened, false)
  assert.match(r.reason ?? '', /did not show macbook-2's tab on this Mac/)
})

test('a pane without its host prefix, or from a host not paired, is refused before any command', async () => {
  const f = fake({ ps: { 'env-one': () => psOf() } })
  assert.equal((await main.openRemoteAgent(f, { pane: HANDLE })).opened, false) // a bare terminal handle
  assert.equal((await main.openRemoteAgent(f, { pane: PANE })).opened, false)
  assert.equal((await main.openRemoteAgent(f, { pane: `runtime:env-gone|${PANE}` })).opened, false)
  assert.equal((await main.openRemoteAgent(f, { pane: 'local|x' })).opened, false)
  assert.deepEqual(f.calls, [])
})

test('remoteOpenAddress: a null session matches only a conversation Orca gave no session either', () => {
  assert.deepEqual(main.remoteOpenAddress(psOf({ orcaSessionId: null }), PANE, null), { ok: true, address: HANDLE })
  assert.equal(main.remoteOpenAddress(psOf({ orcaSessionId: null }), PANE, SESSION).ok, false)
  assert.equal(main.remoteOpenAddress(psOf(), PANE, null).ok, false)
  assert.equal(main.remoteOpenAddress(psOf({ address: null }), PANE, SESSION).ok, false)
  const twice = psOf({}, [{ paneKey: PANE, address: 'term_x', state: 'done', hasLivePty: true, orcaSessionId: SESSION }])
  assert.equal(main.remoteOpenAddress(twice, PANE, SESSION).ok, false)
})

// ---------- rows and view ----------

const remoteOf = (hosts: { host: { id: string; name: string }; ps: main.PsWorktree[] }[]): RemoteHosts => ({
  hosts: [],
  worktrees: hosts.map(({ host, ps }) => ({ host: { ...host, stale: false, seenAt: 1 }, worktrees: relabelWorktrees(ps, host), pairedDeviceId: null }))
})
const none = { dispatcherOf: new Map(), paneOf: new Map() }
const snapOf = (rows: ReturnType<typeof main.remoteRowsOf>): Snapshot => ({ rows, source: 'cli', capacity: null, coordinators: [] } as unknown as Snapshot)
const attrsOf = (html: string, title: string) => {
  const at = html.indexOf(title)
  assert.ok(at > 0, `${title} not rendered`)
  const open = html.lastIndexOf('<button', at)
  return html.slice(open, html.indexOf('>', open))
}

test('view: a live remote agent with a terminal is a clickable row with host-qualified data; without terminal or openId it stays disabled', () => {
  const ps = psOf({}, [{ paneKey: 'tabD:leafD', address: null, state: 'waiting', agentType: 'claude', conversationName: 'No handle chat', orcaSessionId: 'sess-4', hasLivePty: true }])
  const remote = remoteOf([{ host: ONE, ps }, { host: TWO, ps }])
  const rows = main.remoteRowsOf(remote, [], [], none)
  assert.equal(rows.length, 2)
  const html = render(snapOf(rows), emptyUi()).main
  const one = attrsOf(html, 'GTM two-pipeline refactor')
  notMatch(one, /aria-disabled/)
  assert.match(one, new RegExp(`data-open="remote:runtime:env-one\\|web::/srv/web-app"`))
  assert.match(one, new RegExp(`data-remote-pane="runtime:env-one\\|${PANE}"`))
  assert.match(one, new RegExp(`data-remote-session="${SESSION}"`))
  notMatch(one, /data-terminal=/) // the handle is never sent bare
  assert.match(html, new RegExp(`data-remote-pane="runtime:env-two\\|${PANE}"`)) // the same pane id on the other host is its own
  const bare = attrsOf(html, 'No handle chat')
  assert.match(bare, /aria-disabled="true"/)
  notMatch(bare, /data-open|data-remote-pane/)
  // openId, no terminal: today's workspace.open.
  const listed = main.remoteRowsOf(remote, [], [], none, {}, {}, [{ id: 'ws-one', path: '/srv/web-app', hostId: 'runtime:env-one' }])
  const withId = render(snapOf(listed), emptyUi()).main
  assert.match(attrsOf(withId, 'No handle chat'), /data-open="remote:runtime:env-one\|web::\/srv\/web-app"/)
  notMatch(attrsOf(withId, 'No handle chat'), /data-remote-pane/)
})

test('Option+N: a remote agent with a terminal takes a number and carries its host-qualified pane; one with neither does not', () => {
  const ps = psOf({}, [{ paneKey: 'tabD:leafD', address: null, state: 'waiting', agentType: 'claude', orcaSessionId: 'sess-4', hasLivePty: true }])
  const rows = main.remoteRowsOf(remoteOf([{ host: ONE, ps }]), [], [], none)
  const targets = chatTargets(snapOf(rows)) as { key: string; workspaceId?: string; terminal?: string; remote?: { pane: string; session?: string | null } }[]
  const keys = targets.map((t) => t.key)
  assert.ok(keys.includes(`agent:runtime:env-one|${PANE}`))
  assert.ok(!keys.includes('agent:runtime:env-one|tabD:leafD'))
  const t = targets.find((x) => x.key === `agent:runtime:env-one|${PANE}`)!
  assert.deepEqual(t.remote, { pane: `runtime:env-one|${PANE}`, session: SESSION })
  assert.equal(t.terminal, undefined)
})

// ---------- the worker's click path ----------

test('sidebar.open with a remote pane never reaches workspace.open, even when the host cannot be read', async () => {
  const host = mockHost({ results: { 'statusBar.update': {}, 'workspace.open': { opened: true }, 'workspace.list': { workspaces: [], truncated: false } } })
  const worker = await mountWorker(main, { host })
  const r = await worker.request('sidebar.open', { workspaceId: 'remote:runtime:env-one|web::/srv/web-app', remote: { pane: `runtime:env-one|${PANE}`, session: SESSION } }) as { opened: boolean; reason?: string }
  assert.equal(r.opened, false)
  assert.match(r.reason ?? '', /not paired here any more/)
  assert.deepEqual(host.callsOf('workspace.open'), [])
  await worker.deactivate()
})

test('orcaBinOf: the running Orca\'s own CLI first, then the fixed path, then PATH', () => {
  const OWN = '/Applications/Orca 9.9.9.app/Contents/Resources/bin/orca'
  const FIXED = '/Applications/Orca.app/Contents/Resources/bin/orca'
  const has = (...paths: string[]) => (p: string) => paths.includes(p)
  const main1 = '/Applications/Orca 9.9.9.app/Contents/MacOS/Orca'
  const helper = '/Applications/Orca 9.9.9.app/Contents/Frameworks/Orca Helper (Plugin).app/Contents/MacOS/Orca Helper (Plugin)'
  assert.equal(main.orcaBinOf({}, main1, has(OWN, FIXED)), OWN) // a space and a version in the app name
  assert.equal(main.orcaBinOf({}, helper, has(OWN, FIXED)), OWN) // a helper process resolves to the outer app, not the helper app
  assert.equal(main.orcaBinOf({ ORCA_CLI_COMMAND: '/opt/x/orca' }, main1, has('/opt/x/orca', OWN)), '/opt/x/orca')
  assert.equal(main.orcaBinOf({ ORCA_CLI_COMMAND: '/opt/x/orca' }, main1, has(OWN)), OWN) // not executable here: skipped
  assert.equal(main.orcaBinOf({ ORCA_CLI_COMMAND: 'orca' }, main1, has(OWN)), OWN) // not absolute: skipped
  assert.equal(main.orcaBinOf({}, main1, has(FIXED)), FIXED)
  assert.equal(main.orcaBinOf({}, '/usr/local/bin/node', has(FIXED)), FIXED) // not inside an app
  assert.equal(main.orcaBinOf({}, '/usr/local/bin/node', has()), 'orca')
})
