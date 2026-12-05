// Who each agent works for. The user's coordinators are folders under COORDINATOR_HOME, each with
// a COORDINATOR_FILE, added to Orca as folder workspaces; a coordinator's session is the agent
// running in its workspace. Orca's orchestration records, for every worker dispatch, the run it
// belongs to, and every run records the terminal that dispatched it. So: worker pane -> dispatch ->
// run -> dispatching terminal -> one of the user's coordinators, or another agent whose own
// coordinator we look up the same way. Anything nobody dispatched belongs to 'you'.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Coordinator, CoordinatorSessions, LinearSent, Look, WorkspaceRow } from './protocol.ts'

import { conversationRows, memberRows, terminalPane, unambiguousSession, validSessions } from './coordinator-sessions.ts'
import { bootstrapCoordinator } from './coordinator-bootstrap.ts'
import { mapLimit } from './pool.ts'
import { hostIdOf, hostKey, LOCAL_HOST } from '../skills/orca-flow/scripts/hosts.mjs'

export const COORDINATOR_HOME = join(homedir(), 'orca', 'coordinators')
export const COORDINATOR_FILE = 'coordinator.json'
/** Who each agent worked for, remembered so an agent resumed in a new terminal keeps its place. */
export const OWNERS_FILE = join(homedir(), '.orca-flow', 'owners.json')

export type CoordinatorInfo = Coordinator & { dir: string; about: string }

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

/**
 * A coordinator's home: a folder under the coordinator home or one holding a coordinator file. It
 * has no code checkout, install or dev server, so it never counts against the worktree limit.
 */
export function isCoordinatorHome(path: string | null | undefined, root = COORDINATOR_HOME): boolean {
  if (!path) return false
  return path === root || path.startsWith(`${root}/`) || existsSync(join(path, COORDINATOR_FILE))
}

/** The user's coordinators on disk: one folder each under the coordinator home. */
export function readCoordinators(root = COORDINATOR_HOME): CoordinatorInfo[] {
  if (!existsSync(root)) return []
  const out: CoordinatorInfo[] = []
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name)
    const c = readJson<{ name?: string; repos?: string[]; about?: string; look?: Look; linearTeams?: unknown; bots?: unknown; sessions?: unknown }>(join(dir, COORDINATOR_FILE))
    const linearTeams = Array.isArray(c?.linearTeams) ? c.linearTeams.filter((t): t is string => typeof t === 'string') : []
    // The Orca bots it adopted, by name (src/bots.ts groups them under it).
    const bots = Array.isArray(c?.bots) ? c.bots.filter((b): b is string => typeof b === 'string' && b.trim().length > 0) : []
    if (!c?.name) continue
    const sessions = validSessions(c.sessions)
    out.push({ key: c.name, name: c.name, repos: c.repos ?? [], about: c.about ?? '', dir, workspaceId: null, look: c.look ?? null, linearTeams, bots,
      ...(c.sessions !== undefined ? { sessions: sessions ?? { version: 1, current: null, members: [] }, ...(!sessions ? { sessionNotice: 'Invalid session configuration. Repair coordinator.json before associating a session.' } : {}) } : {}) })
  }
  return out
}

/** Names become folder names and appear in the panel: short, lowercase, no surprises. */
export function validateName(name: string, existing: string[]): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(name)) return 'Use lowercase letters, digits and dashes'
  if (existing.includes(name)) return `${name} already exists`
  return null
}

/**
 * Writes a new coordinator's folder. It starts owning every project; it narrows its own scope in
 * its COORDINATOR_FILE as the user tells it what it is for.
 */
export function scaffoldCoordinator(root: string, input: { name: string; look: Look | null }): string {
  const dir = join(root, input.name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, COORDINATOR_FILE), JSON.stringify({ name: input.name, repos: [], about: '', look: input.look, sessions: { version: 1, current: null, members: [] } }, null, 2) + '\n')
  bootstrapCoordinator(dir)
  return dir
}

