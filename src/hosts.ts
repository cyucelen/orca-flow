// The user's paired Orca hosts, polled in the background so a snapshot never waits on a remote host.
//
// Built on skills/orca-flow/scripts/hosts.mjs (the shared contract: host ids, the read-only probe,
// re-keyed rows, safe reasons). This file adds only the timing, the last-known data and its file.
//
// - `orca environment list` at start and every ENV_EVERY_MS. No paired host (an empty list, or the
//   command failed): nothing is probed and `view()` is null, so the snapshot is what it was without hosts.
// - Each paired host: status and worktrees every PROBE_EVERY_MS, its installed agents every
//   AGENTS_EVERY_MS, its memory every MEMORY_EVERY_MS (a process sweep on the host: slow on purpose).
//   Every command is bounded by `timeoutMs` (PROBE_TIMEOUT_MS). At most MAX_PROBES hosts are probed at
//   once and a host is never probed twice at once. An unreachable host backs off: PROBE_EVERY_MS,
//   doubling, at most BACKOFF_MAX_MS. Probes run on this file's own timer; a sidebar refresh
//   reads `view()` and never starts one. The one exception: an acknowledged Sleep of a host's agent asks
//   for one prompt re-probe of that host (`probeSoon`), so the closed terminal leaves its rows now and
//   not up to PROBE_EVERY_MS later; a probe already in flight read its rows before the close, so one
//   more probe of that host follows it.
// - The last good data of each host (rows, memory, agents, version, capabilities, seenAt) is kept,
//   whatever a later probe says: an unavailable host shows its last rows, stale, with its reason;
//   never "asleep", never empty. It goes to ~/.orca-flow/hosts.json (written atomically) with the
//   host's id, name and environment id, never its endpoints or pairing data; at start that file shows
//   the last rows at once, stale, until a probe answers.
// - A host's finished turns are summarized from the rows a probe just read (`onRows` + turnTracker:
//   once per pane and final message, remembered in ~/.orca-flow/remote-turns.json); never from an
//   unavailable host or rows from the file, and never with a read of their own; only for the panes the
//   sidebar shows (the host's own chats are not summarized; src/worker.ts ownedRemotePanes).
// - `environment list` also names this machine's device id on each host (`pairedDeviceId`): kept in
//   memory for ownedRemotePanes, never written to hosts.json and never in a row or `orca-flow hosts`.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pairedDeviceIds, pairedHosts, probeHost, PROBE_TIMEOUT_MS, REMOTE_WORKER_CAPABILITY, safeReason, STALE_AFTER_MS, type HostMemory, type PairedHost } from '../skills/orca-flow/scripts/hosts.mjs'
import type { HostView } from './protocol.ts'
import type { PsAgent, PsWorktree } from './worker.ts'

export const ENV_EVERY_MS = 5 * 60_000
export const PROBE_EVERY_MS = 60_000
export const AGENTS_EVERY_MS = 10 * 60_000
export const MEMORY_EVERY_MS = 5 * 60_000
export const BACKOFF_MAX_MS = 5 * 60_000
export const MAX_PROBES = 2
/** How often the timer looks for due work; each look only starts what is due. */
export const TICK_MS = 5_000

export type HostRun = (args: string[], options?: { timeoutMs?: number }) => Promise<any>

/**
 * What a snapshot takes from the poller: the paired hosts, and each one's last rows (re-keyed to it).
 * `pairedDeviceId`: this machine's device id on that host, from this session's `environment list` (null
 * until it answers, or when Orca names none); what src/worker.ts ownedRemotePanes compares a worktree's
 * `creatorProvenance` with. Held in memory only: never in hosts.json, a row's `host` or `orca-flow hosts`.
 */
export type RemoteHosts = { hosts: HostView[]; worktrees: { host: { id: string; name: string; stale: boolean; seenAt: number | null }; worktrees: PsWorktree[]; pairedDeviceId?: string | null }[] }

/** A paired host as the automations poller sees it: its identity, and whether it answers now. */
export type HostTarget = { host: PairedHost; reachable: boolean | null; stale: boolean; seenAt: number | null }

/** Capabilities newer Orca lists for supervised workers, as the Hosts card names their absence on an older host. */
export const HOST_LIMITS: [capability: string, word: string][] = [
  ['orchestration.worker-keep-open.v1', 'keep-open'],
  ['orchestration.worker-auto-release.v1', 'auto-release'],
  ['orchestration.peer-mail.v1', 'direct mail']
]

