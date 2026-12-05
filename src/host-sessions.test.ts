// A dispatch this Mac started on a paired host stays shown when the host reopens its Orca session in a new pane
// (src/host-sessions.ts, src/worker.ts hostLinked): its children follow it, the host's own chats stay hidden, and a
// session on another host, in another workspace, listed twice or claimed twice never gains a row. Synthetic hosts,
// repos and panes only.
import { assert, test } from 'orca/testing'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as main from './worker.ts'
import type { Lineage } from './coordinators.ts'
import type { RemoteHosts } from './hosts.ts'
import { backfillOf, hostSessionStore, mergeHostSessions, observedHostSessions, readHostSessions, sessionLinks, writeHostSessions, HOST_SESSION_DAYS, type HostSessions } from './host-sessions.ts'
import { hostKey, relabelWorktrees } from '../skills/orca-flow/scripts/hosts.mjs'

const STUDIO = { id: 'runtime:env-studio2', name: 'studio-2' }
const LAB = { id: 'runtime:env-lab3', name: 'lab-3' }
const HERE = 'dev-here-0001'
const k = (id: string, host = STUDIO) => hostKey(host.id, id)
const WT = 'web::/srv/metrics'
const OTHER_WT = 'web::/srv/shortlist'

type Agent = NonNullable<main.PsWorktree['agents']>[number]
/** A worktree the host created (`kind: host`): only a link from here shows anything in it. */
const hostWorktree = (agents: Agent[], worktreeId = WT): main.PsWorktree => ({ hostId: 'local', worktreeId, path: worktreeId.split('::')[1], repo: 'web', branch: 'refs/heads/metrics', displayName: worktreeId.split('/').pop(), liveTerminalCount: agents.length, creatorProvenance: { kind: 'host' }, agents })
/** The host's own chat in the same workspace: never this Mac's. */
const hostChat: Agent = { paneKey: 'tC:lC', address: 'term_chat', orcaSessionId: 'sess-chat', parentPaneKey: null, state: 'waiting', agentType: 'claude', hasLivePty: true }
/** Before: this Mac's root runs in its first terminal, with a child under it. */
const before = (): main.PsWorktree[] => [hostWorktree([
  { paneKey: 'tA:lA', address: 'term_old', orcaSessionId: 'sess-root', parentPaneKey: null, state: 'working', agentType: 'claude' },
  { paneKey: 'tB:lB', address: 'term_child', orcaSessionId: 'sess-child', parentPaneKey: 'tA:lA', state: 'working', agentType: 'claude' },
  hostChat
])]
/** After: the old terminal closed and the same Orca session reopened in a new pane with a new handle; the child follows it. */
const reopened = (extra: Agent[] = []): main.PsWorktree[] => [hostWorktree([
  { paneKey: 'tR:lR', address: 'term_new', orcaSessionId: 'sess-root', parentPaneKey: null, state: 'done', agentType: 'claude', hasLivePty: true },
  { paneKey: 'tB2:lB2', address: 'term_child2', orcaSessionId: 'sess-child2', parentPaneKey: 'tR:lR', state: 'working', agentType: 'claude', hasLivePty: true },
  hostChat,
  ...extra
])]
const remoteOf = (entries: { host: { id: string; name: string }; ps: main.PsWorktree[]; stale?: boolean }[]): RemoteHosts => ({
  hosts: [],
  worktrees: entries.map((e) => ({ host: { ...e.host, stale: e.stale ?? false, seenAt: 1 }, worktrees: relabelWorktrees(e.ps, e.host), pairedDeviceId: HERE }))
})
const on = (ps: main.PsWorktree[], host = STUDIO) => remoteOf([{ host, ps }])
/** This Mac's run lists the dispatch on studio-2; the host's record names its first handle (lineage.hostDispatchOf). */
const lineageOf = (links: [string, string][] = [['term_old', 'term-coord']], host = STUDIO): Lineage => ({
  dispatcherOf: new Map(), paneOf: new Map([['term-coord', 'p:coord'], ['term-other', 'p:other']]),
  hostDispatchOf: new Map(links.map(([h, d]) => [hostKey(host.id, h), { dispatcher: d, state: 'settled' as const }]))
})
const coords = () => [{ key: 'north', name: 'north', repos: [], about: '', dir: '/c/north', workspaceId: null, sessions: { version: 1, current: 'c', members: [{ id: 'c', terminals: ['term-coord'], panes: ['p:coord'] }] } }] as any
const localRows = () => main.fromPs([{ identity: { key: 'home' }, displayName: 'north', repo: 'north', path: '/c/north', agents: [{ paneKey: 'p:coord', state: 'working' }] }])
/** What the snapshot does: links from the full inventory (with the recorded sessions), then only this Mac's agents. */
const rowsOf = (remote: RemoteHosts, lineage: Lineage, sessions: HostSessions = {}) => {
  const linked = main.hostLinked(remote, lineage, sessions)
  return main.remoteRowsOf(main.ownedRemote(remote, linked), localRows(), coords(), lineage, {}, {}, [], linked)
}
const agentsOf = (rows: ReturnType<typeof rowsOf>) => rows.flatMap((r) => r.agents)
const panesOf = (rows: ReturnType<typeof rowsOf>) => agentsOf(rows).map((a) => a.paneKey).sort()
/** What was recorded while the first terminal was listed. */
const seen = () => observedHostSessions(on(before()), lineageOf(), 1_000)

