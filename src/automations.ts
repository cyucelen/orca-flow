// The Orca automations of this Mac and of the paired hosts, read in the background so a snapshot never waits on them
// (Settings → Features → Automations; the worker makes this poller only while that switch is on).
//
// Built on skills/orca-flow/scripts/automations.mjs (the shared contract with `orca-flow automations`: the reads,
// ownership, schedule words, failed runs). This file adds only the timing, the last-known data and its file, and
// the views the pane draws.
//
// - Every READ_EVERY_MS: this Mac (`automations list`, reusing the bots read's list while it is fresh, plus
//   `automations runs --limit 20` and `project list`), and each paired host the host poller says is reachable,
//   through readAutomations (at most 2 hosts at once, each command bounded by PROBE_TIMEOUT_MS). Reads run on
//   this file's own timer only: `view()` never starts one. `reread(hostId)` reads one host at once (after an action).
// - Paired hosts off (`targets()` null): this Mac only, never `--environment`, and no saved host is shown.
// - The last good data of each host goes to ~/.orca-flow/automations.json (written atomically): its id, name
//   and environment id, its projects (id and name, for ownership) and only what the rows need (no prompt).
//   A host that does not answer, or that the host poller calls unavailable, keeps its rows, stale, with when
//   they were seen; never dropped, never shown as off because of it.
// - Run → session: the read asks for the PANE_RUNS_LIMIT newest runs and keeps, per host, those that carry a
//   `terminalPaneKey` (paneRuns: automation id, run number, status, the host's own pane key, time). Earlier reads'
//   pane runs are kept too (merged by automation and run number, newest MAX_PANE_RUNS), so a run that fell out of
//   the window keeps its still-open session attached. A failed runs read changes nothing. The file is version 2;
//   a version 1 file (no paneRuns) still loads.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { displayName, failedRun, missedRunInWords, readAutomations, scheduleInWords, withOwners, type AutomationItem, type OwnerCoordinator, type PaneRun } from '../skills/orca-flow/scripts/automations.mjs'
import { LOCAL_HOST, PROBE_TIMEOUT_MS, safeReason } from '../skills/orca-flow/scripts/hosts.mjs'
import type { HostRun, HostTarget } from './hosts.ts'
import type { AutomationView } from './protocol.ts'

export const READ_EVERY_MS = 5 * 60_000
/** How long the bots read's `automations list` stands in for this Mac's own list read. */
export const LIST_FRESH_MS = 5 * 60_000
/** Data older than this (two missed reads) is stale even when its host answers. */
export const STALE_AFTER_MS = 2 * READ_EVERY_MS + 60_000
export const TICK_MS = 5_000
/** The most pane runs kept per host (one small object each): the newest by time. */
export const MAX_PANE_RUNS = 200
export const LOCAL_NAME = 'This Mac'

/** What a row needs of an automation (no prompt): what automations.json keeps. */
export type SavedItem = Omit<AutomationItem, 'promptStart' | 'owner'>
type Project = { id: string; displayName: string }
type Entry = {
  host: { id: string; name: string }
  environmentId: string | null
  items: SavedItem[]
  projects: Project[]
  /** The runs that named their session's pane (see the header), newest first. */
  paneRuns: PaneRun[]
  seenAt: number | null
  /** The items came from a read of this session (not from automations.json). */
  fresh: boolean
  /** The last read of this session answered (null: not read yet this session). */
  ok: boolean | null
  reason: string | null
  due: number
}

const FILE_VERSION = 2
type Saved = { id: string; name: string; environmentId: string | null; seenAt: number | null; projects: Project[]; items: SavedItem[]; paneRuns?: PaneRun[] }

/** Pure: automations.json's text → saved hosts; anything broken reads as none. */
export function parseSaved(text: string): Saved[] {
  try {
    const d = JSON.parse(text)
    if ((d?.version !== 1 && d?.version !== FILE_VERSION) || !Array.isArray(d.hosts)) return []
    return d.hosts.filter((h: any) => typeof h?.id === 'string' && typeof h.name === 'string' && Array.isArray(h.items))
  } catch { return [] }
}