type Entry = {
  host: PairedHost
  /** When this session's last probe of it ended; null: not probed yet this session. */
  probedAt: number | null
  reachable: boolean | null
  reason: string | null
  version: string | null
  capabilities: string[] | null
  worktrees: PsWorktree[] | null
  /** This machine's device id on the host (`environment list` of this session; never saved). */
  deviceId: string | null
  rowsAt: number | null
  /** The rows came from a probe of this session (not from hosts.json). */
  rowsFresh: boolean
  memory: HostMemory | null
  agents: string[] | null
  seenAt: number | null
  due: number
  agentsDue: number
  memoryDue: number
  backoff: number
}

const FILE_VERSION = 1
type Saved = { id: string; name: string; environmentId: string; seenAt: number | null; version: string | null; capabilities: string[] | null; agents: string[] | null; memory: HostMemory | null; rowsAt: number | null; worktrees: PsWorktree[] | null }

/** Pure: hosts.json's text → saved hosts; anything broken reads as none. */
export function parseSaved(text: string): Saved[] {
  try {
    const d = JSON.parse(text)
    if (d?.version !== FILE_VERSION || !Array.isArray(d.hosts)) return []
    return d.hosts.filter((h: any) => typeof h?.id === 'string' && typeof h.environmentId === 'string' && typeof h.name === 'string')
  } catch { return [] }
}

/** Pure: the saved form of an entry: identity (id, name, environment id) and its last good data only. */
const savedOf = (e: Entry): Saved => ({ id: e.host.id, name: e.host.name, environmentId: e.host.environmentId, seenAt: e.seenAt, version: e.version, capabilities: e.capabilities, agents: e.agents, memory: e.memory, rowsAt: e.rowsAt, worktrees: e.worktrees })

/**
 * Pure: how many worktrees a host's own inventory holds, counted as the sidebar would list them (not archived, with
 * an id), whoever's chats are in them: the Hosts card's count, so hiding the host's own chats does not change it.
 */
export const worktreeCountOf = (worktrees: PsWorktree[] | null): number | null =>
  worktrees ? new Set(worktrees.filter((w) => !w.isArchived && w.worktreeId).map((w) => w.worktreeId)).size : null

/** Pure: an entry as the sidebar shows it at `now`. */
export function viewOf(e: Entry, now: number): HostView {
  const state = e.reachable === null ? 'checking' : e.reachable ? 'reachable' : 'unavailable'
  const stale = state === 'unavailable' || (e.rowsAt !== null && (!e.rowsFresh || now - e.rowsAt > STALE_AFTER_MS))
  return {
    id: e.host.id, name: e.host.name, kind: 'paired', state, stale, checkedAt: e.probedAt, seenAt: e.seenAt, version: e.version,
    reason: e.reason, memory: e.memory, agents: e.agents, remoteWorkers: e.capabilities ? e.capabilities.includes(REMOTE_WORKER_CAPABILITY) : null,
    nextCheckAt: e.reachable === null ? null : e.due, limits: e.capabilities ? HOST_LIMITS.filter(([c]) => !e.capabilities!.includes(c)).map(([, w]) => w) : null,
    worktreeCount: worktreeCountOf(e.worktrees)
  }
}

