// Leads Orca gave up on in a restart, and bringing them back.
//
// When Orca (or the Mac) restarts, every agent exits. On relaunch Orca's orchestration recovery
// finds a lead's terminal gone and abandons its dispatch: worker `abandoned`, stage
// `terminal_missing`, last error RESTART_ERROR, dispatch `failed`, task back to `ready`. It closes
// the lead's tab and forgets it as a sleeping agent, so the sidebar, which builds its tree from live
// terminals, loses it. Its conversation is intact, and Orca keeps what it needs to reopen it.
//
// Mail to an abandoned dispatch from its run's coordinator (`orchestration send --to dispatch:<id>`)
// makes Orca reopen that same conversation in a new terminal, under a follow-up dispatch and task in
// the same run, with working mail. That is Restore. The coordinator must hold the run: Orca admits
// the terminal bound to the run, or the one in the run's coordinator pane; a dead or unbound one is
// refused (`consumer_fenced`).
//
// Everything here reads Orca's CLI (run-list, worker-list --full, worker-show --full, task-list);
// nothing reads Orca's databases. The CLI does not say whether Orca kept the conversation's resume
// session; a receipt that says `started_fresh` is how we learn it did not.
//
// Placement: a lead shows under the coordinator the ledger (LEADS_FILE, written while it was live)
// names, else the one the remembered owners name for its Orca session, else the coordinator whose
// session ran its run, else the coordinator whose folder it ran in.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Attempt, CoordinatorInfo, Lineage, Owners } from './coordinators.ts'
import { writeJsonFile } from './coordinators.ts'
import type { Capacity, LostLead, RestoreOutcome, WorkspaceRow } from './protocol.ts'

/** Which coordinator and run each lead belongs to, and what Restore needs, recorded while it is live. */
export const LEADS_FILE = join(homedir(), '.orca-flow', 'leads.json')
/** Saved by hand after the 2026-11-30 restart, before the ledger existed: `<date>-lost-leads.json`. */
export const RECOVERY_DIR = join(homedir(), '.orca-flow', 'reboot-recovery')
/** Orca's last error on a worker whose terminal was gone when Orca came back (its startup recovery, and only it, writes this). */
export const RESTART_ERROR = 'The assigned worker terminal is no longer live after orchestration recovery.'
/** Leads abandoned longer ago than this are not offered: their work has likely moved on. */
export const LOST_WINDOW_DAYS = 3
/** Ledger entries for leads not seen live for this long are dropped. */
const FORGET_AFTER_DAYS = 30

export const RESTORE_SUBJECT = 'Orca restarted: continue your task'
export const RESTORE_BODY = [
  'Orca restarted and closed your terminal; this message reopened your conversation in a new one.',
  'You are still the lead for the same work: continue your task as before, from where you left off.',
  'Your task and dispatch IDs changed: use the commands in the preamble above to reach your coordinator.',
  'As a lead, end your turns without reporting: send no worker_done until the user says the work is done.'
].join(' ')

// ---------- the ledger ----------

/** One lead as it was last seen live. `restoredAs`: the dispatch Restore continued it as. */
export type LeadRecord = {
  dispatchId: string
  runId: string
  taskId: string
  coordinator: string
  /** The run's coordinator terminal and its pane, when recorded: Orca admits the terminal in that pane after a restart. */
  coordinatorHandle: string | null
  coordinatorPane: string | null
  title: string
  agentType: string | null
  path: string | null
  paneKey: string
  orcaSession: string | null
  seen: string
  restoredAs?: string
}
/** Keyed by dispatch id. */
export type LeadLedger = Record<string, LeadRecord>

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

export function readLeads(path = LEADS_FILE): LeadLedger {
  const data = readJson<LeadLedger>(path)
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
}

export function writeLeads(ledger: LeadLedger, path = LEADS_FILE): void {
  writeJsonFile(path, ledger)
}

/** A lead: started kept open (how coordinators start leads), or told so at spawn. */
const isLead = (attempt: Attempt, role: string | undefined) => attempt.keptOpen || role === 'lead'

/**
 * Pure: the ledger after these rows, or null when nothing changed (so it is written only on
 * change). Every open lead with a coordinator and a known dispatch is recorded; entries for leads
 * not seen for FORGET_AFTER_DAYS go.
 */