/** Pure: the saved pane runs that are well formed (anything else is dropped). */
export const validPaneRuns = (v: unknown): PaneRun[] =>
  (Array.isArray(v) ? v : []).filter((r) => typeof r?.automationId === 'string' && typeof r.paneKey === 'string' && r.paneKey !== '' && typeof r.status === 'string')
    .map((r) => ({ automationId: r.automationId, runNumber: typeof r.runNumber === 'number' ? r.runNumber : null, status: r.status, paneKey: r.paneKey, at: typeof r.at === 'number' ? r.at : null }))

/**
 * Pure: the pane runs after a read: the read's runs win (their status is current), earlier ones stay when the read no
 * longer reaches them; newest first, at most MAX_PANE_RUNS. Two runs are the same when automation and number agree
 * (a run without a number is the same when its pane key agrees).
 */
export function mergePaneRuns(kept: PaneRun[], read: PaneRun[]): PaneRun[] {
  const id = (r: PaneRun) => `${r.automationId}|${r.runNumber ?? `pane:${r.paneKey}`}`
  const all = new Map<string, PaneRun>()
  for (const r of [...kept, ...read]) all.set(id(r), r)
  return [...all.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MAX_PANE_RUNS)
}

/** Pure: an item as automations.json keeps it: no prompt, no owner (owners are worked out at each view). */
export function savedItem(it: AutomationItem): SavedItem {
  const { promptStart: _p, owner: _o, ...rest } = it
  return rest
}

/** The command a pane action runs for an automation: its id, and `--environment` on a paired host. */
export function automationArgv(it: { id: string; host: { id: string }; environmentId: string | null }, action: 'run' | 'on' | 'off'): string[] {
  const env = it.host.id === LOCAL_HOST || !it.environmentId ? [] : ['--environment', it.environmentId]
  return action === 'run' ? ['automations', 'run', it.id, ...env] : ['automations', 'edit', it.id, action === 'on' ? '--enabled' : '--disabled', ...env]
}

/** What the card says after an action went through. */
export const actionLine = (name: string, host: string, action: 'run' | 'on' | 'off') =>
  `${name} on ${host}: ${action === 'run' ? 'started a run' : action === 'on' ? 'turned on' : 'turned off'}`

/** Why an action on an automation of a host that is not answering is refused. */
export const unavailableLine = (host: string) => `${host} is unavailable; try when it is back.`

/** The owners withOwners reads: a coordinator's name, its repos and its folder. */
export type AutomationOwner = OwnerCoordinator & { key: string; dir: string }

/**
 * Pure: the views of the hosts shown (this Mac first), with owners worked out from the coordinators and
 * each host's projects (then this Mac's). A remote host is stale while the host poller calls it stale or
 * unavailable, or while its own last read failed or came from the file; this Mac only while its read failed
 * or came from the file, or is older than STALE_AFTER_MS.
 */
export function viewsOf(entries: Entry[], targets: HostTarget[] | null, coordinators: AutomationOwner[], now: number): AutomationView[] {
  const target = new Map((targets ?? []).map((t) => [t.host.id, t]))
  const shown = entries.filter((e) => e.host.id === LOCAL_HOST || target.has(e.host.id))
  const items = shown.flatMap((e) => e.items.map((it) => ({ ...it, promptStart: '', owner: null }) as AutomationItem))
  const owned = withOwners({ hosts: shown.map((e) => ({ host: e.host, ok: true, items: [], projects: e.projects })), items }, coordinators)
  const byName = new Map(coordinators.map((c) => [c.name, c]))
  const entryOf = new Map(shown.map((e) => [e.host.id, e]))
  return owned.map((it): AutomationView => {
    const e = entryOf.get(it.host.id)!
    const t = target.get(it.host.id)
    const old = e.seenAt === null || now - e.seenAt > STALE_AFTER_MS
    const stale = it.host.id === LOCAL_HOST ? !e.fresh || e.ok === false || old : !t || t.stale || t.reachable === false || !e.fresh || e.ok === false || old
    const owner = it.owner ? byName.get(it.owner) ?? null : null
    const runs = it.runs?.length ? it.runs : it.lastRun ? [{ ...it.lastRun, workspaceId: null }] : []
    return {
      key: it.key, id: it.id, owner: owner?.name ?? null, ownerKey: owner?.key ?? null,
      host: { id: it.host.id, name: it.host.id === LOCAL_HOST ? LOCAL_NAME : e.host.name },
      name: displayName(it.name, owner), agent: it.agentId, enabled: it.enabled, schedule: scheduleInWords(it.rrule, it.timezone),
      nextRunAt: it.nextRunAt, path: it.path, missedRun: missedRunInWords(it.missedRunPolicy, it.missedRunGraceMinutes),
      runs, failed: failedRun(runs[0] ?? null), stale, seenAt: e.seenAt,
      panes: e.paneRuns.filter((r) => r.automationId === it.id).map(({ runNumber, status, paneKey }) => ({ runNumber, status, paneKey }))
    }
  })
}