/** What the orchestration records say: which terminal dispatched each worker pane. */
export type Lineage = {
  /** worker pane -> terminal handle of the agent that dispatched it: its lead when the lead's terminal is open, else the run's coordinator */
  dispatcherOf: Map<string, string>
  /** terminal handle -> pane */
  paneOf: Map<string, string>
  /** closed terminal handle -> the folder it ran in */
  dirOfTerminal?: Map<string, string>
  /** Run routes remain independent of current-session selection. */
  runs?: { id: string; terminal: string }[]
  /** worker pane -> whether its dispatch is still open or has settled (worker_done, abandoned) */
  dispatchOf?: Map<string, 'open' | 'settled'>
  /** worker pane -> its dispatch id (an open one when it has one), to find how it was routed */
  dispatchIdOf?: Map<string, string>
  /**
   * A worker running on a paired host, verified by that host's own record of it: `hostKey(hostId,
   * terminal handle on the host)` -> who dispatched it and whether its dispatch is open. The handle is
   * the host's, so remoteRowsOf joins it to a host agent only by that agent's `address`.
   */
  hostDispatchOf?: Map<string, { dispatcher: string; state: 'open' | 'settled' }>
  /** worker pane -> that dispatch's run and task, and whether it was kept open (a lead): what the lead ledger records (src/lost-leads.ts) */
  attemptOf?: Map<string, Attempt>
  /**
   * No lineage pass has landed yet (the worker's empty start value): an agent only the runs could place is marked
   * `provisional` by assignCoordinators instead of being taken as one of your own chats.
   */
  pending?: boolean
}

/**
 * One dispatch of a live worker pane: its run and task, whether it is kept open after it reports (how
 * leads are started), and the task it was started from (a worker's helper has one; a lead its run's
 * coordinator started has none). `keepable`: it still holds its task (not settled) and its terminal is
 * Orca's own, with no retain and no release asked for yet, so `worker-keep-open` still has something to
 * do (src/keep-leads-open.ts).
 */
export type Attempt = { dispatchId: string; runId: string; taskId: string; keptOpen: boolean; parentTask?: string | null; keepable?: boolean }

/** Dispatch states after which the agent no longer holds its task: it reported, or was ended. */
const SETTLED = new Set(['succeeded', 'failed', 'abandoned', 'cancelled', 'canceled', 'stopped'])

/**
 * Pure: the user's coordinator each agent works for and, when some other agent dispatched it, that
 * agent's pane (so the tree can nest it). Chains are followed a few levels deep.
 *
 * Orca's own parent pane comes first: a lead can start its worker inside its coordinator's run, so
 * the run's coordinator terminal says nothing about which agent started it. The run lineage is
 * the fallback for an agent with no known parent pane.
 *
 * An agent resumed in a new terminal has neither (Orca gives the new pane no parent, and its old
 * dispatch failed when the old terminal closed). For it, the remembered owner (`owners`, see
 * `rememberOwners`) applies: live lineage wins, memory only replaces 'you'.
 */
/**
 * Legacy migration candidate only: a single independent, undispatched root. Multiple roots
 * require explicit association; their provider, focus, age, title and child count do not decide.
 */
export function coordinatorSession<A extends { paneKey: string; parentPane: string | null; orcaSession?: string | null; agentType?: string | null; live?: boolean }>(agents: A[], dispatched: (pane: string) => boolean = () => false): A | null {
  return unambiguousSession(agents, dispatched)
}