export function rememberLeads(rows: WorkspaceRow[], lineage: Pick<Lineage, 'attemptOf' | 'paneOf' | 'runs'>, ledger: LeadLedger, today = new Date().toISOString().slice(0, 10)): LeadLedger | null {
  const cutoff = new Date(Date.parse(today) - FORGET_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10)
  const next: LeadLedger = {}
  for (const [id, entry] of Object.entries(ledger)) if (entry && entry.seen >= cutoff) next[id] = entry
  let changed = Object.keys(next).length !== Object.keys(ledger).length
  for (const row of rows) for (const a of row.agents) {
    const attempt = lineage.attemptOf?.get(a.paneKey)
    if (!attempt || a.coordinator === 'you' || a.live === false || !isLead(attempt, a.summary?.role)) continue
    const handle = lineage.runs?.find((r) => r.id === attempt.runId)?.terminal ?? null
    const old = next[attempt.dispatchId]
    const entry: LeadRecord = {
      dispatchId: attempt.dispatchId, runId: attempt.runId, taskId: attempt.taskId, coordinator: a.coordinator,
      coordinatorHandle: handle, coordinatorPane: (handle && lineage.paneOf.get(handle)) ?? old?.coordinatorPane ?? null,
      title: a.title, agentType: a.agentType, path: row.path, paneKey: a.paneKey, orcaSession: a.orcaSession, seen: today,
      ...(old?.restoredAs ? { restoredAs: old.restoredAs } : {})
    }
    if (old && JSON.stringify(old) === JSON.stringify(entry)) continue
    next[attempt.dispatchId] = entry
    changed = true
  }
  return changed ? next : null
}

/** What the hand-saved recovery files say about a lost lead, by its old pane. */
export type RecoveredLead = { title: string; agentType: string | null; orcaSession: string | null }

/** The leads in every `*-lost-leads.json` under `dir` (see RECOVERY_DIR), by pane; later files win. */
export function readRecoveredLeads(dir = RECOVERY_DIR): Map<string, RecoveredLead> {
  const out = new Map<string, RecoveredLead>()
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir).filter((f) => f.endsWith('-lost-leads.json')).sort()) {
    const data = readJson<{ leads?: { pane?: unknown; title?: unknown; agent?: unknown; orcaSession?: unknown }[] }>(join(dir, name))
    for (const l of data?.leads ?? []) {
      if (typeof l.pane !== 'string') continue
      out.set(l.pane, { title: typeof l.title === 'string' ? l.title : '', agentType: typeof l.agent === 'string' ? l.agent : null, orcaSession: typeof l.orcaSession === 'string' ? l.orcaSession : null })
    }
  }
  return out
}

// ---------- detection ----------

/** The fields of a `worker-list --full` row this reads. */
export type ListedWorker = {
  dispatchId?: string
  taskId?: string
  runId?: string
  workerState?: string
  terminalState?: string | null
  resource?: { ownershipState?: string; retainedReason?: string | null; worktreeId?: string; endpointId?: string } | null
  projection?: { stage?: { detail?: string } | null } | null
}
/** The fields of a `worker-show --full` result this reads. */
export type ShownWorker = {
  dispatch?: { id?: string; runId?: string; taskId?: string; followUpOf?: string | null; assigneePaneKey?: string | null; lastFailure?: string | null } | null
  worker?: { state?: string; stage?: string; lastError?: string | null; updatedAt?: string; worktreeId?: string; startOptions?: { agent?: string | null } | null } | null
}

/**
 * Pure: the listed workers that may be leads lost in a restart: abandoned with their terminal
 * missing, still owning their terminal resource (what Orca reopens from), and leads: kept open
 * (`retainedReason` user_requested) or recorded as leads in the ledger. Workers that were mid-task
 * are left out.
 */
export function restartCandidates(rows: ListedWorker[], ledger: LeadLedger): ListedWorker[] {
  return rows.filter((w) => typeof w.dispatchId === 'string' && w.workerState === 'abandoned' && w.projection?.stage?.detail === 'terminal_missing'
    && w.resource?.ownershipState === 'owned' && (w.resource.retainedReason === 'user_requested' || Boolean(ledger[w.dispatchId])))
}