/**
 * `targets()`: the paired hosts (the host poller's targets), or null while Paired hosts is off. `localList()`: the
 * bots read's last `automations list` of this Mac and when it answered, or null; while it is fresh this Mac's list
 * is not read again.
 */
export function createAutomationsPoller(opts: { run: HostRun; file?: string | null; now?: () => number; timeoutMs?: number; targets: () => HostTarget[] | null; localList?: () => { automations: unknown[]; at: number } | null; onChange?: () => void; log?: (line: string) => void }) {
  const now = opts.now ?? Date.now
  const log = opts.log ?? (() => {})
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS
  const entries = new Map<string, Entry>()
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  let loading: Promise<void> | null = null
  let lastWritten = ''
  let lastSignature = ''

  const fresh = (host: { id: string; name: string }, environmentId: string | null): Entry => ({ host, environmentId, items: [], projects: [], paneRuns: [], seenAt: null, fresh: false, ok: null, reason: null, due: 0 })

  if (opts.file && existsSync(opts.file)) {
    let text = ''
    try { text = readFileSync(opts.file, 'utf8') } catch {}
    for (const s of parseSaved(text)) entries.set(s.id, { ...fresh({ id: s.id, name: s.name }, s.environmentId ?? null), seenAt: s.seenAt ?? null, projects: Array.isArray(s.projects) ? s.projects : [], items: s.items, paneRuns: validPaneRuns(s.paneRuns) })
    lastWritten = JSON.stringify({ version: FILE_VERSION, hosts: [...entries.values()].map(savedOf) })
  }

  function savedOf(e: Entry): Saved {
    return { id: e.host.id, name: e.host.name, environmentId: e.environmentId, seenAt: e.seenAt, projects: e.projects.map((p) => ({ id: p.id, displayName: p.displayName })), items: e.items, paneRuns: e.paneRuns }
  }

  function persist(): void {
    if (!opts.file) return
    // Every host read is kept, paired now or not: `view` shows only the paired ones, and the host list
    // can be empty for a while at start (before `environment list` answers) without forgetting any.
    const text = JSON.stringify({ version: FILE_VERSION, hosts: [...entries.values()].map(savedOf) })
    if (text === lastWritten) return
    try {
      mkdirSync(join(opts.file, '..'), { recursive: true })
      const tmp = `${opts.file}.${process.pid}.tmp`
      writeFileSync(tmp, text, { mode: 0o600 })
      renameSync(tmp, opts.file)
      lastWritten = text
    } catch (e) { log(`saving automations failed: ${(e as Error).message}`) }
  }

  function changed(): void {
    const sig = JSON.stringify([...entries.values()].map((e) => [e.host.id, e.ok, e.fresh, e.items, e.paneRuns]))
    if (sig === lastSignature) return
    lastSignature = sig
    opts.onChange?.()
  }

  /** This Mac's list from the bots read while it is fresh; every other command goes to Orca. */
  const run = (args: string[]) => {
    if (args.length === 2 && args[0] === 'automations' && args[1] === 'list') {
      const cached = opts.localList?.()
      if (cached && now() - cached.at < LIST_FRESH_MS) return Promise.resolve({ automations: cached.automations })
    }
    return opts.run(args, { timeoutMs })
  }

  /** Reads this Mac (when `local`) and `remote` hosts once, and keeps what answered. */
  async function read(local: boolean, remote: HostTarget[]): Promise<void> {
    const t0 = now()
    if (local) (entries.get(LOCAL_HOST) ?? entries.set(LOCAL_HOST, fresh({ id: LOCAL_HOST, name: LOCAL_NAME }, null)).get(LOCAL_HOST)!).due = t0 + READ_EVERY_MS
    for (const t of remote) {
      const e = entries.get(t.host.id) ?? entries.set(t.host.id, fresh({ id: t.host.id, name: t.host.name }, t.host.environmentId)).get(t.host.id)!
      e.host = { id: t.host.id, name: t.host.name }
      e.environmentId = t.host.environmentId
      e.due = t0 + READ_EVERY_MS
    }
    let result: Awaited<ReturnType<typeof readAutomations>>
    try { result = await readAutomations({ run, hosts: remote.map((t) => t.host), timeoutMs, local }) }
    catch (err) { log(`reading automations failed: ${safeReason(err)}`); return }
    if (stopped) return
    const at = now()
    for (const h of result.hosts) {
      const e = entries.get(h.host.id)
      if (!e) continue
      if (h.ok) {
        e.items = h.items.map(savedItem)
        e.projects = h.projects.filter((p) => typeof p?.id === 'string' && typeof p.displayName === 'string').map((p) => ({ id: p.id, displayName: p.displayName }))
        // Runs unreadable (null): the pane runs known so far stay; nothing is concluded from a missing read.
        if (h.paneRuns) e.paneRuns = mergePaneRuns(e.paneRuns, h.paneRuns)
        e.seenAt = at
        e.fresh = true
        e.ok = true
        e.reason = null
      } else {
        // The last good rows stay, stale.
        e.ok = false
        e.reason = h.error ?? 'no answer'
      }
    }
    persist()
    changed()
  }

  /** Starts the due reads, one batch at a time. */
  function tick(): void {
    if (stopped || loading) return
    const t = now()
    const local = (entries.get(LOCAL_HOST)?.due ?? 0) <= t
    const remote = (opts.targets() ?? []).filter((x) => x.reachable === true && (entries.get(x.host.id)?.due ?? 0) <= t)
    if (!local && !remote.length) return
    loading = read(local, remote).catch((e: Error) => log(`reading automations failed: ${safeReason(e)}`)).finally(() => { loading = null })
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
    /** Resolves when the read in flight has settled (tests). */
    async idle(): Promise<void> {
      while (loading) await loading
    },
    /** Reads one host at once (after an action on one of its automations), after any read in flight. */
    async reread(hostId: string): Promise<void> {
      while (loading) await loading
      const target = hostId === LOCAL_HOST ? null : (opts.targets() ?? []).find((t) => t.host.id === hostId)
      if (hostId !== LOCAL_HOST && !target) return
      loading = read(hostId === LOCAL_HOST, target ? [target] : []).finally(() => { loading = null })
      await loading
    },
    /** The automation behind a pane key, with what an action on it needs; null when it is not shown. */
    find(key: string): { id: string; name: string; host: { id: string; name: string }; environmentId: string | null; stale: boolean } | null {
      const targets = opts.targets()
      for (const e of entries.values()) {
        if (e.host.id !== LOCAL_HOST && !(targets ?? []).some((t) => t.host.id === e.host.id)) continue
        const it = e.items.find((i) => i.key === key)
        if (!it) continue
        const t = targets?.find((x) => x.host.id === e.host.id)
        const stale = e.host.id !== LOCAL_HOST && (!t || t.reachable !== true || e.ok === false)
        return { id: it.id, name: it.name, host: { id: e.host.id, name: e.host.id === LOCAL_HOST ? LOCAL_NAME : e.host.name }, environmentId: e.environmentId, stale }
      }
      return null
    },
    /** The automations to show, owners worked out from `coordinators`. Never starts a read. */
    view(coordinators: AutomationOwner[]): AutomationView[] {
      return viewsOf([...entries.values()], opts.targets(), coordinators, now())
    }
  }
}

export type AutomationsPoller = ReturnType<typeof createAutomationsPoller>