export function assignCoordinators(rows: WorkspaceRow[], coordinators: CoordinatorInfo[], lineage: Lineage, owners: Owners = {}): WorkspaceRow[] {
  // A coordinator's session is its own agent in its folder workspace; other agents there (a lead or
  // worker it started in a tab of its folder) work for it.
  const coordinatorByPane = new Map<string, string>()
  const folderOf = new Map<string, string>()
  for (const c of coordinators) for (const row of rows) if (row.path === c.dir) {
    // Every row of a member's conversation is the coordinator, a stale pane from before a restart included.
    const legacy = c.sessions ? null : coordinatorSession(row.agents, (pane) => lineage.dispatchOf?.has(pane) ?? false)
    const members = c.sessions ? c.sessions.members.flatMap((m) => memberRows(m, [row])) : legacy ? conversationRows(row.agents, legacy) : []
    for (const a of row.agents) members.includes(a) ? coordinatorByPane.set(a.paneKey, c.key) : folderOf.set(a.paneKey, c.key)
  }
  const coordinatorByTerminal = new Map([...lineage.paneOf].filter(([, pane]) => coordinatorByPane.has(pane)).map(([handle, pane]) => [handle, coordinatorByPane.get(pane)!]))
  for (const c of coordinators) for (const m of c.sessions?.members ?? []) for (const terminal of m.terminals) coordinatorByTerminal.set(terminal, c.key)
  // Legacy provenance is kept only until explicit membership exists.
  for (const [handle, dir] of lineage.dirOfTerminal ?? []) {
    const c = coordinators.find((c) => c.dir === dir)
    if (c && !c.sessions) coordinatorByTerminal.set(handle, c.key)
  }
  const agentPanes = new Set(rows.flatMap((r) => r.agents.map((a) => a.paneKey)))
  const parentOf = new Map(rows.flatMap((r) => r.agents.filter((a) => a.parentPane).map((a) => [a.paneKey, a.parentPane!])))
  const known = new Set(coordinators.map((c) => c.key))
  const agents = rows.flatMap((r) => r.agents)
  const sessionOf = new Map(agents.filter((a) => a.orcaSession).map((a) => [a.paneKey, a.orcaSession!]))
  const paneOfSession = new Map([...sessionOf].map(([pane, session]) => [session, pane]))
  // The remembered owner: by the agent's Orca session, or by its pane when Orca gave it no session.
  const remembered = (pane: string): { coordinator: string; leadPane: string | null } | null => {
    const owner = owners[sessionOf.get(pane) ?? pane]
    if (!owner || !known.has(owner.coordinator)) return null
    const lead = owner.leadSession ? (paneOfSession.get(owner.leadSession) ?? (agentPanes.has(owner.leadSession) ? owner.leadSession : null)) : null
    return { coordinator: owner.coordinator, leadPane: lead && lead !== pane && coordinatorByPane.get(lead) !== owner.coordinator ? lead : null }
  }
  // `provisional`: only while the lineage is pending, for a 'you' that nothing but the runs could still change.
  type Placement = { coordinator: string; leadPane: string | null; provisional?: true }
  const pending = lineage.pending === true
  const coordinatorOfPane = (pane: string, depth = 0): Placement => {
    const live = liveCoordinatorOfPane(pane, depth)
    const found = live.coordinator === 'you' ? (remembered(pane) ?? live) : live
    // An agent in a coordinator's folder works for that coordinator, nested under a lead of its own if it has one.
    const folder = folderOf.get(pane)
    return folder && found.coordinator !== folder ? { coordinator: folder, leadPane: null } : found
  }
  const liveCoordinatorOfPane = (pane: string, depth: number): Placement => {
    const parent = parentOf.get(pane)
    // A parent pane that is no longer open (a coordinator that slept) says nothing; use the runs.
    if (parent && agentPanes.has(parent) && depth <= 4) {
      const coordinator = coordinatorByPane.get(parent)
      if (coordinator) return { coordinator, leadPane: null }
      const above = coordinatorOfPane(parent, depth + 1)
      // Nested under a parent that is itself still unplaced: it moves with that parent, so it waits with it.
      return { coordinator: above.coordinator, leadPane: parent, ...(above.provisional ? { provisional: true as const } : {}) }
    }
    const dispatcher = lineage.dispatcherOf.get(pane)
    // A coordinator's own session is placed by its membership, never by the runs.
    if (!dispatcher || depth > 4) return { coordinator: 'you', leadPane: null, ...(pending && !coordinatorByPane.has(pane) ? { provisional: true as const } : {}) }
    const coordinator = coordinatorByTerminal.get(dispatcher)
    if (coordinator) return { coordinator, leadPane: null }
    const leadPane = lineage.paneOf.get(dispatcher) ?? null
    return { coordinator: leadPane ? coordinatorOfPane(leadPane, depth + 1).coordinator : 'you', leadPane }
  }
  const terminalOf = new Map([...lineage.paneOf].map(([handle, pane]) => [pane, handle]))
  const placed = rows.map((row) => ({
    ...row,
    // Titles stay as Orca and the summary give them (summary, then Orca's conversation name, then its
    // task title): a worker the user talks to directly drifts from the last task it was handed.
    agents: row.agents.map((a) => ({ ...a, ...coordinatorOfPane(a.paneKey), terminal: terminalOf.get(a.paneKey) ?? null, dispatch: lineage.dispatchOf?.get(a.paneKey) ?? null }))
  }))
  return pending ? withProvisionalLeads(placed) : placed
}

/**
 * Pure: an agent nested (leadPane) under a provisional agent is provisional too, however it was placed itself, so a
 * held-back lead never leaves its team drawn as roots that jump under it a moment later.
 */
function withProvisionalLeads(rows: WorkspaceRow[]): WorkspaceRow[] {
  const agents = rows.flatMap((r) => r.agents)
  const held = new Set(agents.filter((a) => a.provisional).map((a) => a.paneKey))
  if (!held.size) return rows
  for (let grew = true; grew;) {
    grew = false
    for (const a of agents) if (!held.has(a.paneKey) && a.leadPane && held.has(a.leadPane)) { held.add(a.paneKey); grew = true }
  }
  return rows.map((row) => row.agents.some((a) => held.has(a.paneKey) && !a.provisional) ? { ...row, agents: row.agents.map((a) => held.has(a.paneKey) ? { ...a, provisional: true } : a) } : row)
}

// ---------- remembered owners ----------

