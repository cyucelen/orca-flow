// Which Orca session on a paired host is the one this Mac dispatched, so it stays shown when Orca reopens it in a new
// pane (an operator close and resume, a restart of the host's Orca). Used by src/worker.ts hostLinked.
//
// A worker this Mac starts on a host is linked to its dispatcher here only by the host's own record of the dispatch,
// which names the host's terminal handle (lineage.hostDispatchOf). When that terminal closes and the same Orca session
// reopens in another pane, the new pane has another handle, so the link finds no agent and the root (and every agent
// under it) would be hidden as the host's own. This file keeps the evidence that carries the link over:
//
// - Seen: while a dispatch's handle is listed by exactly one agent on its host, that agent's host-qualified pane, Orca
//   session and workspace are recorded under the host-qualified handle (observedHostSessions). Saved to
//   ~/.orca-flow/host-sessions.json, so it holds across a restart of this Mac's Orca.
// - Backfill (a link from before this file existed): the host's own terminal record for the handle (`terminal show
//   --environment`, authenticated by the pairing) says that terminal is disconnected and names the pane it ran in and
//   its workspace; Flow's card for exactly that host-qualified pane recorded the Orca session the host's ps reported
//   for it (an identity field, never its generated text). Both must agree on the host and the workspace (backfillOf).
//   Reads happen only when a live agent of that host carries a session one of that host's cards names (so old retained
//   handles do not fan out), at most BACKFILL_AT_ONCE at a time, each handle at most every BACKFILL_RETRY_MS.
// - Link (sessionLinks): a dispatch whose handle no agent lists now is joined to the one agent of the same host, in
//   the same workspace, with the recorded Orca session, when that host's rows are fresh and that agent is live. Two or
//   more agents with that session (live or not), an agent another dispatch links by its own handle, or two dispatches
//   claiming the same agent link nothing. Never by title, name, path, branch or another host.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Lineage } from './coordinators.ts'
import type { PsAgent, PsWorktree } from './worker.ts'
import type { RemoteHosts } from './hosts.ts'
import { hostKey } from '../skills/orca-flow/scripts/hosts.mjs'

export const HOST_SESSIONS_FILE = join(homedir(), '.orca-flow', 'host-sessions.json')
/** How long a record is kept after it was last seen or proven. */
export const HOST_SESSION_DAYS = 30
const MAX_RECORDS = 500

/** One dispatch's terminal on a paired host: the pane it ran in, its Orca session and its workspace (all host-qualified). */
export type HostSession = { pane: string; session: string; worktreeId: string; at: number; source: 'seen' | 'backfill' }
/** By the host-qualified handle (hostKey(host id, handle)), as lineage.hostDispatchOf keys it. */
export type HostSessions = Record<string, HostSession>

type Link = { dispatcher: string; state: 'open' | 'settled' }
type Placed = { a: PsAgent; w: PsWorktree }

/** An agent with an open terminal, or a structured chat its host runs (as fromPs counts `live`). */
const isLive = (a: PsAgent) => a.hasLivePty === true || a.structuredHostOwned === true

/** Pure: each host's listed agents with a pane, and how many agents list each handle there. */
function hostAgents(worktrees: PsWorktree[]): { agents: Placed[]; handles: Map<string, number> } {
  const agents = worktrees.flatMap((w) => (w.agents ?? []).filter((a) => a.paneKey).map((a) => ({ a, w })))
  const handles = new Map<string, number>()
  for (const { a } of agents) if (typeof a.address === 'string' && a.address) handles.set(a.address, (handles.get(a.address) ?? 0) + 1)
  return { agents, handles }
}

/**
 * Pure: for each dispatch the lineage links on a host whose handle exactly one agent there lists, that agent's pane,
 * Orca session and workspace. An agent with no Orca session, or a handle listed twice, records nothing.
 */