/** Pure: Orca's own record says this worker was abandoned by its restart recovery, within the window. */
export function lostInRestart(shown: ShownWorker, now = Date.now(), windowDays = LOST_WINDOW_DAYS): boolean {
  const w = shown.worker
  const at = Date.parse(w?.updatedAt ?? '')
  return w?.state === 'abandoned' && w.stage === 'terminal_missing' && (w.lastError ?? shown.dispatch?.lastFailure) === RESTART_ERROR
    && Number.isFinite(at) && now - at <= windowDays * 86_400_000
}

/** Pure: every dispatch some follow-up continued (directly or down a chain of follow-ups). */
export function continuedDispatches(followUpOf: Map<string, string | null | undefined>): Set<string> {
  const out = new Set<string>()
  for (const of of followUpOf.values()) {
    let id = of
    while (id && !out.has(id)) { out.add(id); id = followUpOf.get(id) ?? null }
  }
  return out
}

/** A lost lead before placement: what Orca says, plus the title and Orca session found for it. */
export type FoundLead = Omit<LostLead, 'coordinator' | 'sender' | 'repo'> & { paneKey: string | null; orcaSession: string | null }

type Run = (args: string[], options?: { timeoutMs?: number }) => Promise<any>

/** A follow-up never changes what it continues: looked up once per dispatch, for the worker's life. */
const followUpCache = new Map<string, string | null>()
/** Pages of retained workers read per run; lost leads are retained, so this covers far more than a busy run holds. */
const MAX_PAGES = 5
/** worker-show calls per scan to find follow-ups; the cache makes later scans cheap. */
const MAX_SHOWS = 40

/** "Codex ready", "claude": nothing a person would recognise the lead by. */
export const genericTitle = (title: string | null | undefined, agent: string | null) =>
  !title?.trim() || /^(claude|codex|cursor|gemini|opencode|grok|agent)( ready)?$/i.test(title.trim()) || title.trim().toLowerCase() === agent?.toLowerCase()

/**
 * Reads Orca for leads lost in a restart: every recent run's retained workers, each candidate's
 * full record (it must carry RESTART_ERROR and fall in the window), and the run's newer workers in
 * the candidate's workspace, to leave out a lead some follow-up already continued (Restore, or its
 * coordinator mailing it). Titles: the ledger's, else the recovery file's, else the task's.
 */
export async function findLostLeads(run: Run, ledger: LeadLedger, recovered: Map<string, RecoveredLead> = new Map(), now = Date.now()): Promise<FoundLead[]> {
  const runs: { id: string }[] = (await run(['orchestration', 'run-list', '--limit', '30', '--full']))?.runs ?? []
  const found: FoundLead[] = []
  let shows = 0
  const show = async (id: string): Promise<ShownWorker | null> => (await run(['orchestration', 'worker-show', '--dispatch', id, '--full']).catch(() => null)) as ShownWorker | null
  for (const r of runs) {
    if (!r?.id || r.id === 'run_legacy_local') continue
    const retained: ListedWorker[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = await run(['orchestration', 'worker-list', '--run', r.id, '--terminal-state', 'retained', '--full', '--limit', '100', ...(cursor ? ['--cursor', cursor] : [])]).catch(() => null)
      retained.push(...(listed?.workers ?? []))
      cursor = listed?.page?.hasMore ? listed.page.nextCursor : undefined
      if (!cursor) break
    }
    const candidates = restartCandidates(retained, ledger)
    if (!candidates.length) continue
    const shown = new Map<string, ShownWorker>()
    for (const c of candidates) {
      const s = await show(c.dispatchId!)
      if (s && lostInRestart(s, now)) shown.set(c.dispatchId!, s)
    }
    if (!shown.size) continue
    // A follow-up is newer than the restart: on the newest page, in a lost lead's workspace, and
    // started by a later Orca runtime than the one that started the lead (`endpointId`).
    const newest: ListedWorker[] = (await run(['orchestration', 'worker-list', '--run', r.id, '--full', '--limit', '100']).catch(() => null))?.workers ?? []
    const lostIn = candidates.filter((c) => shown.has(c.dispatchId!)).map((c) => ({ workspace: c.resource?.worktreeId, runtime: c.resource?.endpointId }))
    const followUpOf = new Map<string, string | null | undefined>()
    for (const w of newest) {
      const id = w.dispatchId
      const later = (l: { workspace?: string; runtime?: string }) => l.workspace === w.resource?.worktreeId && (!l.runtime || !w.resource?.endpointId || l.runtime !== w.resource.endpointId)
      if (!id || shown.has(id) || !lostIn.some(later)) continue
      if (!followUpCache.has(id) && shows < MAX_SHOWS) {
        shows++
        const s = await show(id)
        if (s) followUpCache.set(id, s.dispatch?.followUpOf ?? null)
      }
      if (followUpCache.has(id)) followUpOf.set(id, followUpCache.get(id))
    }
    const continued = continuedDispatches(followUpOf)
    const lost = [...shown].filter(([id]) => !continued.has(id) && !ledger[id]?.restoredAs)
    if (!lost.length) continue
    const tasks: { id?: string; title?: string }[] = (await run(['orchestration', 'task-list', '--run', r.id]).catch(() => null))?.tasks ?? []
    for (const [id, s] of lost) {
      const kept = ledger[id]
      const pane = s.dispatch?.assigneePaneKey ?? kept?.paneKey ?? null
      const saved = pane ? recovered.get(pane) : undefined
      const agentType = s.worker?.startOptions?.agent ?? kept?.agentType ?? saved?.agentType ?? null
      const task = tasks.find((t) => t.id === s.dispatch?.taskId)?.title
      const title = [kept?.title, saved?.title, task].find((t) => !genericTitle(t, agentType)) ?? task ?? agentType ?? 'Lead'
      const worktreeId = s.worker?.worktreeId ?? ''
      found.push({
        dispatchId: id, runId: s.dispatch?.runId ?? r.id, taskId: s.dispatch?.taskId ?? '', title, agentType, worktreeId,
        path: worktreeId.split('::')[1] ?? kept?.path ?? null, lostAt: Date.parse(s.worker?.updatedAt ?? '') || now,
        paneKey: pane, orcaSession: kept?.orcaSession ?? saved?.orcaSession ?? null
      })
    }
  }
  return found
}