/**
 * Agent -> the coordinator it worked for and the lead it nested under. Keyed by the agent's Orca
 * session (`orcaSessionId`, which survives a resume); an agent Orca gave no session is keyed by its
 * pane. `leadSession` is the lead's Orca session (its pane when it has none). `seen` is the day the
 * agent was last open, so entries for long-gone agents can be dropped.
 */
export type Owner = { coordinator: string; leadSession: string | null; seen?: string }
export type Owners = Record<string, Owner>

/** Entries for agents not open for this long are dropped. */
const FORGET_AFTER_DAYS = 30

/**
 * Pure: the owners store after these assignments, or null when nothing changed (so it is written
 * only on change). Every open agent with a coordinator is remembered; an agent that resolved to
 * 'you' leaves its entry alone, since that is exactly the case memory is for.
 */
export function rememberOwners(rows: WorkspaceRow[], owners: Owners, today = new Date().toISOString().slice(0, 10)): Owners | null {
  const agents = rows.flatMap((r) => r.agents)
  const sessionOf = new Map(agents.map((a) => [a.paneKey, a.orcaSession]))
  const next: Owners = {}
  const cutoff = new Date(Date.parse(today) - FORGET_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10)
  for (const [key, owner] of Object.entries(owners)) if (!owner.seen || owner.seen >= cutoff) next[key] = owner
  let changed = Object.keys(next).length !== Object.keys(owners).length
  for (const a of agents) {
    if (a.coordinator === 'you' || !a.paneKey) continue
    const key = a.orcaSession ?? a.paneKey
    const leadSession = a.leadPane ? (sessionOf.get(a.leadPane) ?? a.leadPane) : null
    const old = next[key]
    if (old && old.coordinator === a.coordinator && old.leadSession === leadSession && old.seen === today) continue
    next[key] = { coordinator: a.coordinator, leadSession, seen: today }
    changed = true
  }
  return changed ? next : null
}

export function readOwners(path = OWNERS_FILE): Owners {
  const data = readJson<Owners>(path)
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
}

export function writeOwners(owners: Owners, path = OWNERS_FILE): void {
  writeJsonFile(path, owners)
}

/** Write via a temp file and rename, so a reader never sees half a file. */
export function writeJsonFile(path: string, data: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  renameSync(tmp, path)
}

// ---------- remembered Linear sends ----------

/** Which coordinator each Linear team was last sent to, and sends no worktree links yet. */
export const LINEAR_FILE = join(homedir(), '.orca-flow', 'linear.json')
export type LinearMemory = { lastSent: Record<string, string>; sent: Record<string, LinearSent> }

export function readLinearMemory(path = LINEAR_FILE): LinearMemory {
  const d = readJson<Partial<LinearMemory>>(path)
  const obj = <T>(x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, T>) : {})
  return { lastSent: obj<string>(d?.lastSent), sent: obj<LinearSent>(d?.sent) }
}

export function writeLinearMemory(memory: LinearMemory, path = LINEAR_FILE): void {
  writeJsonFile(path, memory)
}

// ---------- loading the lineage from the orca CLI (slow on a busy machine, so cached) ----------

type Run = (args: string[], options?: { timeoutMs?: number; cwd?: string }) => Promise<any>

/** Runs `orca <args> --json`; a failure carries Orca's own error message, not just the exit code. */
export function orcaRunner(bin: string): Run {
  return (args, options = {}) =>
    new Promise((resolve, reject) => {
      execFile(bin, [...args, '--json'], { maxBuffer: 32 * 1024 * 1024, timeout: options.timeoutMs ?? 20_000, ...(options.cwd ? { cwd: options.cwd } : {}) }, (err, stdout) => {
        let parsed: any = null
        try {
          parsed = JSON.parse(stdout)
        } catch {}
        if (parsed?.ok) return resolve(parsed.result)
        if (parsed?.error?.message) return reject(Object.assign(new Error(parsed.error.message), { code: parsed.error.code, data: parsed.error.data }))
        if (err && (err as Error & { killed?: boolean }).killed) return reject(new Error(`orca ${args[0]} ${args[1] ?? ''} timed out`))
        if (args[0] === 'agent' && args[1] === 'launch') return reject(new Error('Orca did not return a launch receipt. Inspect the saved handover before retrying.'))
        reject(err ?? new Error(`orca ${args.join(' ')} failed`))
      })
    })
}