export function observedHostSessions(remote: RemoteHosts | null, lineage: Pick<Lineage, 'hostDispatchOf'>, now: number): HostSessions {
  const out: HostSessions = {}
  if (!lineage.hostDispatchOf?.size) return out
  for (const { host, worktrees } of remote?.worktrees ?? []) {
    const { agents, handles } = hostAgents(worktrees)
    for (const { a, w } of agents) {
      if (!a.address || handles.get(a.address) !== 1 || !w.worktreeId) continue
      const key = hostKey(host.id, a.address)
      if (!lineage.hostDispatchOf.has(key) || typeof a.orcaSessionId !== 'string' || !a.orcaSessionId) continue
      out[key] = { pane: a.paneKey!, session: a.orcaSessionId, worktreeId: w.worktreeId, at: now, source: 'seen' }
    }
  }
  return out
}

/**
 * Pure: the host-qualified dispatch handles the lineage links that no agent on their host lists now and that have no
 * record yet: the ones a backfill read may prove. Only hosts present in `remote` (their rows were read).
 */
export function unprovenHandles(remote: RemoteHosts | null, lineage: Pick<Lineage, 'hostDispatchOf'>, known: HostSessions): { key: string; hostId: string; handle: string }[] {
  const out: { key: string; hostId: string; handle: string }[] = []
  if (!lineage.hostDispatchOf?.size) return out
  for (const { host, worktrees } of remote?.worktrees ?? []) {
    const { handles } = hostAgents(worktrees)
    const prefix = `${host.id}|`
    for (const key of lineage.hostDispatchOf.keys()) {
      if (!key.startsWith(prefix) || known[key]) continue
      const handle = key.slice(prefix.length)
      if (handle && !handles.has(handle)) out.push({ key, hostId: host.id, handle })
    }
  }
  return out
}

/** A card Flow wrote for a paired host's pane (summarizeRemote): only its identity fields are read here. */
export type CardIdentity = { pane?: unknown; orcaSession?: unknown; worktreeId?: unknown; remote?: { hostId?: unknown } | null }

/**
 * Pure: the record a backfill proves for `handle` on `hostId`, or null. `terminal` is the host's own record of that
 * handle (`terminal show --environment`): it must name the same handle, say it is disconnected, and name the pane it
 * ran in and its workspace.
 * `card` is Flow's card for exactly that host-qualified pane (by its file key): it must be that host's, name the same
 * pane and workspace, and carry the Orca session the host's ps reported for the pane. Anything missing or different
 * proves nothing.
 */
export function backfillOf(hostId: string, handle: string, terminal: unknown, card: CardIdentity | null | undefined, now: number): HostSession | null {
  const t = terminal as { handle?: unknown; recordedPaneKey?: unknown; worktreeId?: unknown; connected?: unknown } | null
  // Only a retired terminal: a connected one (or one whose state is not said) may still be the dispatch's live pane.
  if (!t || t.handle !== handle || t.connected !== false || typeof t.recordedPaneKey !== 'string' || !t.recordedPaneKey || typeof t.worktreeId !== 'string' || !t.worktreeId) return null
  const pane = hostKey(hostId, t.recordedPaneKey)
  const worktreeId = hostKey(hostId, t.worktreeId)
  if (!card || card.remote?.hostId !== hostId || card.pane !== pane || card.worktreeId !== `remote:${worktreeId}`) return null
  if (typeof card.orcaSession !== 'string' || !card.orcaSession) return null
  return { pane, session: card.orcaSession, worktreeId, at: now, source: 'backfill' }
}

/**
 * Pure: the agents a dispatch is joined to by its recorded Orca session (host-qualified pane → link), for dispatches
 * whose handle no agent on their host lists now. Exactly one agent of that host, in the recorded workspace, with the
 * recorded session, on a host whose rows are fresh, with a live terminal; it is not linked by its own handle to a dispatch here (that direct link wins), and no other
 * dispatch claims it. Everything else links nothing.
 */