// ---------- placement ----------

/** The coordinator whose sessions ran in `handle` (a coordinator member's recorded terminals). */
export function coordinatorOfTerminal(handle: string | null | undefined, coordinators: Pick<CoordinatorInfo, 'key' | 'sessions'>[]): string | null {
  if (!handle) return null
  return coordinators.find((c) => c.sessions?.members.some((m) => m.terminals.includes(handle) || m.bindings?.some((b) => b.terminal === handle)))?.key ?? null
}

/**
 * Pure: the coordinator a lost lead shows under: the ledger's, else the remembered owner of its Orca
 * session (owners.json, written for every live agent), else the coordinator whose session ran its
 * run (`runHandle`, the run's coordinator terminal), else another recorded lead of the same run's,
 * else the coordinator whose folder it ran in; 'you' when nothing says.
 */
export function placeLostLead(lead: Pick<FoundLead, 'dispatchId' | 'runId' | 'path' | 'paneKey' | 'orcaSession'>, ctx: { ledger: LeadLedger; owners: Owners; coordinators: Pick<CoordinatorInfo, 'key' | 'dir' | 'sessions'>[]; runHandle: string | null }): string {
  const known = (key: string | null | undefined) => (key && ctx.coordinators.some((c) => c.key === key) ? key : null)
  const owner = (key: string | null | undefined) => (key ? known(ctx.owners[key]?.coordinator) : null)
  return known(ctx.ledger[lead.dispatchId]?.coordinator)
    ?? owner(lead.orcaSession) ?? owner(lead.paneKey)
    ?? coordinatorOfTerminal(ctx.runHandle, ctx.coordinators)
    ?? known(Object.values(ctx.ledger).find((e) => e.runId === lead.runId)?.coordinator)
    ?? ctx.coordinators.find((c) => lead.path && (lead.path === c.dir || lead.path.startsWith(`${c.dir}/`)))?.key
    ?? 'you'
}

/**
 * Pure: the live terminal Restore sends from, the way Orca admits a run's coordinator: the run's own
 * coordinator terminal when it lives; else the live terminal in the coordinator pane the ledger
 * recorded for the run (Orca admits that pane); else a live terminal of the coordinator session that
 * ran the run (it may since have been resumed in the same pane, or not: Orca then refuses, and the
 * coordinator has to take its run back). Null: no live coordinator session.
 */