/** A run whose workers have all ended is checked again only after a while, in case it gets new ones. */
const quietRuns = new Map<string, number>()
const QUIET_RECHECK_MS = 5 * 60_000
/** Where a closed terminal ran never changes, so it is looked up once per worker (null: no folder known). */
const dirOfClosed = new Map<string, string | null>()
/** The handles in dirOfClosed whose answer is Orca's final one (TERMINAL_DIRS_FILE keeps only these). */
const dirSettled = new Set<string>()
/**
 * Where closed terminals ran, kept across worker starts (`{ handle: folder | null }`), so a cold start does not ask
 * Orca again for each closed coordinator terminal (one `terminal show` process each, before the first lineage lands).
 * Only Orca's final answers are kept: the folder its record names, or null when the record names none or Orca no
 * longer knows the handle (`terminal_handle_stale`). A timeout or any other failure is asked again by the next worker.
 */
export const TERMINAL_DIRS_FILE = join(homedir(), '.orca-flow', 'terminal-dirs.json')
/** Tests: where the closed terminals' folders are kept. */
export const lineageFiles: { terminalDirs: string } = { terminalDirs: TERMINAL_DIRS_FILE }
/** The file dirOfClosed was last filled from; read once per worker (and again when tests point elsewhere). */
let terminalDirsFrom: string | null = null
/** CLI reads a lineage pass runs at once: each is a process on a busy machine. */
export const LINEAGE_CONCURRENCY = 4
/**
 * Pages of a run's workers read per pass. Orca lists 100 a page, newest first, so a long run's earliest workers (a
 * lead it started first and still runs) are on a later page; without them that lead would lose its coordinator.
 */
const LINEAGE_PAGES = 10

/** The saved closed-terminal folders (null: Orca's record names none), or nothing for a missing, unreadable or malformed file; malformed entries are skipped. */
export function readTerminalDirs(path = lineageFiles.terminalDirs): Map<string, string | null> {
  const data = readJson<unknown>(path)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return new Map()
  return new Map(Object.entries(data as Record<string, unknown>).filter((e): e is [string, string | null] => e[0].length > 0 && (e[1] === null || (typeof e[1] === 'string' && e[1].length > 0))))
}

function loadTerminalDirs(): void {
  const path = lineageFiles.terminalDirs
  if (terminalDirsFrom === path) return
  terminalDirsFrom = path
  for (const [handle, dir] of readTerminalDirs(path)) if (!dirSettled.has(handle)) { dirOfClosed.set(handle, dir); dirSettled.add(handle) }
}

/** Saves the final answers for the handles some listed run still names (older ones are dropped); a failed write only costs the next start its reads. */
function saveTerminalDirs(handles: Set<string>): void {
  const keep = Object.fromEntries([...dirSettled].filter((h) => handles.has(h)).sort().map((h) => [h, dirOfClosed.get(h) ?? null]))
  try { writeJsonFile(lineageFiles.terminalDirs, keep) } catch {}
}

/** Tests: forget the closed terminals' folders and the quiet runs, as a fresh worker starts. */
export function resetLineageCache(): void {
  dirOfClosed.clear()
  dirSettled.clear()
  quietRuns.clear()
  terminalDirsFrom = null
}

/**
 * Every page of a run's workers (`worker-list --run <id> --full`), as one listing: Orca lists 100 a page, newest first,
 * so a long run's earliest workers (a lead it started first and still runs) are on a later page. A failed first page:
 * null (the run is skipped this pass). A failed later page: the pages read so far stand.
 */
async function listAllWorkers(run: Run, runId: string, includeRemote: boolean): Promise<{ workers: any[] } | null> {
  const workers: any[] = []
  let cursor: string | undefined
  for (let page = 0; page < LINEAGE_PAGES; page++) {
    const listed = await run(['orchestration', 'worker-list', '--run', runId, '--full', ...(includeRemote ? ['--include-remote'] : []), ...(cursor ? ['--cursor', cursor] : [])]).catch(() => null)
    if (!listed) { if (page === 0) return null; break }
    workers.push(...(listed.workers ?? []))
    cursor = listed.page?.hasMore && typeof listed.page.nextCursor === 'string' ? listed.page.nextCursor : undefined
    if (!cursor) break
  }
  return { workers }
}

/** The folder a terminal ran in, from Orca's record of it (kept after the terminal closes). */
export function dirOfTerminalRecord(t: { worktreePath?: string; worktreeId?: string } | null | undefined): string | null {
  return t?.worktreePath || t?.worktreeId?.split('::')[1] || null
}

/**
 * Every recent run with live workers: which terminal coordinates it and which panes it dispatched.
 * `worker-list` alone only shows the caller's own run, so each run is listed by id, every page of it
 * (each call is a process, so a few runs at a time: LINEAGE_CONCURRENCY). A coordinator that slept left its runs on its closed terminal; Orca
 * still knows which folder that terminal ran in.
 *
 * The full listing says which task started each worker (`projection.parent`). When that task's
 * terminal is open, it is the worker's dispatcher (a lead's worker nests under the lead even when
 * Orca recorded no parent pane); otherwise the run's coordinator is, as before.
 */