/** A runner whose every command gives up after `ms`, whatever the runner does. */
export function bounded(run: HostRun, ms: number): (args: string[]) => Promise<any> {
  return (args) => new Promise((resolve, reject) => {
    const command = args.slice(0, 2).filter((a) => !a.startsWith('--')).join(' ')
    const timer = setTimeout(() => reject(new Error(`orca ${command} timed out`)), ms)
    run(args, { timeoutMs: ms }).then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

/**
 * `onRows(host, worktrees, at)`: a probe just read the host's worktrees, and the host answered (never for
 * an unavailable host, a failed or timed-out worktree list, or rows from hosts.json). What reads the
 * end of remote turns hangs here (turnTracker), so it needs no remote read of its own.
 */
export function createHostPoller(opts: { run: HostRun; file?: string | null; now?: () => number; timeoutMs?: number; onChange?: () => void; onRows?: (host: { id: string; name: string; pairedDeviceId: string | null }, worktrees: PsWorktree[], at: number) => void; log?: (line: string) => void }) {
  const now = opts.now ?? Date.now
  const run = bounded(opts.run, opts.timeoutMs ?? PROBE_TIMEOUT_MS)
  const log = opts.log ?? (() => {})
  const entries = new Map<string, Entry>()
  /** The hosts `environment list` named last (null: it failed, or has not answered and no file was read). */
  let paired: string[] | null = null
  /** Probes start only once this session's `environment list` named the hosts (never from the file alone). */
  let listed = false
  let envDue = 0
  let envLoading: Promise<void> | null = null
  const inFlight = new Map<string, Promise<void>>()
  /** Hosts asked to be probed again right after the probe in flight (its rows predate the ask). */
  const reprobe = new Set<string>()
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  let lastWritten = ''
  let lastSignature = ''

  const fresh = (host: PairedHost): Entry => ({ host, probedAt: null, reachable: null, reason: null, version: null, capabilities: null, worktrees: null, deviceId: null, rowsAt: null, rowsFresh: false, memory: null, agents: null, seenAt: null, due: 0, agentsDue: 0, memoryDue: 0, backoff: 0 })

  // Last-known hosts first, so their rows show (stale, checking) before anything answers.
  if (opts.file && existsSync(opts.file)) {
    let text = ''
    try { text = readFileSync(opts.file, 'utf8') } catch {}
    for (const s of parseSaved(text)) {
      entries.set(s.id, { ...fresh({ id: s.id, environmentId: s.environmentId, name: s.name, runtimeId: null }), seenAt: s.seenAt ?? null, version: s.version ?? null, capabilities: s.capabilities ?? null, agents: s.agents ?? null, memory: s.memory ?? null, rowsAt: s.rowsAt ?? null, worktrees: Array.isArray(s.worktrees) ? s.worktrees : null })
    }
    if (entries.size) paired = [...entries.keys()]
    lastWritten = JSON.stringify({ version: FILE_VERSION, hosts: [...entries.values()].map(savedOf) })
  }

  const visible = () => (paired ?? []).map((id) => entries.get(id)).filter((e): e is Entry => !!e)

  function persist(): void {
    if (!opts.file) return
    const text = JSON.stringify({ version: FILE_VERSION, hosts: visible().map(savedOf) })
    if (text === lastWritten) return
    try {
      mkdirSync(join(opts.file, '..'), { recursive: true })
      const tmp = `${opts.file}.${process.pid}.tmp`
      writeFileSync(tmp, text, { mode: 0o600 })
      renameSync(tmp, opts.file)
      lastWritten = text
    } catch (e) { log(`saving hosts failed: ${(e as Error).message}`) }
  }

  /** Tells the sidebar when what it shows changed (timestamps alone do not count). */
  function changed(): void {
    const t = now()
    const sig = JSON.stringify(visible().map((e) => { const v = viewOf(e, t); return [v.id, v.name, v.state, v.stale, v.reason, v.version, v.memory?.totalGB, v.memory?.availableGB, v.agents, v.remoteWorkers, e.worktrees, e.deviceId] }))
    if (sig === lastSignature) return
    lastSignature = sig
    opts.onChange?.()
  }

  function loadEnvironments(): Promise<void> {
    envDue = now() + ENV_EVERY_MS
    return (envLoading ??= run(['environment', 'list'])
      .then((result) => {
        const hosts = pairedHosts(result)
        const devices = pairedDeviceIds(result)
        for (const h of hosts) {
          const e = entries.get(h.id) ?? fresh(h)
          entries.set(h.id, e)
          e.host = h
          e.deviceId = devices.get(h.id) ?? null
        }
        for (const id of [...entries.keys()]) if (!hosts.some((h) => h.id === id)) entries.delete(id)
        paired = hosts.map((h) => h.id)
        listed = true
        persist()
      })
      .catch((e: Error) => {
        // Treated as no paired host: nothing probes and the sidebar shows what it shows without hosts.
        // The file stays: one failed read does not forget the hosts.
        if (paired?.length) log(`orca environment list failed: ${safeReason(e)}`)
        paired = null
        listed = false
      })
      .finally(() => { envLoading = null; changed(); pump() }))
  }

  async function probe(e: Entry): Promise<void> {
    const t0 = now()
    const want = { worktrees: true, agents: t0 >= e.agentsDue, memory: t0 >= e.memoryDue }
    if (want.agents) e.agentsDue = t0 + AGENTS_EVERY_MS
    if (want.memory) e.memoryDue = t0 + MEMORY_EVERY_MS
    let p: Awaited<ReturnType<typeof probeHost<PsWorktree>>>
    try { p = await probeHost<PsWorktree>(e.host, run, { want, now }) }
    catch (err) { p = { host: e.host, at: t0, reachable: false, status: null, worktrees: null, agents: null, memory: null, errors: { status: safeReason(err) } } }
    if (stopped) return
    const t = now()
    e.probedAt = t
    if (p.reachable && p.status) {
      e.reachable = true
      e.backoff = 0
      e.due = t + PROBE_EVERY_MS
      e.seenAt = p.at
      e.version = p.status.version
      e.capabilities = p.status.capabilities
      // A read that failed keeps the last good one: rows, agents and memory each stand alone.
      if (p.worktrees) {
        e.worktrees = p.worktrees; e.rowsAt = p.at; e.rowsFresh = true
        try { opts.onRows?.({ id: e.host.id, name: e.host.name, pairedDeviceId: e.deviceId }, p.worktrees, p.at) } catch (err) { log(`reading ${e.host.name}'s turns failed: ${safeReason(err)}`) }
      }
      if (p.agents) e.agents = p.agents
      if (p.memory) e.memory = p.memory
      e.reason = p.errors.worktrees ? `worktree list failed: ${p.errors.worktrees}` : null
    } else {
      e.reachable = false
      e.backoff = e.backoff ? Math.min(e.backoff * 2, BACKOFF_MAX_MS) : PROBE_EVERY_MS
      e.due = t + e.backoff
      e.reason = p.errors.status ?? `Orca reports it ${p.status?.connectionState ?? 'unreachable'}`
    }
    persist()
    changed()
  }

  /** Starts the due probes that fit: at most MAX_PROBES at once, one per host, the longest-waiting first. */
  function pump(): void {
    if (stopped || !paired || !listed) return
    const t = now()
    const due = visible().filter((e) => !inFlight.has(e.host.id) && e.due <= t).sort((a, b) => a.due - b.due)
    for (const e of due) {
      if (inFlight.size >= MAX_PROBES) break
      const job = probe(e).catch((err: Error) => log(`probing ${e.host.name} failed: ${safeReason(err)}`)).finally(() => { inFlight.delete(e.host.id); if (reprobe.delete(e.host.id) && !stopped) { const again = entries.get(e.host.id); if (again) again.due = 0 } pump() })
      inFlight.set(e.host.id, job)
    }
  }

  /** One look: the environment list when due, then the due probes. */
  function tick(): void {
    if (stopped) return
    if (now() >= envDue && !envLoading) void loadEnvironments()
    pump()
  }

  return {
    tick,
    start(): void {
      if (timer) return
      stopped = false
      tick()
      timer = setInterval(tick, TICK_MS)
      ;(timer as unknown as { unref?: () => void }).unref?.()
    },
    stop(): void {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
    },
    /** Resolves when the environment read and every probe in flight have settled (tests). */
    async idle(): Promise<void> {
      while (envLoading || inFlight.size) await Promise.all([envLoading, ...inFlight.values()])
    },
    inFlight: () => [...inFlight.keys()],
    /**
     * Makes `hostId` due now (a terminal on it was just closed): probed at once when it fits, else first in
     * line. A probe of it already in flight is followed by exactly one more. Unknown host, stopped poller or
     * hosts not listed yet: nothing.
     */
    probeSoon(hostId: string): void {
      if (stopped || !paired || !listed) return
      const e = entries.get(hostId)
      if (!e || !paired.includes(hostId)) return
      if (inFlight.has(hostId)) { reprobe.add(hostId); return }
      e.due = 0
      pump()
    },
    /** The paired hosts with how they stand (src/automations.ts reads the reachable ones); [] while none is paired. Never probes. */
    targets(): HostTarget[] {
      const t = now()
      return visible().map((e) => { const v = viewOf(e, t); return { host: e.host, reachable: e.reachable, stale: v.stale, seenAt: e.seenAt } })
    },
    /** The paired hosts and their last rows; null while no host is paired. Never starts a probe. */
    view(): RemoteHosts | null {
      const list = visible()
      if (!list.length) return null
      const t = now()
      const hosts = list.map((e) => viewOf(e, t))
      return {
        hosts,
        worktrees: list.flatMap((e, i) => (e.worktrees?.length ? [{ host: { id: e.host.id, name: e.host.name, stale: hosts[i].stale, seenAt: e.seenAt }, worktrees: e.worktrees, pairedDeviceId: e.deviceId }] : []))
      }
    }
  }
}

export type HostPoller = ReturnType<typeof createHostPoller>

// ---------- the end of remote turns ----------

/**
 * A paired host's agent whose turn just ended, from what its `worktree ps` row already says (`prompt`
 * and `lastAssistantMessage`): enough for a summary card without its transcript, which is on that host.
 * `pane` is host-prefixed (relabelWorktrees), `worktreeId` the row's id (`remote:…`), `key` the hash
 * of the message.
 */
export type RemoteTurn = { pane: string; hostId: string; worktreeId: string; prompt: string; lastAssistant: string; at: number; key: string; orcaSession: string | null; agentType: string | null; /** Orca's task title for the agent (`taskTitle`, else `displayName`), when it was dispatched with one. */ task: string | null }

/** Pure: Orca's task title for a paired host's agent, as fromPs reads it into AgentInfo.task; null when it has none. */
export const remoteTask = (a: Pick<PsAgent, 'taskTitle' | 'displayName'>): string | null => {
  const t = a.taskTitle ?? a.displayName ?? null
  return typeof t === 'string' && t.trim() ? t : null
}

/** Pure: the hash a turn is known by (its final message), so one message is summarized once. */
export const turnKey = (message: string) => createHash('sha256').update(message).digest('hex').slice(0, 24)

/** Orca's word that the agent's own turn is over: done, waiting or blocked, or working only on background work. */
const turnOver = (a: { state?: string; mainAgent?: { state?: string } | null }) =>
  a.state === 'done' || a.state === 'waiting' || a.state === 'blocked' || (a.state === 'working' && (a.mainAgent?.state === 'done' || a.mainAgent?.state === 'waiting'))

/**
 * Pure: the turns that ended in a host's fresh rows and were not summarized yet (`seen`: pane → key of
 * the last message summarized). A working agent, an agent with no final message, or one whose message
 * is the one already seen gives none: repeated polls of a finished turn give nothing.
 */
export function endedTurns(hostId: string, worktrees: PsWorktree[], seen: Record<string, string>, at: number): RemoteTurn[] {
  const out: RemoteTurn[] = []
  for (const w of worktrees) {
    if (w.isArchived || !w.worktreeId) continue
    for (const a of w.agents ?? []) {
      const message = typeof a.lastAssistantMessage === 'string' ? a.lastAssistantMessage.trim() : ''
      if (!a.paneKey || !message || !turnOver(a)) continue
      const key = turnKey(message)
      if (seen[a.paneKey] === key) continue
      out.push({ pane: a.paneKey, hostId, worktreeId: `remote:${w.worktreeId}`, prompt: typeof a.prompt === 'string' ? a.prompt : '', lastAssistant: message, at: typeof a.updatedAt === 'number' ? a.updatedAt : at, key, orcaSession: a.orcaSessionId ?? null, agentType: a.agentType ?? null, task: remoteTask(a) })
    }
  }
  return out
}

/**
 * Which remote turns were already handed to the summarizer: pane → message key, in `file`
 * (~/.orca-flow/remote-turns.json, written atomically), so a restart does not summarize them again.
 * `take` returns the new turns of a host's fresh rows and records them at once: at most one summary
 * per (pane, message), even when the writer then fails. A pane its host no longer lists is forgotten.
 * `want(pane)` (default: every pane) leaves out the panes the sidebar does not show (the host's own
 * chats, src/worker.ts ownedRemotePanes): their turns are neither returned nor recorded, so no summary is
 * spent on them, and a pane that becomes shown later has its last turn taken by the next probe.
 */
export function turnTracker(opts: { file?: string | null; log?: (line: string) => void } = {}) {
  let seen: Record<string, string> = {}
  if (opts.file && existsSync(opts.file)) {
    try { const d = JSON.parse(readFileSync(opts.file, 'utf8')); if (d && typeof d.seen === 'object' && !Array.isArray(d.seen)) seen = d.seen } catch {}
  }
  const save = () => {
    if (!opts.file) return
    try {
      mkdirSync(join(opts.file, '..'), { recursive: true })
      const tmp = `${opts.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, seen }), { mode: 0o600 })
      renameSync(tmp, opts.file)
    } catch (e) { opts.log?.(`saving remote turns failed: ${(e as Error).message}`) }
  }
  return {
    take(hostId: string, worktrees: PsWorktree[], at: number, want: (pane: string) => boolean = () => true): RemoteTurn[] {
      const turns = endedTurns(hostId, worktrees, seen, at).filter((t) => want(t.pane))
      const listed = new Set(worktrees.flatMap((w) => (w.agents ?? []).map((a) => a.paneKey).filter(Boolean)))
      const prefix = `${hostId}|`
      const next: Record<string, string> = {}
      for (const [pane, key] of Object.entries(seen)) if (!pane.startsWith(prefix) || listed.has(pane)) next[pane] = key
      for (const t of turns) next[t.pane] = t.key
      const changed = JSON.stringify(next) !== JSON.stringify(seen)
      seen = next
      if (changed) save()
      return turns
    },
    seen: () => ({ ...seen })
  }
}