test('seen: the dispatch\'s listed agent records its pane, Orca session and workspace under the host-qualified handle', () => {
  assert.deepEqual(seen(), { [k('term_old')]: { pane: k('tA:lA'), session: 'sess-root', worktreeId: k(WT), at: 1_000, source: 'seen' } })
  // Nothing for the host's chat or the child (no dispatch of ours names their handles), nothing without a lineage link.
  assert.deepEqual(observedHostSessions(on(before()), { hostDispatchOf: new Map() }, 1), {})
  // A handle two agents list, or an agent with no Orca session, records nothing.
  const twice = [hostWorktree([...before()[0].agents!, { paneKey: 'tX:lX', address: 'term_old', orcaSessionId: 'sess-x', parentPaneKey: null, state: 'done' }])]
  assert.deepEqual(observedHostSessions(on(twice), lineageOf(), 1), {})
  const noSession = [hostWorktree([{ paneKey: 'tA:lA', address: 'term_old', parentPaneKey: null, state: 'done' }])]
  assert.deepEqual(observedHostSessions(on(noSession), lineageOf(), 1), {})
})

test('the same Orca session reopened in a new pane: the root shows under its coordinator, its child nests under it, the host\'s chat stays hidden', () => {
  // Before the fix (no record): a root in a host-created workspace with no handle match is hidden, and so is its child.
  assert.deepEqual(rowsOf(on(reopened()), lineageOf()), [])
  const rows = rowsOf(on(reopened()), lineageOf(), seen())
  assert.deepEqual(panesOf(rows), [k('tB2:lB2'), k('tR:lR')].sort())
  const by = new Map(agentsOf(rows).map((a) => [a.paneKey, a]))
  assert.equal(by.get(k('tR:lR'))?.coordinator, 'north')
  assert.equal(by.get(k('tR:lR'))?.leadPane, null)
  assert.equal(by.get(k('tB2:lB2'))?.coordinator, 'north')
  assert.equal(by.get(k('tB2:lB2'))?.leadPane, k('tR:lR'))
  assert.equal(by.has(k('tC:lC')), false)
  // While the first terminal is still listed, the direct link is used and the record changes nothing.
  assert.deepEqual(panesOf(rowsOf(on(before()), lineageOf(), seen())), [k('tA:lA'), k('tB:lB')].sort())
})