/**
 * Pure: the pane of a worker that runs on a paired host, re-keyed to that host as its rows are
 * (`hostKey`), or null for a worker of this machine or one whose record names no pane. A dispatch
 * record of this machine for a remote worker (checked on Orca with `server`) carries no pane at all;
 * those are joined by the host's own record instead (hostRecordsOf). This stays only for a record
 * that does name its pane; one that does not simply stays with 'you' (never matched to a local pane
 * by its title or name).
 */
export function remoteWorkerPane(w: any): string | null {
  const hostId = remoteWorkerHost(w)
  if (!hostId) return null
  const pane = w.paneKey ?? w.agentPaneKey ?? w.projection?.paneKey ?? w.projection?.agent?.paneKey ?? null
  return typeof pane === 'string' && pane ? hostKey(hostId, pane) : null
}

/** The paired host a worker record runs on (`projection.host.id`, `local` on this machine's own records), else null. */
export function remoteWorkerHost(w: any): string | null {
  const hostId = w?.projection?.host?.id ?? w?.hostId ?? null
  return typeof hostId === 'string' && hostId && hostId !== LOCAL_HOST ? hostId : null
}

/** What a paired host's own worker record says about one dispatch of ours. */
type HostRecord = { dispatchId: string; terminal: string; state: unknown; terminalState: unknown; parentTask: string | undefined }

/** Checked on caca: the host's records for the last verified answer, per `run|environmentId`, until a newer answer replaces them. */
const hostRecords = new Map<string, HostRecord[]>()
const HOST_READ_MS = 8_000

/**
 * The host's own records of the dispatches this machine's run listing shows for `environmentId`
 * (`worker-list --run <run> --on <environmentId> --full`). Only a record with the same run id and a
 * dispatch id this run lists for that environment counts, and only when it names the host's terminal
 * handle (an older host does not). A failed read reuses the last verified answer.
 */
async function hostRecordsOf(run: Run, runId: string, environmentId: string, dispatchIds: Set<string>): Promise<HostRecord[]> {
  const key = `${runId}|${environmentId}`
  let listed: any
  try { listed = await run(['orchestration', 'worker-list', '--run', runId, '--on', environmentId, '--full'], { timeoutMs: HOST_READ_MS }) } catch { return hostRecords.get(key) ?? [] }
  if (!Array.isArray(listed?.workers)) return hostRecords.get(key) ?? []
  const records: HostRecord[] = []
  for (const w of listed.workers) {
    if (w?.runId !== runId || typeof w.dispatchId !== 'string' || !dispatchIds.has(w.dispatchId)) continue
    if (typeof w.agentTerminalHandle !== 'string' || !w.agentTerminalHandle) continue
    const parent = w.projection?.parent?.taskId
    records.push({ dispatchId: w.dispatchId, terminal: w.agentTerminalHandle, state: w.workerState ?? w.state, terminalState: w.terminalState, parentTask: typeof parent === 'string' ? parent : undefined })
  }
  if (records.length) hostRecords.set(key, records)
  else hostRecords.delete(key)
  return records
}

/**
 * `includeRemote` (only while a host is paired, so the commands stay the same without one) asks
 * worker-list for workers on paired hosts too; one whose pane is known (remoteWorkerPane) nests under
 * the local lead or coordinator that dispatched it. It gets no dispatch id: the token-speed links and
 * routes read local panes only.
 *
 * This machine's record of a worker started on a paired host has no terminal or state (only `server`),
 * so the host's own record of that dispatch (hostRecordsOf) stands in for them. That worker lands in
 * `hostDispatchOf` under the host's terminal handle; remoteRowsOf joins it to a host agent by address.
 */