export function senderFor(lead: Pick<LostLead, 'dispatchId' | 'runId' | 'coordinator'>, ctx: { runHandle: string | null; live: Map<string, string>; ledger: LeadLedger; coordinators: Pick<CoordinatorInfo, 'key' | 'sessions'>[] }): string | null {
  if (ctx.runHandle && ctx.live.has(ctx.runHandle)) return ctx.runHandle
  const pane = ctx.ledger[lead.dispatchId]?.coordinatorPane ?? Object.values(ctx.ledger).find((e) => e.runId === lead.runId && e.coordinatorPane)?.coordinatorPane
  if (pane) for (const [handle, p] of ctx.live) if (p === pane) return handle
  const c = ctx.coordinators.find((c) => c.key === lead.coordinator)
  const members = c?.sessions?.members ?? []
  const ran = members.filter((m) => ctx.runHandle && (m.terminals.includes(ctx.runHandle) || m.bindings?.some((b) => b.terminal === ctx.runHandle)))
  // The member that ran the run first; then its current session, which Orca admits only if it holds the run.
  const ordered = [...ran, ...members.filter((m) => m.id === c?.sessions?.current && !ran.includes(m))]
  for (const m of ordered) {
    const handles = [...m.terminals, ...(m.bindings ?? []).map((b) => b.terminal)].reverse()
    const live = handles.find((h) => ctx.live.has(h))
    if (live) return live
  }
  return null
}

/** The project a lead's checkout belongs to: a worktree's folder under its project (`…/<repo>/<worktree>`), or the coordinator's name. */
export function repoOf(path: string | null, coordinator: string): string {
  const parts = (path ?? '').split('/').filter(Boolean)
  if (parts.length < 2) return parts[0] ?? coordinator
  const parent = parts[parts.length - 2]
  return parent === 'coordinators' ? parts[parts.length - 1] : parent
}

/** Pure: the lost leads as the sidebar shows them: placed, with the terminal each Restore sends from. */
export function placeAll(found: FoundLead[], ctx: { ledger: LeadLedger; owners: Owners; coordinators: Pick<CoordinatorInfo, 'key' | 'dir' | 'sessions'>[]; runs: { id: string; terminal: string | null }[]; live: Map<string, string> }): LostLead[] {
  return found.map((f) => {
    const runHandle = ctx.runs.find((r) => r.id === f.runId)?.terminal ?? null
    const coordinator = placeLostLead(f, { ...ctx, runHandle })
    const { paneKey: _pane, orcaSession: _session, ...lead } = f
    return { ...lead, coordinator, repo: repoOf(f.path, coordinator), sender: senderFor({ ...f, coordinator }, { ...ctx, runHandle }) }
  }).sort((a, b) => a.lostAt - b.lostAt || a.dispatchId.localeCompare(b.dispatchId))
}

// ---------- restore ----------

/**
 * Pure: whether `n` more agents fit in memory now, by the sidebar's own capacity reading. Critical
 * memory pressure refuses; otherwise the free memory after the margin must hold `n` typical agent
 * sessions (a lead's dev servers are not started by Restore). Unknown memory does not block.
 */
export function restoreFits(capacity: Capacity | null | undefined, n: number): { ok: true } | { ok: false; error: string } {
  if (!capacity || n <= 0) return { ok: true }
  const what = n === 1 ? 'this lead' : `${n} leads`
  if (capacity.pressure === 'critical') return { ok: false, error: `Memory pressure is critical: not restoring ${what}. Free memory first (Sleep finished sessions), then Restore again.` }
  if (capacity.freeGB === null) return { ok: true }
  const needGB = Math.round(n * capacity.agentGB * 10) / 10
  if (capacity.freeGB < needGB) return { ok: false, error: `Restoring ${what} needs about ${needGB} GB; ${Math.max(0, capacity.freeGB)} GB is free after the ${capacity.marginGB} GB margin. Free memory first (Sleep finished sessions), or restore fewer.` }
  return { ok: true }
}

/** What a failed send said, as the user's next step. */
function sendError(e: Error & { code?: string }, lead: LostLead, coordinatorName: string): Pick<RestoreOutcome, 'code' | 'error' | 'coordinator'> {
  switch (e.code) {
    case 'consumer_fenced':
      return { code: 'unbound', coordinator: lead.coordinator, error: `${coordinatorName} does not hold this lead's run (${lead.runId}) since the restart. In ${coordinatorName}, run \`orca-flow resume\` to take it back, then Restore again. Nothing was sent.` }
    case 'worker_workspace_gone':
      return { code: 'workspace', error: `Its workspace was removed, so its conversation cannot be reopened there. Nothing was sent.` }
    default:
      return { code: 'failed', error: e.message || 'Orca refused the restore.' }
  }
}