test('after a restart: the saved record links the reopened pane; an older, broken or missing file links nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-sessions-'))
  try {
    const file = join(dir, 'host-sessions.json')
    writeHostSessions(seen(), file)
    assert.deepEqual(panesOf(rowsOf(on(reopened()), lineageOf(), readHostSessions(file, 1_000))), [k('tB2:lB2'), k('tR:lR')].sort())
    writeFileSync(file, JSON.stringify({ sessions: seen() })) // no version: an unknown format
    assert.deepEqual(readHostSessions(file), {})
    writeFileSync(file, '{broken')
    assert.deepEqual(readHostSessions(file), {})
    assert.deepEqual(readHostSessions(join(dir, 'none.json')), {})
    // A record missing a field is dropped, the rest kept.
    writeFileSync(file, JSON.stringify({ version: 1, sessions: { ...seen(), [k('term_bad')]: { pane: k('x:y'), at: 1, source: 'seen' } } }))
    assert.deepEqual(Object.keys(readHostSessions(file, 1_000)), [k('term_old')])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('never by a guess: another host, another workspace, a session listed twice, a stale record, two dispatches for one agent, or a direct link', () => {
  const rec = seen()
  // The same session on another host: never.
  assert.deepEqual(rowsOf(remoteOf([{ host: STUDIO, ps: [hostWorktree([hostChat])] }, { host: LAB, ps: reopened() }]), lineageOf(), rec), [])
  // A record of LAB's handle never links STUDIO's agent (and the reverse lineage key is not STUDIO's).
  assert.deepEqual(rowsOf(on(reopened()), lineageOf([['term_old', 'term-coord']], LAB), { [k('term_old', LAB)]: { ...rec[k('term_old')], pane: k('tA:lA', LAB), worktreeId: k(WT, LAB) } }), [])
  // The session reopened in another workspace: never.
  assert.deepEqual(rowsOf(on([hostWorktree(reopened()[0].agents!, OTHER_WT)]), lineageOf(), rec), [])
  // Two agents carry the session: neither, also when the other one has no live terminal.
  assert.deepEqual(rowsOf(on(reopened([{ paneKey: 'tZ:lZ', address: 'term_z', orcaSessionId: 'sess-root', parentPaneKey: null, state: 'done' }])), lineageOf(), rec), [])
  // The one agent with the session has no live terminal (a slept or closed pane): not revived.
  const closed = reopened().map((w) => ({ ...w, agents: w.agents!.map((a) => (a.paneKey === 'tR:lR' ? { ...a, hasLivePty: false } : a)) }))
  assert.deepEqual(rowsOf(on(closed), lineageOf(), rec), [])
  // A structured chat the host runs counts as live, as fromPs counts it.
  const structured = reopened().map((w) => ({ ...w, agents: w.agents!.map((a) => (a.paneKey === 'tR:lR' ? { ...a, hasLivePty: false, structuredHostOwned: true } : a)) }))
  assert.deepEqual(panesOf(rowsOf(on(structured), lineageOf(), rec)), [k('tB2:lB2'), k('tR:lR')].sort())
  // The host does not answer: its last-known rows never move a link.
  assert.deepEqual(rowsOf(remoteOf([{ host: STUDIO, ps: reopened(), stale: true }]), lineageOf(), rec), [])
  // A record that names a different session links nothing (the host's chat keeps its own session).
  assert.deepEqual(rowsOf(on(reopened()), lineageOf(), { [k('term_old')]: { ...rec[k('term_old')], session: 'sess-chat-not-listed' } }), [])
  // A handle still listed twice on the host: ambiguous, so the record is not used either.
  const listedTwice = reopened([{ paneKey: 'tY:lY', address: 'term_old', parentPaneKey: null, state: 'done' }, { paneKey: 'tW:lW', address: 'term_old', parentPaneKey: null, state: 'done' }])
  assert.deepEqual(panesOf(rowsOf(on(listedTwice), lineageOf(), rec)), [])
  // Two dispatches whose records name the same session: the agent is claimed twice, so neither links it.
  const twin = { ...rec, [k('term_old2')]: { ...rec[k('term_old')] } }
  assert.deepEqual(rowsOf(on(reopened()), lineageOf([['term_old', 'term-coord'], ['term_old2', 'term-other']]), twin), [])
  // The agent is linked directly by its own handle to another dispatch: that link wins, the record adds nothing.
  const links = sessionLinks(on(reopened()), lineageOf([['term_old', 'term-coord'], ['term_new', 'term-other']]), rec)
  assert.equal(links.size, 0)
  const direct = main.hostLinked(on(reopened()), lineageOf([['term_old', 'term-coord'], ['term_new', 'term-other']]), rec)
  assert.equal(direct.dispatcherOf.get(k('tR:lR')), 'term-other')
})

test('backfill: the host\'s record of the handle plus Flow\'s card for exactly that pane prove the session; any mismatch proves nothing', () => {
  const terminal = { handle: 'term_old', recordedPaneKey: 'tA:lA', worktreeId: WT, connected: false, orcaSessionId: null }
  // The old terminal still connected, or not saying: it may still be the dispatch's live pane.
  assert.equal(backfillOf(STUDIO.id, 'term_old', { ...terminal, connected: true }, { pane: k('tA:lA'), orcaSession: 'sess-root', worktreeId: `remote:${k(WT)}`, remote: { hostId: STUDIO.id } }, 7), null)
  assert.equal(backfillOf(STUDIO.id, 'term_old', { ...terminal, connected: undefined }, { pane: k('tA:lA'), orcaSession: 'sess-root', worktreeId: `remote:${k(WT)}`, remote: { hostId: STUDIO.id } }, 7), null)
  const card = { pane: k('tA:lA'), orcaSession: 'sess-root', worktreeId: `remote:${k(WT)}`, remote: { hostId: STUDIO.id }, title: 'Outreach gap list' }
  assert.deepEqual(backfillOf(STUDIO.id, 'term_old', terminal, card, 7), { pane: k('tA:lA'), session: 'sess-root', worktreeId: k(WT), at: 7, source: 'backfill' })
  assert.equal(backfillOf(STUDIO.id, 'term_other', terminal, card, 7), null) // the record is of another handle
  assert.equal(backfillOf(STUDIO.id, 'term_old', { ...terminal, recordedPaneKey: null }, card, 7), null)
  assert.equal(backfillOf(STUDIO.id, 'term_old', { ...terminal, worktreeId: undefined }, card, 7), null)
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, null, 7), null)
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, { ...card, remote: { hostId: LAB.id } }, 7), null) // another host's card
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, { ...card, pane: k('tA:lA', LAB) }, 7), null)
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, { ...card, worktreeId: `remote:${k(OTHER_WT)}` }, 7), null) // another workspace
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, { ...card, worktreeId: undefined }, 7), null) // an older card without one
  assert.equal(backfillOf(STUDIO.id, 'term_old', terminal, { ...card, orcaSession: undefined }, 7), null)
  // The proven record links the reopened pane like a seen one.
  assert.deepEqual(panesOf(rowsOf(on(reopened()), lineageOf(), { [k('term_old')]: backfillOf(STUDIO.id, 'term_old', terminal, card, 7)! })), [k('tB2:lB2'), k('tR:lR')].sort())
})