export function sessionLinks(remote: RemoteHosts | null, lineage: Pick<Lineage, 'hostDispatchOf'>, known: HostSessions): Map<string, Link> {
  const out = new Map<string, Link>()
  if (!lineage.hostDispatchOf?.size) return out
  for (const { host, worktrees } of remote?.worktrees ?? []) {
    // Last-known rows of a host that does not answer may list a pane that has since closed.
    if (host.stale) continue
    const { agents, handles } = hostAgents(worktrees)
    const prefix = `${host.id}|`
    const claims = new Map<string, Link[]>()
    for (const [key, link] of lineage.hostDispatchOf) {
      if (!key.startsWith(prefix)) continue
      const rec = known[key]
      const handle = key.slice(prefix.length)
      if (!rec || handles.has(handle) || !rec.pane.startsWith(prefix) || !rec.worktreeId.startsWith(prefix)) continue
      const hits = agents.filter(({ a }) => a.orcaSessionId === rec.session)
      if (hits.length !== 1) continue
      const [{ a, w }] = hits
      if (w.worktreeId !== rec.worktreeId || !isLive(a)) continue
      if (a.address && handles.get(a.address) === 1 && lineage.hostDispatchOf.has(hostKey(host.id, a.address))) continue
      claims.set(a.paneKey!, [...(claims.get(a.paneKey!) ?? []), link])
    }
    for (const [pane, links] of claims) if (links.length === 1) out.set(pane, links[0])
  }
  return out
}

/** Pure: `saved` with `fresh` over it, records older than HOST_SESSION_DAYS dropped, the newest MAX_RECORDS kept. */
export function mergeHostSessions(saved: HostSessions, fresh: HostSessions, now: number): HostSessions {
  const cutoff = now - HOST_SESSION_DAYS * 86_400_000
  const all = Object.entries({ ...saved, ...fresh }).filter(([, r]) => r.at >= cutoff)
  all.sort((x, y) => y[1].at - x[1].at)
  return Object.fromEntries(all.slice(0, MAX_RECORDS))
}

const isRecord = (r: any): r is HostSession =>
  !!r && typeof r.pane === 'string' && typeof r.session === 'string' && typeof r.worktreeId === 'string' && typeof r.at === 'number' && (r.source === 'seen' || r.source === 'backfill')

/** The saved records younger than HOST_SESSION_DAYS; a missing, older-format or broken file reads as none. */
export function readHostSessions(file = HOST_SESSIONS_FILE, now = Date.now()): HostSessions {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'))
    if (d?.version !== 1 || !d.sessions || typeof d.sessions !== 'object') return {}
    const cutoff = now - HOST_SESSION_DAYS * 86_400_000
    return Object.fromEntries(Object.entries(d.sessions).filter(([k, r]) => k.includes('|') && isRecord(r) && r.at >= cutoff)) as HostSessions
  } catch {
    return {}
  }
}

export function writeHostSessions(sessions: HostSessions, file = HOST_SESSIONS_FILE): void {
  const dir = file.slice(0, file.lastIndexOf('/'))
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2))
  renameSync(tmp, file)
}

type Run = (args: string[], options?: { timeoutMs?: number }) => Promise<any>
/** How long a handle that was looked at waits before it is looked at again. */
export const BACKFILL_RETRY_MS = 10 * 60_000
/** Backfill reads in flight at once, over all hosts. */
export const BACKFILL_AT_ONCE = 2

/**
 * Pure: the Orca sessions a backfill could still prove on one host: those of its live agents not linked by their own
 * handle that one of that host's cards (`remote.hostId`) also names. None: no read of that host can link anything.
 */
export function provableSessions(worktrees: PsWorktree[], hostId: string, lineage: Pick<Lineage, 'hostDispatchOf'>, cards: Record<string, CardIdentity>): Set<string> {
  const carded = new Set<string>()
  for (const c of Object.values(cards)) if (c?.remote?.hostId === hostId && typeof c.orcaSession === 'string' && c.orcaSession) carded.add(c.orcaSession)
  const out = new Set<string>()
  for (const { a } of hostAgents(worktrees).agents) {
    if (!isLive(a) || typeof a.orcaSessionId !== 'string' || !carded.has(a.orcaSessionId)) continue
    if (a.address && lineage.hostDispatchOf?.has(hostKey(hostId, a.address))) continue
    out.add(a.orcaSessionId)
  }
  return out
}