/**
 * Restores one lost lead by mailing its old dispatch from `from` (a live terminal of its run's
 * coordinator): Orca reopens its conversation under a follow-up dispatch in the same run. Then keeps
 * that dispatch open (a lead; Orca closes a finished follow-up on its own otherwise) and marks the
 * old task as continued, so it is not offered again as ready. Those two are best effort: a failure is
 * a warning, the lead is back either way.
 *
 * `started_fresh` means Orca could not reopen the conversation and started a new lead with the
 * restart note and a summary of its earlier work: reported as an error, the new lead left running.
 */
export async function restoreLead(run: Run, lead: LostLead, from: string, coordinatorName = lead.coordinator): Promise<RestoreOutcome> {
  let receipt: any
  try {
    receipt = await run(['orchestration', 'send', '--from', from, '--to', `dispatch:${lead.dispatchId}`, '--type', 'dispatch', '--subject', RESTORE_SUBJECT, '--body', RESTORE_BODY], { timeoutMs: 120_000 })
  } catch (e) {
    return { dispatchId: lead.dispatchId, ok: false, ...sendError(e as Error, lead, coordinatorName) }
  }
  const restored = typeof receipt?.dispatchId === 'string' && typeof receipt.terminal === 'string'
    ? { dispatchId: receipt.dispatchId as string, taskId: String(receipt.taskId ?? ''), terminal: receipt.terminal as string, delivery: String(receipt.delivery ?? '') }
    : undefined
  if (!restored) return { dispatchId: lead.dispatchId, ok: false, code: 'failed', error: `Orca did not start a follow-up for it (delivery: ${receipt?.delivery ?? 'unknown'}).` }
  const warnings: string[] = []
  // Orca answers once the reopened agent took the restart note; a start it did not see through
  // (a Codex that came up at its sign-in screen, for one) is back but needs a look.
  if (typeof receipt.state === 'string' && receipt.state !== 'ready') warnings.push(`Orca reopened it, but its agent did not report ready (${receipt.state}${receipt.stage ? `, ${receipt.stage}` : ''}): look at its terminal.`)
  try { await run(['orchestration', 'worker-keep-open', '--dispatch', restored.dispatchId]) } catch (e) { warnings.push(`It was not kept open: ${(e as Error).message}`) }
  try {
    await run(['orchestration', 'task-update', '--from', from, '--id', lead.taskId, '--status', 'failed', '--result', `Continued as ${restored.taskId} (dispatch ${restored.dispatchId}) after Orca restarted.`])
  } catch (e) { warnings.push(`Its old task ${lead.taskId} still says ready: ${(e as Error).message}`) }
  if (restored.delivery === 'started_fresh') return { dispatchId: lead.dispatchId, ok: false, code: 'fresh', restored, warnings, error: `Orca could not reopen its conversation: it started a fresh ${lead.agentType ?? 'agent'} lead with the restart note and a summary of the earlier work.` }
  return { dispatchId: lead.dispatchId, ok: true, restored, ...(warnings.length ? { warnings } : {}) }
}

/** Pure: the ledger after a restore: the old entry points at its follow-up, so it is never offered again. */
export function markRestored(ledger: LeadLedger, lead: LostLead, restoredAs: string, today = new Date().toISOString().slice(0, 10)): LeadLedger {
  const old = ledger[lead.dispatchId]
  return { ...ledger, [lead.dispatchId]: { ...(old ?? { dispatchId: lead.dispatchId, runId: lead.runId, taskId: lead.taskId, coordinator: lead.coordinator, coordinatorHandle: null, coordinatorPane: null, title: lead.title, agentType: lead.agentType, path: lead.path, paneKey: '', orcaSession: null }), seen: today, restoredAs } }
}

/**
 * Pure: the owners store after a restore, so the reopened lead shows under its coordinator at once,
 * before Orca's lineage lists its new dispatch: by its new pane, and by its Orca session when known.
 */
export function ownRestored(owners: Owners, coordinator: string, keys: (string | null | undefined)[], today = new Date().toISOString().slice(0, 10)): Owners {
  if (coordinator === 'you') return owners
  const next = { ...owners }
  for (const key of keys) if (key) next[key] = { coordinator, leadSession: null, seen: today }
  return next
}