test('store: records what it sees, backfills a handle nothing lists from the host and the card (once per retry window), saves, and redraws', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-sessions-'))
  try {
    const file = join(dir, 'host-sessions.json')
    const calls: string[][] = []
    let clock = 100_000
    let answer: any = { terminal: { handle: 'term_old', recordedPaneKey: 'tA:lA', worktreeId: WT, connected: false } }
    const cards: Record<string, any> = {}
    const store = hostSessionStore({ file, now: () => clock, cards: () => cards, run: () => async (args) => { calls.push(args); if (answer instanceof Error) throw answer; return answer } })
    let redraws = 0
    // Seen: saved at once, no read.
    store.observe(on(before()), lineageOf(), () => redraws++)
    assert.deepEqual(readHostSessions(file, clock)[k('term_old')]?.session, 'sess-root')
    assert.equal(calls.length, 0)
    // A second store (a restart) reads it back and links.
    const again = hostSessionStore({ file, now: () => clock, cards: () => ({}), run: () => async () => { throw new Error('no read expected') } })
    assert.deepEqual(panesOf(rowsOf(on(reopened()), lineageOf(), again.observe(on(reopened()), lineageOf(), () => {}))), [k('tB2:lB2'), k('tR:lR')].sort())

    // Backfill: a fresh file, so only the host's record and the card can prove it.
    rmSync(file)
    const fresh = hostSessionStore({ file, now: () => clock, cards: () => cards, run: () => async (args) => { calls.push(args); if (answer instanceof Error) throw answer; return answer } })
    // No card of that host names a live agent's session: nothing could be proven, so the host is not read.
    assert.deepEqual(fresh.observe(on(reopened()), lineageOf(), () => redraws++), {})
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(calls.length, 0)
    // The card for exactly that pane is there now, and the window has passed: one read, proven, saved, redrawn.
    cards[k('tA:lA').replace(/[^A-Za-z0-9._-]/g, '_')] = { pane: k('tA:lA'), orcaSession: 'sess-root', worktreeId: `remote:${k(WT)}`, remote: { hostId: STUDIO.id } }
    clock += 11 * 60_000
    fresh.observe(on(reopened()), lineageOf(), () => redraws++)
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(calls, [['terminal', 'show', '--terminal', 'term_old', '--environment', 'env-studio2']])
    assert.equal(redraws, 1)
    assert.equal(readHostSessions(file, clock)[k('term_old')]?.source, 'backfill')
    assert.deepEqual(panesOf(rowsOf(on(reopened()), lineageOf(), fresh.current())), [k('tB2:lB2'), k('tR:lR')].sort())
    // A host that answers with another handle's record, or fails, proves nothing.
    rmSync(file)
    for (const bad of [{ terminal: { handle: 'term_x', recordedPaneKey: 'tA:lA', worktreeId: WT, connected: false } }, { terminal: { handle: 'term_old', recordedPaneKey: 'tA:lA', worktreeId: WT, connected: true } }, new Error('unreachable')]) {
      answer = bad
      const s = hostSessionStore({ file, now: () => clock, cards: () => cards, run: () => async (args) => { calls.push(args); if (answer instanceof Error) throw answer; return answer } })
      s.observe(on(reopened()), lineageOf(), () => redraws++)
      await new Promise((r) => setTimeout(r, 0))
      assert.deepEqual(s.current(), {})
    }
    assert.equal(redraws, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('store: many old retained handles on a host read at most two at a time, each once per retry window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-sessions-'))
  try {
    const handles = ['term_o1', 'term_o2', 'term_o3', 'term_o4', 'term_o5']
    const gates: (() => void)[] = []
    const calls: string[][] = []
    const cards = { x: { pane: k('tA:lA'), orcaSession: 'sess-root', worktreeId: `remote:${k(WT)}`, remote: { hostId: STUDIO.id } } }
    let clock = 0
    const store = hostSessionStore({ file: join(dir, 'f.json'), now: () => clock, cards: () => cards, run: () => (args) => { calls.push(args); return new Promise((r) => gates.push(() => r({ terminal: null }))) } })
    const lineage = lineageOf(handles.map((h) => [h, 'term-coord'] as [string, string]))
    store.observe(on(reopened()), lineage, () => {})
    store.observe(on(reopened()), lineage, () => {})
    assert.equal(calls.length, 2)
    gates.splice(0).forEach((g) => g())
    await new Promise((r) => setTimeout(r, 0))
    store.observe(on(reopened()), lineage, () => {})
    assert.equal(calls.length, 4)
    gates.splice(0).forEach((g) => g())
    await new Promise((r) => setTimeout(r, 0))
    store.observe(on(reopened()), lineage, () => {})
    gates.splice(0).forEach((g) => g())
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(calls.length, 5)
    // Every handle was looked at once; none again within the window.
    store.observe(on(reopened()), lineage, () => {})
    assert.equal(calls.length, 5)
    assert.deepEqual(new Set(calls.map((c) => c[3])), new Set(handles))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('merge and read: newer records win, records past the keep window are dropped, also when only read back', () => {
  const day = 86_400_000
  const old = { pane: k('a:1'), session: 's1', worktreeId: k(WT), at: 0, source: 'seen' as const }
  const now = (HOST_SESSION_DAYS + 1) * day
  assert.deepEqual(mergeHostSessions({ [k('h1')]: old }, {}, now), {})
  const kept = mergeHostSessions({ [k('h1')]: old }, { [k('h1')]: { ...old, at: now } }, now)
  assert.equal(kept[k('h1')].at, now)
  const dir = mkdtempSync(join(tmpdir(), 'host-sessions-'))
  try {
    const file = join(dir, 'f.json')
    writeHostSessions({ [k('h1')]: old, [k('h2')]: { ...old, at: now - day } }, file)
    assert.deepEqual(Object.keys(readHostSessions(file, now)), [k('h2')])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