export async function loadLineage(run: Run, now = Date.now(), force = false, opts: { includeRemote?: boolean } = {}): Promise<Lineage> {
  const [terminals, runs] = await Promise.all([run(['terminal', 'list']), run(['orchestration', 'run-list', '--limit', '30', '--full'])])
  const paneOf = new Map<string, string>()
  // A background-launched terminal has no tab yet; its recorded pane still names its agent.
  for (const t of terminals.terminals ?? []) { const pane = terminalPane(t); if (pane) paneOf.set(t.handle, pane) }

  const dispatcherOf = new Map<string, string>()
  const dispatchOf = new Map<string, 'open' | 'settled'>()
  const dispatchIdOf = new Map<string, string>()
  const hostDispatchOf = new Map<string, { dispatcher: string; state: 'open' | 'settled' }>()
  const attemptOf = new Map<string, Attempt>()
  const coordinating = new Set<string>()
  // Every page of each run's workers is read a few runs at a time (LINEAGE_CONCURRENCY); the runs are then applied
  // below one after another, in run-list order, exactly as when each was read in turn.
  const wanted = ((runs.runs ?? []) as any[]).filter((r) => r.coordinator_handle && (force || now - (quietRuns.get(r.id) ?? -Infinity) >= QUIET_RECHECK_MS))
  const listedOf = new Map(await mapLimit(wanted, LINEAGE_CONCURRENCY, async (r: any) => [r.id, await listAllWorkers(run, r.id, opts.includeRemote === true)] as const))
  for (const r of wanted) {
    const handle: string = r.coordinator_handle
    const listed = listedOf.get(r.id)
    if (!listed) continue
    // The full record names fields differently from the concise one: read both.
    type Row = { terminal: any; state: any; terminalState: any; taskId: any; dispatchId: any; parentTask: any; remote: boolean; remotePane: string | null; hostPane: string | null; keptOpen: boolean; keepable: boolean }
    const rows: Row[] = (listed.workers ?? []).map((w: any) => ({ terminal: w.terminal ?? w.agentTerminalHandle, state: w.state ?? w.workerState, terminalState: w.terminalState, taskId: w.taskId, dispatchId: w.dispatchId, parentTask: w.projection?.parent?.taskId, remote: remoteWorkerHost(w) !== null, remotePane: remoteWorkerPane(w), hostPane: null, keptOpen: w.resource?.retainedReason === 'user_requested',
      keepable: w.resource?.ownershipState === 'owned' && !w.resource.retainedReason && (w.resource.releaseState ?? 'not_requested') === 'not_requested' && w.terminalState !== 'released' && !SETTLED.has(w.state ?? w.workerState) }))
    if (opts.includeRemote) {
      // One read per (run, host) for the workers this machine only knows by `server`.
      const byEnv = new Map<string, Map<string, Row>>()
      ;(listed.workers ?? []).forEach((w: any, i: number) => {
        const env = w?.server?.environmentId
        if (typeof env !== 'string' || !env || typeof w.dispatchId !== 'string') return
        if (!byEnv.has(env)) byEnv.set(env, new Map())
        byEnv.get(env)!.set(w.dispatchId, rows[i])
      })
      for (const [env, mine] of byEnv) {
        for (const rec of await hostRecordsOf(run, r.id, env, new Set(mine.keys()))) {
          const row = mine.get(rec.dispatchId)!
          Object.assign(row, { terminal: rec.terminal, state: rec.state, terminalState: rec.terminalState, parentTask: rec.parentTask, remote: true, remotePane: null, hostPane: hostKey(hostIdOf(env), rec.terminal) })
        }
      }
    }
    const active = rows.filter((w: any) => w.terminal && w.terminalState !== 'released')
    if (active.length === 0) {
      // A new run gets its first worker a moment after it is created; only an older one is quiet.
      if (now - Date.parse(r.created_at ?? '') > 30 * 60_000) quietRuns.set(r.id, now)
      continue
    }
    quietRuns.delete(r.id)
    coordinating.add(handle)
    // A task can have several dispatches (retries, follow-ups): prefer one whose terminal is open.
    const terminalOfTask = new Map<string, string>()
    for (const w of rows) {
      if (typeof w.taskId !== 'string' || !w.terminal || w.hostPane) continue
      const open = paneOf.has(w.terminal) && w.terminalState !== 'released'
      if (open || !terminalOfTask.has(w.taskId)) terminalOfTask.set(w.taskId, w.terminal)
    }
    for (const w of active) {
      // A remote worker's terminal is the host's own handle, never in this machine's terminal list.
      const pane = w.hostPane ?? (w.remote ? w.remotePane : paneOf.get(w.terminal))
      if (!pane) continue
      const creator = typeof w.parentTask === 'string' ? terminalOfTask.get(w.parentTask) : undefined
      const dispatcher = creator && creator !== w.terminal && paneOf.has(creator) ? creator : handle
      if (w.hostPane) {
        // The host's handle is no pane here: remoteRowsOf joins it to the host's agent by address.
        if (hostDispatchOf.get(pane)?.state !== 'open') hostDispatchOf.set(pane, { dispatcher, state: SETTLED.has(w.state) ? 'settled' : 'open' })
        continue
      }
      dispatcherOf.set(pane, dispatcher)
      // A follow-up sent to a settled worker opens a new dispatch on the same terminal: any open one wins.
      if (dispatchOf.get(pane) !== 'open') {
        dispatchOf.set(pane, SETTLED.has(w.state) ? 'settled' : 'open')
        if (typeof w.dispatchId === 'string' && !w.remote) dispatchIdOf.set(pane, w.dispatchId)
        if (typeof w.dispatchId === 'string' && typeof w.taskId === 'string' && !w.remote) attemptOf.set(pane, { dispatchId: w.dispatchId, runId: r.id, taskId: w.taskId, keptOpen: w.keptOpen, keepable: w.keepable, parentTask: typeof w.parentTask === 'string' ? w.parentTask : null })
      }
    }
  }

  // The folder each closed coordinator terminal ran in: saved ones first, then Orca, a few at a time.
  loadTerminalDirs()
  const closed = [...coordinating].filter((handle) => !paneOf.has(handle))
  const learned = (await mapLimit(closed.filter((handle) => !dirOfClosed.has(handle)), LINEAGE_CONCURRENCY, async (handle) => {
    // Orca's record, or its word that the handle is gone for good: both final. Anything else is asked again next worker.
    let final = true
    const shown = await run(['terminal', 'show', '--terminal', handle]).catch((e: { code?: unknown }) => { final = e?.code === 'terminal_handle_stale'; return null })
    dirOfClosed.set(handle, dirOfTerminalRecord(shown?.terminal))
    if (final) dirSettled.add(handle)
    return final
  })).some(Boolean)
  if (learned) saveTerminalDirs(new Set(((runs.runs ?? []) as any[]).map((r) => r.coordinator_handle).filter((h): h is string => typeof h === 'string')))
  const dirOfTerminal = new Map<string, string>()
  for (const handle of closed) {
    const dir = dirOfClosed.get(handle)
    if (dir) dirOfTerminal.set(handle, dir)
  }
  return { dispatcherOf, paneOf, dirOfTerminal, dispatchOf, dispatchIdOf, hostDispatchOf, attemptOf, runs: (runs.runs ?? []).filter((r: any) => r.coordinator_handle).map((r: any) => ({ id: r.id, terminal: r.coordinator_handle })) }
}