/**
 * The records as this session holds them: read once from the file, updated from each snapshot's rows (`observe`),
 * backfilled in the background for links nothing proves yet (see the top of this file), saved when they change.
 * `onChange` redraws when a backfill proved something.
 */
export function hostSessionStore(opts: { file?: string; run: () => Run; cards: () => Record<string, CardIdentity>; now?: () => number; log?: (line: string) => void }) {
  const file = opts.file ?? HOST_SESSIONS_FILE
  const now = opts.now ?? (() => Date.now())
  let sessions: HostSessions | null = null
  const tried = new Map<string, number>()
  const loading = new Set<string>()
  const load = () => (sessions ??= readHostSessions(file, now()))
  const save = (next: HostSessions) => {
    sessions = next
    try { writeHostSessions(next, file) } catch (e) { opts.log?.(`saving host sessions failed: ${(e as Error).message}`) }
  }
  // A new or different record, or one last saved over a day ago (so one still seen is not aged out).
  const changed = (a: HostSessions, b: HostSessions) => Object.keys(b).some((k) => !a[k] || a[k].pane !== b[k].pane || a[k].session !== b[k].session || a[k].worktreeId !== b[k].worktreeId || b[k].at - a[k].at > 86_400_000)
  const backfill = (key: string, hostId: string, handle: string, cards: Record<string, CardIdentity>, onChange: () => void) => {
    loading.add(key)
    opts.run()(['terminal', 'show', '--terminal', handle, '--environment', hostId.slice('runtime:'.length)], { timeoutMs: 8_000 })
      .then((r) => {
        const t = r?.terminal ?? null
        const pane = typeof t?.recordedPaneKey === 'string' ? hostKey(hostId, t.recordedPaneKey) : null
        const rec = pane ? backfillOf(hostId, handle, t, cards[pane.replace(/[^A-Za-z0-9._-]/g, '_')], now()) : null
        if (!rec || load()[key]) return
        save(mergeHostSessions(load(), { [key]: rec }, now()))
        opts.log?.(`host session proven for ${key}`)
        onChange()
      })
      .catch(() => {})
      .finally(() => loading.delete(key))
  }
  return {
    /** Records what the rows prove now, starts the backfills due, and returns the records to link with. */
    observe(remote: RemoteHosts | null, lineage: Pick<Lineage, 'hostDispatchOf'>, onChange: () => void): HostSessions {
      const current = load()
      const seen = observedHostSessions(remote, lineage, now())
      if (changed(current, seen)) save(mergeHostSessions(current, seen, now()))
      const due = unprovenHandles(remote, lineage, sessions!).filter(({ key, hostId }) =>
        hostId.startsWith('runtime:') && !loading.has(key) && now() - (tried.get(key) ?? -Infinity) >= BACKFILL_RETRY_MS)
      if (!due.length || loading.size >= BACKFILL_AT_ONCE) return sessions!
      const cards = opts.cards()
      const provable = new Map<string, boolean>()
      for (const { key, hostId, handle } of due) {
        if (!provable.has(hostId)) {
          const h = remote!.worktrees.find((x) => x.host.id === hostId)!
          provable.set(hostId, !h.host.stale && provableSessions(h.worktrees, hostId, lineage, cards).size > 0)
        }
        tried.set(key, now())
        if (!provable.get(hostId)) continue
        if (loading.size >= BACKFILL_AT_ONCE) { tried.delete(key); break }
        backfill(key, hostId, handle, cards, onChange)
      }
      return sessions!
    },
    /** The records as held now (no reads). */
    current: (): HostSessions => load(),
    /** Tests: forget what this session read and tried. */
    reset(): void { sessions = null; tried.clear(); loading.clear() }
  }
}