/** Changes a coordinator's look in its file, keeping everything else. */
export function writeLook(dir: string, look: Look): void {
  const path = join(dir, COORDINATOR_FILE)
  const data = readJson<Record<string, unknown>>(path) ?? {}
  writeFileSync(path, JSON.stringify({ ...data, look }, null, 2) + '\n')
}

/** Deletes a coordinator's folder; refuses anything that is not a direct child of the home. */
export function deleteFolder(dir: string, root = COORDINATOR_HOME): void {
  const parent = join(dir, '..')
  if (parent !== root || dir === root || !existsSync(join(dir, COORDINATOR_FILE))) throw new Error(`refusing to delete ${dir}`)
  rmSync(dir, { recursive: true, force: true })
}


/**
 * Reads, changes and compare-and-swaps a coordinator's sessions in one synchronous step, so
 * overlapping refreshes in this worker cannot interleave between the read and the write. Returns
 * what is on disk afterwards; unreadable files and invalid sessions are never overwritten.
 */
export function updateCoordinatorSessions(dir: string, change: (onDisk: CoordinatorSessions | undefined) => CoordinatorSessions | undefined): CoordinatorSessions | undefined {
  const data = readJson<Record<string, unknown>>(join(dir, COORDINATOR_FILE))
  if (!data) throw new Error('Coordinator configuration could not be read; it was not overwritten.')
  const onDisk = data.sessions === undefined ? undefined : validSessions(data.sessions)
  if (data.sessions !== undefined && !onDisk) throw new Error('Invalid session configuration; it was not overwritten.')
  const next = change(onDisk)
  if (!next || JSON.stringify(next) === JSON.stringify(onDisk)) return onDisk
  writeCoordinatorSessions(dir, next, { sessions: onDisk })
  return next
}

/** Persist explicit membership atomically without changing scope, appearance or other config. */
export function writeCoordinatorSessions(dir: string, sessions: CoordinatorSessions, expected?: { sessions: CoordinatorSessions | undefined }): void {
  const path = join(dir, COORDINATOR_FILE)
  const data = readJson<Record<string, unknown>>(path)
  if (!data) throw new Error('Coordinator configuration could not be read; it was not overwritten.')
  if (expected && JSON.stringify(data.sessions) !== JSON.stringify(expected.sessions)) throw new Error('Session configuration changed. Refresh Sessions and try again; the newer selection was preserved.')
  writeJsonFile(path, { ...data, sessions })
}
