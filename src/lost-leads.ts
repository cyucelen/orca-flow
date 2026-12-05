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
// The same mail relinks a lead whose process exited some other way (worker-stop, a closed tab) and that
// runs again in a new terminal with no dispatch (`claude --resume`, the sidebar's Resume): when that
// conversation already runs in an Orca terminal, Orca binds a new dispatch to that terminal and types
// the new preamble into it (`delivery: follow_up`); otherwise it reopens it (`reopened`). That is
// Relink (unlinkedCandidates → relinkDecision → relinkLead). The ledger keeps each lead's provider
// conversation and every dispatch it ran under, so a lead is recognised in any terminal.
//
// A lead whose worktree is gone from disk is never offered, whatever the ledger or Orca says: Orca
// refuses Restore (`worker_workspace_gone`), so the row would only dangle. That covers a worktree
// removed from the sidebar, from Orca's own UI or with `orca worktree rm`. A lead whose path is not
// known is still offered. Nothing is written to the ledger for it; it is just left out.
//
// Placement: a lead shows under the coordinator the ledger (LEADS_FILE, written while it was live)
// names, else the one the remembered owners name for its Orca session, else the coordinator whose
// session ran its run, else the coordinator whose folder it ran in.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Attempt, CoordinatorInfo, Lineage, Owners } from './coordinators.ts'
import { writeJsonFile } from './coordinators.ts'
import { leadInWorktree, samePath } from './rank.ts'
import { mapLimit } from './pool.ts'
import type { Capacity, LostLead, RestoreOutcome, Unlinked, WorkspaceRow } from './protocol.ts'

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

/** A provider conversation: Claude's session id, Codex's thread id; the same in every terminal it runs in. */
export type Conversation = { agent: string; id: string }

/**
 * One lead as it was last seen live. `restoredAs`: the dispatch it continued as (Restore, Relink, or a
 * follow-up seen live); src/umbrella.ts currentDispatch follows that chain.
 * `dismissedAt`: the day the user dismissed it from the sidebar without restoring it (never offered again,
 * never relinked on its own).
 */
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
  /** Its worktree's branch, when it had one. */
  branch?: string | null
  paneKey: string
  orcaSession: string | null
  seen: string
  restoredAs?: string
  dismissedAt?: string
  /** Its provider conversation, recorded while it was live and linked. */
  conversation?: Conversation
  /** Every dispatch this conversation ran under, oldest first (this entry's included). */
  links?: string[]
  /**
   * A relink mailed to this dispatch whose result Orca left unclear (relinkLead `unconfirmed`): the
   * sidebar does not mail it again on its own while the lead runs in that pane (null: any pane). Kept
   * here so a restart does not resend it; it goes when the conversation continues under a new dispatch
   * (linkLedger), when the lead is seen linked (rememberLeads, clearUnconfirmed), or after a confirmed relink.
   */
  relinkUnconfirmed?: RelinkUnconfirmed
}
/** See LeadRecord.relinkUnconfirmed: when (ISO time), in which pane, and what Orca answered. */
export type RelinkUnconfirmed = { at: string; paneKey: string | null; error: string }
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

/**
 * A lead: started by its run's coordinator (no parent task: a worker's own helpers have one, even
 * kept open) and kept open (how coordinators start leads) or told so at spawn. A dispatch the ledger
 * already follows (restoredAs) counts too: a relinked lead's follow-up is not kept open at first.
 */
const isLead = (attempt: Attempt, role: string | undefined) => !attempt.parentTask && (attempt.keptOpen || role === 'lead')

/** The dispatch a lead runs under now: `id` followed along the ledger's restoredAs chain (as src/umbrella.ts reads it). */
export function currentDispatch(id: string, ledger: LeadLedger): string {
  const seen = new Set<string>()
  let at = id
  while (ledger[at]?.restoredAs && !seen.has(at)) { seen.add(at); at = ledger[at].restoredAs! }
  return at
}

/** What names a conversation: its provider id, else its Orca session, else its pane. */
export type ConversationProbe = { conversation?: Conversation | null; orcaSession?: string | null; paneKey?: string | null }

/**
 * Pure: whether a ledger entry is this conversation. The strongest name both know decides: the
 * provider id when both have one, else the Orca session, else the pane.
 */
export function sameConversation(entry: ConversationProbe, probe: ConversationProbe): boolean {
  if (entry.conversation && probe.conversation) return entry.conversation.agent === probe.conversation.agent && entry.conversation.id === probe.conversation.id
  if (entry.orcaSession && probe.orcaSession) return entry.orcaSession === probe.orcaSession
  return Boolean(entry.paneKey && probe.paneKey && entry.paneKey === probe.paneKey)
}

const uniq = (ids: string[]) => [...new Set(ids)]

/**
 * Pure: the ledger after dispatch `from` continued as `to.dispatchId` (Restore, Relink, or a
 * follow-up seen live): `from` gets restoredAs, every entry of the conversation gets the longer
 * history in `links`, and with more than a dispatch id `to` is recorded as its own entry.
 */
export function linkLedger(ledger: LeadLedger, from: string, to: Partial<LeadRecord> & { dispatchId: string }, today = new Date().toISOString().slice(0, 10)): LeadLedger {
  const old = ledger[from]
  // `to` already continues `from`'s chain the other way round: linking would make a loop.
  if (!old || from === to.dispatchId || currentDispatch(to.dispatchId, ledger) === from) return ledger
  const links = uniq([...(old.links ?? [from]), ...(ledger[to.dispatchId]?.links ?? []), to.dispatchId])
  // A new dispatch: an unclear relink of the old one no longer holds anything back.
  const { relinkUnconfirmed: _u, ...kept } = old
  const next: LeadLedger = { ...ledger, [from]: { ...kept, seen: today, restoredAs: to.dispatchId, links } }
  if (Object.keys(to).length > 1 || ledger[to.dispatchId]) {
    // The continuation is a lead brought back: it never inherits the old entry's dismissal or an unclear relink.
    const { restoredAs: _r, dismissedAt: _d, relinkUnconfirmed: _x, ...base } = { ...old, ...ledger[to.dispatchId], ...to }
    next[to.dispatchId] = { ...base, seen: today, links }
  }
  for (const id of links) if (next[id] && JSON.stringify(next[id].links) !== JSON.stringify(links)) next[id] = { ...next[id], links }
  return next
}

/**
 * Pure: the ledger after these rows, or null when nothing changed (so it is written only on
 * change). Every open lead with a coordinator and a known dispatch is recorded, with its provider
 * conversation (`conversationOf`) when known; a new dispatch of a conversation the ledger knows
 * continues its previous one (linkLedger). Entries for leads not seen for FORGET_AFTER_DAYS go, and
 * so does an entry recorded for a worker's helper before leads were told apart by their parent task.
 * Dismissing or restoring a lead stamps `seen` with that day, so its entry outlives LOST_WINDOW_DAYS
 * and a pruned entry cannot bring a dismissed lead back. A lead seen here is linked (its pane has its
 * dispatch), so an unclear relink mark on its entry (relinkUnconfirmed) is not carried over.
 */
export function rememberLeads(rows: WorkspaceRow[], lineage: Pick<Lineage, 'attemptOf' | 'paneOf' | 'runs'>, ledger: LeadLedger, today = new Date().toISOString().slice(0, 10), conversationOf: (a: WorkspaceRow['agents'][number]) => Conversation | null = () => null): LeadLedger | null {
  const cutoff = new Date(Date.parse(today) - FORGET_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10)
  let next: LeadLedger = {}
  for (const [id, entry] of Object.entries(ledger)) if (entry && entry.seen >= cutoff) next[id] = entry
  let changed = Object.keys(next).length !== Object.keys(ledger).length
  for (const row of rows) for (const a of row.agents) {
    const attempt = lineage.attemptOf?.get(a.paneKey)
    if (!attempt || a.coordinator === 'you' || a.live === false) continue
    const id = attempt.dispatchId
    const conversation = conversationOf(a) ?? next[id]?.conversation ?? null
    const probe = { conversation, orcaSession: a.orcaSession, paneKey: a.paneKey }
    // A dispatch the ledger already follows, or a new one of a recorded lead's conversation (a follow-up, not kept open at first), is the lead's.
    const chained = Object.values(next).some((e) => e.restoredAs === id || (e.dispatchId !== id && !e.restoredAs && sameConversation(e, probe)))
    if (!chained && !isLead(attempt, a.summary?.role)) {
      if (attempt.parentTask && next[id] && !next[id].restoredAs) { delete next[id]; changed = true }
      continue
    }
    // Continued already (Restore or Relink wrote it before Orca's lineage caught up): nothing to record.
    if (next[id]?.restoredAs) continue
    let old = next[id]
    // The same conversation under a newer dispatch: whatever it last ran under continues as this one.
    for (const prev of Object.values(next)) {
      if (prev.dispatchId === id || prev.restoredAs || !sameConversation(prev, probe)) continue
      next = linkLedger(next, prev.dispatchId, { dispatchId: id }, today)
      changed = true
    }
    old = next[id]
    const before = Object.values(next).find((e) => e.restoredAs === id)
    const links = old?.links ?? before?.links
    const handle = lineage.runs?.find((r) => r.id === attempt.runId)?.terminal ?? null
    const entry: LeadRecord = {
      dispatchId: id, runId: attempt.runId, taskId: attempt.taskId, coordinator: a.coordinator,
      coordinatorHandle: handle, coordinatorPane: (handle && lineage.paneOf.get(handle)) ?? old?.coordinatorPane ?? before?.coordinatorPane ?? null,
      title: a.title, agentType: a.agentType, path: row.path, ...((row.branch ?? old?.branch) ? { branch: row.branch ?? old?.branch } : {}), paneKey: a.paneKey, orcaSession: a.orcaSession, seen: today,
      ...(old?.restoredAs ? { restoredAs: old.restoredAs } : {}),
      ...(old?.dismissedAt ? { dismissedAt: old.dismissedAt } : {}),
      ...(conversation ? { conversation } : {}),
      ...(links ? { links } : {})
    }
    if (old && JSON.stringify(old) === JSON.stringify(entry)) continue
    next[id] = entry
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
  projection?: { stage?: { detail?: string } | null; parent?: { taskId?: string } | null } | null
}
/** The fields of a `worker-show --full` result this reads. */
export type ShownWorker = {
  dispatch?: { id?: string; runId?: string; taskId?: string; followUpOf?: string | null; assigneePaneKey?: string | null; assignee_pane_key?: string | null; assigneeHandle?: string | null; lastFailure?: string | null; status?: string; creatorDispatchId?: string | null } | null
  worker?: { state?: string; stage?: string; lastError?: string | null; updatedAt?: string; worktreeId?: string; agentTerminalHandle?: string | null; startOptions?: { agent?: string | null } | null } | null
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

/** How a lead was lost: Orca's restart, a worker-stop, or its terminal closed (or its process exited). */
export type LostCause = 'restart' | 'stopped' | 'closed'

/**
 * Pure: how this worker's lead was lost, within the window, or null. Orca's restart recovery as
 * lostInRestart says; or stopped (worker-stop) or its process exited (a closed tab), for a lead its
 * run's coordinator started (no creator dispatch: a worker's helper has one). Abandoned by hand is
 * a decision, not a loss: never offered.
 */
export function lostCause(shown: ShownWorker, now = Date.now(), windowDays = LOST_WINDOW_DAYS): LostCause | null {
  if (lostInRestart(shown, now, windowDays)) return 'restart'
  const w = shown.worker
  const at = Date.parse(w?.updatedAt ?? '')
  if (!Number.isFinite(at) || now - at > windowDays * 86_400_000 || shown.dispatch?.creatorDispatchId) return null
  if (w?.state === 'stopped') return 'stopped'
  if (w?.state === 'failed' && w.stage === 'process_exited') return 'closed'
  return null
}

/**
 * Pure: the retained workers that may be leads stopped or closed (not in a restart): kept open by
 * their run's coordinator (no parent task) or recorded in the ledger, and stopped or exited.
 */
export function stoppedCandidates(rows: ListedWorker[], ledger: LeadLedger): ListedWorker[] {
  return rows.filter((w) => typeof w.dispatchId === 'string' && (w.workerState === 'stopped' || (w.workerState === 'failed' && w.projection?.stage?.detail === 'process_exited'))
    && ((w.resource?.retainedReason === 'user_requested' && !w.projection?.parent?.taskId) || Boolean(ledger[w.dispatchId])))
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

/**
 * A lost lead as the sidebar shows it (Snapshot.lostLeads): `branch`, from the ledger; `resumable`,
 * its provider conversation is known (the ledger recorded it while it was live), so Restore continues
 * that conversation, while without it Orca may start a fresh lead; `checking`, a lead the sidebar showed
 * before Orca restarted whose record Orca has not listed yet (provisionalLeads): shown, not restorable yet.
 */
export type LostLeadRow = LostLead & { branch?: string | null; resumable?: boolean; checking?: boolean }

/** A lost lead before placement: what Orca says, plus the title and Orca session found for it; `runHandle` is its run's coordinator terminal as run-list named it. */
export type FoundLead = Omit<LostLeadRow, 'coordinator' | 'sender' | 'repo' | 'resumable'> & { paneKey: string | null; orcaSession: string | null; conversation?: Conversation | null; runHandle?: string | null }

type Run = (args: string[], options?: { timeoutMs?: number }) => Promise<any>

/** Dispatches read once and found to be no lost lead, for the worker's life: they only age. */
const lostChecked = new Map<string, false>()
/** A follow-up never changes what it continues: looked up once per dispatch, for the worker's life. */
const followUpCache = new Map<string, string | null>()
/** Pages of retained workers read per run; lost leads are retained, so this covers far more than a busy run holds. */
const MAX_PAGES = 5
/** worker-show calls per scan to find follow-ups; the cache makes later scans cheap. */
const MAX_SHOWS = 40
/**
 * Runs the scan reads at once. It starts only after the first lineage pass (src/worker.ts), alongside the snapshot's
 * own reads, so it stays small: the CLI calls in flight stay about where they were with a serial scan.
 */
export const LOST_SCAN_CONCURRENCY = 2

/** "Codex ready", "claude": nothing a person would recognise the lead by. */
export const genericTitle = (title: string | null | undefined, agent: string | null) =>
  !title?.trim() || /^(claude|codex|cursor|gemini|opencode|grok|agent)( ready)?$/i.test(title.trim()) || title.trim().toLowerCase() === agent?.toLowerCase()

/**
 * Reads Orca for lost leads: every recent run's retained workers and the ledger's leads in it, each
 * candidate's full record (lostCause: lost in a restart, stopped or closed, within the window), and
 * the run's newer workers in the candidate's workspace, to leave out a lead some follow-up already
 * continued (Restore, Relink, or its coordinator mailing it), and its tasks, to mark one whose task
 * moved on (movedOn: no Restore for it, only the user's Reattach). Titles: the ledger's, else the recovery file's, else the task's.
 * A lead whose worktree path no longer exists (`exists`) is left out: it cannot be restored.
 */
export async function findLostLeads(run: Run, ledger: LeadLedger, recovered: Map<string, RecoveredLead> = new Map(), now = Date.now(), seen?: { runs: string[] }, exists: (path: string) => boolean = existsSync): Promise<FoundLead[]> {
  const runs: { id: string; coordinator_handle?: string | null }[] = (await run(['orchestration', 'run-list', '--limit', '30', '--full']))?.runs ?? []
  // What this scan saw: the worker treats it as settled only when the runs it expects are listed (lostScanSettled).
  if (seen) seen.runs = runs.map((r) => r?.id).filter((id): id is string => typeof id === 'string')
  let shows = 0
  const show = async (id: string): Promise<ShownWorker | null> => (await run(['orchestration', 'worker-show', '--dispatch', id, '--full']).catch(() => null)) as ShownWorker | null
  // Each run's reads stay in order; LOST_SCAN_CONCURRENCY runs are read at once, and their leads are listed in run-list order.
  const perRun = await mapLimit(runs, LOST_SCAN_CONCURRENCY, async (r): Promise<FoundLead[]> => {
    const found: FoundLead[] = []
    if (!r?.id || r.id === 'run_legacy_local') return found
    const retained: ListedWorker[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = await run(['orchestration', 'worker-list', '--run', r.id, '--terminal-state', 'retained', '--full', '--limit', '100', ...(cursor ? ['--cursor', cursor] : [])]).catch(() => null)
      retained.push(...(listed?.workers ?? []))
      cursor = listed?.page?.hasMore ? listed.page.nextCursor : undefined
      if (!cursor) break
    }
    // The ledger's leads of this run that nothing continued: a closed lead's terminal is released, so it is not retained.
    const since = new Date(now - LOST_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10)
    const kept = Object.values(ledger).filter((e) => e.runId === r.id && !e.restoredAs && !e.dismissedAt && e.seen >= since && !retained.some((w) => w.dispatchId === e.dispatchId))
      .map((e): ListedWorker => ({ dispatchId: e.dispatchId, taskId: e.taskId, runId: r.id, resource: { worktreeId: e.path ? `ledger::${e.path}` : undefined } }))
    const candidates = [...new Map([...restartCandidates(retained, ledger), ...stoppedCandidates(retained, ledger), ...kept].map((w) => [w.dispatchId!, w])).values()]
    if (!candidates.length) return found
    const shown = new Map<string, ShownWorker>()
    const causes = new Map<string, LostCause>()
    for (const c of candidates) {
      if (lostChecked.get(c.dispatchId!) === false) continue
      const s = await show(c.dispatchId!)
      const cause = s ? lostCause(s, now) : null
      // A worker's helper, or a lead that reported done, never becomes a lost lead: not asked again.
      if (s && !cause && (s.dispatch?.creatorDispatchId || s.worker?.state === 'succeeded')) lostChecked.set(c.dispatchId!, false)
      if (s && cause) { shown.set(c.dispatchId!, s); causes.set(c.dispatchId!, cause) }
    }
    if (!shown.size) return found
    // A follow-up is newer than the restart: on the newest page, in a lost lead's workspace, and
    // started by a later Orca runtime than the one that started the lead (`endpointId`).
    const newest: ListedWorker[] = (await run(['orchestration', 'worker-list', '--run', r.id, '--full', '--limit', '100']).catch(() => null))?.workers ?? []
    // A restart's follow-up comes from a later runtime; a stopped or closed lead's from any.
    const lostIn = candidates.filter((c) => shown.has(c.dispatchId!)).map((c) => {
      const s = shown.get(c.dispatchId!)!
      return { workspace: s.worker?.worktreeId ?? c.resource?.worktreeId, runtime: causes.get(c.dispatchId!) === 'restart' ? c.resource?.endpointId : undefined, any: causes.get(c.dispatchId!) !== 'restart' }
    })
    const followUpOf = new Map<string, string | null | undefined>()
    for (const w of newest) {
      const id = w.dispatchId
      const later = (l: { workspace?: string; runtime?: string; any?: boolean }) => l.workspace === w.resource?.worktreeId && (l.any || !l.runtime || !w.resource?.endpointId || l.runtime !== w.resource.endpointId)
      if (!id || shown.has(id) || !lostIn.some(later)) continue
      if (!followUpCache.has(id) && shows < MAX_SHOWS) {
        shows++
        const s = await show(id)
        if (s) followUpCache.set(id, s.dispatch?.followUpOf ?? null)
      }
      if (followUpCache.has(id)) followUpOf.set(id, followUpCache.get(id))
    }
    const continued = continuedDispatches(followUpOf)
    const lost = [...shown].filter(([id]) => !continued.has(id) && !ledger[id]?.restoredAs && !ledger[id]?.dismissedAt)
    if (!lost.length) return found
    const tasks: { id?: string; title?: string; status?: string; dispatchId?: string | null }[] = (await run(['orchestration', 'task-list', '--run', r.id]).catch(() => null))?.tasks ?? []
    for (const [id, s] of lost) {
      // Its worktree was removed (here, in Orca, or by `orca worktree rm`): Restore could never work, so it is not offered.
      if (worktreeGone(s.worker?.worktreeId?.split('::')[1] ?? ledger[id]?.path ?? null, exists)) continue
      const t = tasks.find((t) => t.id === s.dispatch?.taskId)
      // Its task moved on (retried, settled by someone else): shown for the user's Reattach, never offered for Restore.
      const latestOfTask = s.dispatch?.taskId ? (await run(['orchestration', 'dispatch-show', '--task', s.dispatch.taskId, '--full']).catch(() => null))?.dispatch?.id ?? null : null
      const moved = movedOn(t?.id ? { ...t, id: t.id } : null, id, { stage: s.worker?.stage ?? null, latestOfTask })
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
        paneKey: pane, orcaSession: kept?.orcaSession ?? saved?.orcaSession ?? null, cause: causes.get(id) ?? 'restart', ...(moved ? { movedOn: moved } : {}),
        ...(kept?.conversation ? { conversation: kept.conversation } : {}), ...(kept?.branch ? { branch: kept.branch } : {}), runHandle: r.coordinator_handle ?? null
      })
    }
    return found
  })
  return perRun.flat()
}

/** A known worktree path that is no longer on disk. An unknown (null) path is not gone: the lead is still offered. */
export const worktreeGone = (path: string | null | undefined, exists: (path: string) => boolean = existsSync): boolean => !!path && !exists(path)

/**
 * The ledger's leads that ran in the worktree at `path` and are still offered: the live leads that just
 * lost their worktree when it was removed, which Orca's own record of them (worker failed, terminal closed)
 * would otherwise bring back as an "Asleep" row. Dismissing them (markDismissed) keeps them away. An entry
 * already continued (restoredAs) is left as it is: its continuation is the one that ran there.
 */
export const leadsOfPath = (ledger: LeadLedger, path: string | null | undefined): LeadRecord[] =>
  path ? Object.values(ledger).filter((e) => samePath(e.path, path) && !e.dismissedAt && !e.restoredAs) : []

/**
 * Pure: every lead that ran in worktree `wt` and is still offered: the lost ones (matched by path or
 * Orca's worktree id, see leadInWorktree) and the ledger's leads at its path, a lead whose worktreeId
 * is '' included. Each once. These are what a removal dismisses, and what a failed one tells.
 */
export function leadsOfWorktree(lost: LostLead[], ledger: LeadLedger, wt: { id: string; path?: string | null }): (LostLead | LeadRecord)[] {
  const here = lost.filter((l) => !ledger[l.dispatchId]?.dismissedAt && leadInWorktree(l, wt))
  return [...here, ...leadsOfPath(ledger, wt.path).filter((e) => !here.some((l) => l.dispatchId === e.dispatchId))]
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

/**
 * Pure: the lost leads as the sidebar shows them: placed, with the terminal each Restore sends from,
 * and whether its conversation is known (`resumable`). The run's coordinator terminal comes from the
 * lineage, else from the scan's own run list (`runHandle`): the lineage may not have loaded yet at
 * startup, and placement must not wait for it. A `checking` lead has no sender: it is not restorable
 * until Orca lists it.
 */
export function placeAll(found: FoundLead[], ctx: { ledger: LeadLedger; owners: Owners; coordinators: Pick<CoordinatorInfo, 'key' | 'dir' | 'sessions'>[]; runs: { id: string; terminal: string | null }[]; live: Map<string, string> }): LostLeadRow[] {
  return found.map((f) => {
    const runHandle = ctx.runs.find((r) => r.id === f.runId)?.terminal ?? f.runHandle ?? null
    const coordinator = placeLostLead(f, { ...ctx, runHandle })
    const { paneKey: _pane, orcaSession: _session, conversation, runHandle: _handle, ...lead } = f
    // The coordinator whose own folder it ran in: no worktree, so nothing to remove.
    const folder = ctx.coordinators.find((c) => f.path && (samePath(f.path, c.dir) || f.path.startsWith(`${c.dir.replace(/\/+$/, '')}/`)))?.key
    return { ...lead, coordinator, repo: repoOf(f.path, coordinator), resumable: Boolean(conversation ?? ctx.ledger[f.dispatchId]?.conversation), sender: f.checking ? null : senderFor({ ...f, coordinator }, { ...ctx, runHandle }), ...(folder ? { folder } : {}) }
  }).sort((a, b) => a.lostAt - b.lostAt || a.dispatchId.localeCompare(b.dispatchId))
}

// ---------- across an Orca restart ----------

/**
 * The leads the sidebar last showed once Orca's inventory had settled: the live leads (by dispatch)
 * and the lost ones. Read at startup, while Orca's run and worker lists still answer late, empty or
 * partially, so a lead that was on screen before the restart does not vanish meanwhile.
 */
export const SHOWN_FILE = join(homedir(), '.orca-flow', 'leads-shown.json')
export type ShownLeads = { live: string[]; lost: string[] }

export function readShown(path = SHOWN_FILE): ShownLeads {
  const d = readJson<Partial<ShownLeads>>(path)
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  return { live: ids(d?.live), lost: ids(d?.lost) }
}

/** Writes the shown leads when they changed; returns whether it wrote. */
export function writeShown(shown: ShownLeads, path = SHOWN_FILE): boolean {
  const next = { live: [...new Set(shown.live)].sort(), lost: [...new Set(shown.lost)].sort() }
  const before = readShown(path)
  if (JSON.stringify(before) === JSON.stringify(next) && existsSync(path)) return false
  writeJsonFile(path, next)
  return true
}

/** A live agent as the restart checks see it: its dispatch (lineage), Orca session and pane. */
export type LiveAgent = { dispatch: string | null; orcaSession: string | null; paneKey: string; conversation?: Conversation | null }

/** Pure: whether a ledger entry's conversation runs now in one of `live` (by its current dispatch, else by conversation, Orca session or pane). */
export function runsNow(entry: LeadRecord, live: LiveAgent[], ledger: LeadLedger): boolean {
  const current = currentDispatch(entry.dispatchId, ledger)
  return live.some((a) => (a.dispatch && (a.dispatch === entry.dispatchId || a.dispatch === current)) || sameConversation(entry, { conversation: a.conversation ?? null, orcaSession: a.orcaSession, paneKey: a.paneKey }))
}

/**
 * Pure: the leads to show as `checking` while Orca's inventory settles after a start: every lead the
 * sidebar showed last time (`shown`, live or lost) that the ledger still follows (not continued,
 * not dismissed), does not run now and is not among the leads the scan found, in a run the scan has not
 * listed yet (`listedRuns`). Each is placed by its ledger entry, so it shows under the coordinator it was
 * under before.
 */
export function provisionalLeads(shown: ShownLeads, ledger: LeadLedger, live: LiveAgent[], found: Set<string>, listedRuns: string[] = []): FoundLead[] {
  const out: FoundLead[] = []
  for (const id of new Set([...shown.live, ...shown.lost])) {
    const e = ledger[id]
    // A lead of a run the scan has listed has its answer: lost (in `found`) or not (finished, continued).
    if (!e || e.restoredAs || e.dismissedAt || found.has(id) || listedRuns.includes(e.runId) || runsNow(e, live, ledger)) continue
    out.push({
      dispatchId: id, runId: e.runId, taskId: e.taskId, title: e.title || e.agentType || 'Lead', agentType: e.agentType, worktreeId: e.path ? `ledger::${e.path}` : '',
      path: e.path, lostAt: Date.parse(e.seen) || 0, paneKey: e.paneKey || null, orcaSession: e.orcaSession, cause: 'restart', checking: true,
      ...(e.conversation ? { conversation: e.conversation } : {}), ...(e.branch ? { branch: e.branch } : {}), runHandle: e.coordinatorHandle
    })
  }
  return out
}

/**
 * Pure: whether the last lost-lead scan saw Orca's settled inventory: it ran, and its run list holds
 * the run of every lead still waiting to be confirmed (`expected`). After `maxWaitMs` from the first
 * snapshot it counts as settled anyway: a run Orca no longer lists is gone, not late.
 */
export function lostScanSettled(scan: { at: number; runs: string[] } | null, expected: string[], startedAt: number, now: number, maxWaitMs: number): boolean {
  if (now - startedAt >= maxWaitMs) return Boolean(scan)
  if (!scan) return false
  return scan.runs.length > 0 ? expected.every((r) => scan.runs.includes(r)) : expected.length === 0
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
function sendError(e: Error & { code?: string }, lead: Pick<LostLead, 'coordinator' | 'runId'>, coordinatorName: string): Pick<RestoreOutcome, 'code' | 'error' | 'coordinator'> {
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
  const restart = (lead.cause ?? 'restart') === 'restart'
  let receipt: any
  try {
    receipt = await run(['orchestration', 'send', '--from', from, '--to', `dispatch:${lead.dispatchId}`, '--type', 'dispatch', '--subject', restart ? RESTORE_SUBJECT : REOPEN_SUBJECT, '--body', restart ? RESTORE_BODY : REOPEN_BODY], { timeoutMs: 120_000 })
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
    await run(['orchestration', 'task-update', '--from', from, '--id', lead.taskId, '--status', 'failed', '--result', `Continued as ${restored.taskId} (dispatch ${restored.dispatchId}) after ${restart ? 'Orca restarted' : lead.cause === 'stopped' ? 'it was stopped' : 'its terminal was closed'}.`])
  } catch (e) { warnings.push(`Its old task ${lead.taskId} still says ready: ${(e as Error).message}`) }
  if (restored.delivery === 'started_fresh') return { dispatchId: lead.dispatchId, ok: false, code: 'fresh', restored, warnings, error: `Orca could not reopen its conversation: it started a fresh ${lead.agentType ?? 'agent'} lead with the restart note and a summary of the earlier work.` }
  return { dispatchId: lead.dispatchId, ok: true, restored, ...(warnings.length ? { warnings } : {}) }
}

/** The ledger's entry for a lead, or a bare one when it was never seen live. */
const entryOf = (ledger: LeadLedger, lead: Pick<LostLead, 'dispatchId' | 'runId' | 'taskId' | 'coordinator' | 'title' | 'agentType' | 'path'>): LeadRecord =>
  ledger[lead.dispatchId] ?? { dispatchId: lead.dispatchId, runId: lead.runId, taskId: lead.taskId, coordinator: lead.coordinator, coordinatorHandle: null, coordinatorPane: null, title: lead.title, agentType: lead.agentType, path: lead.path, paneKey: '', orcaSession: null, seen: '' }

/** Pure: the ledger after a restore: the old entry points at its follow-up (and the history grows), so it is never offered again. */
export function markRestored(ledger: LeadLedger, lead: LostLead, restoredAs: string, today = new Date().toISOString().slice(0, 10)): LeadLedger {
  return linkLedger({ ...ledger, [lead.dispatchId]: entryOf(ledger, lead) }, lead.dispatchId, { dispatchId: restoredAs }, today)
}

/**
 * Pure: the ledger after the user dismissed these lost leads: each entry says so, so the lead is not
 * offered again (findLostLeads, lostLeadsOf), across reloads and worker restarts.
 */
export function markDismissed(ledger: LeadLedger, leads: Pick<LostLead, 'dispatchId' | 'runId' | 'taskId' | 'coordinator' | 'title' | 'agentType' | 'path'>[], today = new Date().toISOString().slice(0, 10)): LeadLedger {
  const next = { ...ledger }
  for (const lead of leads) next[lead.dispatchId] = { ...entryOf(ledger, lead), seen: today, dismissedAt: today }
  return next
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

// ---------- relink: a lead that runs again without its dispatch ----------
//
// An Orca dispatch is bound to one terminal process. Any exit (worker-stop, a closed tab, an Orca
// restart) fences it for good, and every resume starts the conversation in a new terminal with no
// dispatch: there `orca orchestration ask` fails with `dispatch_inactive`. Mail from the run's
// coordinator to the dead dispatch binds a new one to the terminal the conversation runs in
// (`follow_up`), with the new preamble typed into it. The sidebar does that once the lead is idle.
// A dispatch still bound to the lead's pane is a link even when its terminal handle is gone (linkState),
// and a mail whose receipt names no new dispatch is never sent again on its own (`unconfirmed`).

/** A live agent the sidebar may match to a lead: its pane and terminal, what names its conversation, and whether its turn is over. */
export type LiveProbe = { paneKey: string; terminal: string | null; orcaSession: string | null; agentType: string | null; conversation: Conversation | null; state: string; coordinator: string; title: string }

/** A live agent that is a recorded lead with no dispatch bound to its pane: `entry` is the ledger's entry for its current dispatch. */
export type UnlinkedCandidate = { agent: LiveProbe; entry: LeadRecord; key: string }

/** The key one conversation's relink attempts are kept under (at most one in flight per conversation). */
export const conversationKey = (p: ConversationProbe): string =>
  p.conversation ? `${p.conversation.agent}:${p.conversation.id}` : p.orcaSession ? `session:${p.orcaSession}` : `pane:${p.paneKey ?? ''}`

/**
 * Pure: the ledger entry of the dispatch a conversation last ran under: its entries (sameConversation)
 * followed along restoredAs; the most recently seen when they part. Null: not a recorded lead.
 */
export function ledgerEntryOf(probe: ConversationProbe, ledger: LeadLedger): LeadRecord | null {
  const matched = Object.values(ledger).filter((e) => sameConversation(e, probe))
  const current = uniq(matched.map((e) => currentDispatch(e.dispatchId, ledger))).map((id) => ledger[id]).filter((e): e is LeadRecord => Boolean(e))
  return current.sort((a, b) => b.seen.localeCompare(a.seen) || (b.links?.length ?? 0) - (a.links?.length ?? 0))[0] ?? null
}

/**
 * Pure: the live agents that are recorded leads (sameConversation with a ledger entry) and have no
 * dispatch bound to their pane in Orca's lineage (`attemptOf`): each with the ledger entry of the
 * dispatch it last ran under (followed along restoredAs). A pane with any dispatch is linked; a lead
 * the user dismissed is left alone.
 */
export function unlinkedCandidates(agents: LiveProbe[], ledger: LeadLedger, attemptOf: Map<string, unknown> | undefined): UnlinkedCandidate[] {
  const out: UnlinkedCandidate[] = []
  for (const agent of agents) {
    if (!agent.terminal || attemptOf?.has(agent.paneKey)) continue
    const entry = ledgerEntryOf(agent, ledger)
    // Dismissed by the user: never marked or relinked on its own (Resume on its row still brings it back, by hand).
    if (entry && !entry.dismissedAt) out.push({ agent, entry, key: conversationKey({ ...agent, conversation: agent.conversation ?? entry.conversation }) })
  }
  return out
}

/** What `worker-show --full` says about a dispatch, as Relink reads it. */
export type DispatchFact = { state: string | null; stage: string | null; status: string | null; assignee: string | null; taskId: string | null; runId: string | null; lastError: string | null; followUpOf?: string | null; creator?: string | null
  /** The pane it is bound to (`assigneePaneKey`, `tabId:leafId` as the agents' paneKey): it outlives its terminal handle when Orca reopens that pane. */
  pane?: string | null
  /** The latest dispatch of its task (`dispatch-show --task`): another id means the task moved on. */
  latestOfTask?: string | null }

export const factOf = (s: ShownWorker | null | undefined): DispatchFact | null => s?.dispatch || s?.worker ? {
  state: s.worker?.state ?? null, stage: s.worker?.stage ?? null, status: s.dispatch?.status ?? null,
  assignee: s.dispatch?.assigneeHandle ?? s.worker?.agentTerminalHandle ?? null, pane: s.dispatch?.assigneePaneKey ?? s.dispatch?.assignee_pane_key ?? null, taskId: s.dispatch?.taskId ?? null, runId: s.dispatch?.runId ?? null,
  lastError: s.worker?.lastError ?? s.dispatch?.lastFailure ?? null, followUpOf: s.dispatch?.followUpOf ?? null, creator: s.dispatch?.creatorDispatchId ?? null
} : null

/** Worker states after which a dispatch is fenced for good: its process exited or it was ended. */
const ENDED = new Set(['stopped', 'failed', 'abandoned', 'cancelled', 'canceled'])
const EXITED = new Set(['process_exited', 'process_stopped', 'terminal_missing'])

/**
 * Pure: what a dispatch is to the conversation running in `terminal` (in `pane`): `linked` (bound to
 * that terminal, or, when the terminal it names is gone, to that pane: Orca reopened the pane under a
 * new handle and still delivers the dispatch's mail there), `dead` (ended, its process exited, or bound
 * to a terminal that is gone in another pane), `elsewhere` (live in another terminal: the same
 * conversation runs twice), or null (not read yet).
 */
export function linkState(fact: DispatchFact | null | undefined, terminal: string, live: { has: (handle: string) => boolean }, pane: string | null = null): 'linked' | 'dead' | 'elsewhere' | null {
  if (!fact) return null
  if (ENDED.has(fact.state ?? '') || fact.status === 'failed' || EXITED.has(fact.stage ?? '')) return 'dead'
  if (fact.assignee === terminal) return 'linked'
  if (fact.assignee && live.has(fact.assignee)) return 'elsewhere'
  return pane && fact.pane === pane ? 'linked' : 'dead'
}

/** The fields of a `task-list` row Relink reads (the concise listing says `dispatchId`, the full one `dispatch_id`). */
export type TaskFact = { id: string; status?: string; dispatchId?: string | null; dispatch_id?: string | null }
/** How a task moved on: `short` for the row ("task retried"), `detail` for a sentence, `newer` the dispatch it was retried as. */
export type MovedOn = { why: 'settled' | 'retried'; short: string; detail: string; newer?: string; status?: string }
const SETTLED_TASK = new Set(['completed', 'succeeded', 'failed', 'cancelled', 'canceled'])

/**
 * Pure, and the one place this is decided: whether a dead dispatch's task moved on without it, so
 * the sidebar leaves the lead to its coordinator instead of relinking or restoring it. Orca never
 * refuses mail to a dead dispatch, even then: it starts a second agent under a new task, so this
 * check is ours, before mailing. Moved on: the task has a newer dispatch (its `dispatch_id`, or the
 * latest dispatch `dispatch-show --task` returns: a retry or a follow-up), or it settled (completed,
 * failed; the dead dispatch's own stage `settled` says its worker_done settled it). Safe: the task
 * blocked (after worker-stop) or ready (after a closed tab), with the dead dispatch still its latest.
 * Both moved-on cases mean no relink for now: the coordinator decides.
 */
export function movedOn(task: TaskFact | null | undefined, dispatchId: string, dead: Pick<DispatchFact, 'stage' | 'latestOfTask'> | null = null): MovedOn | null {
  const retried = (id: string): MovedOn => ({ why: 'retried', short: 'task retried', detail: `its task was retried under another agent (${id})`, newer: id })
  const newer = task?.dispatchId ?? task?.dispatch_id ?? null
  if (newer && newer !== dispatchId) return retried(newer)
  if (dead?.latestOfTask && dead.latestOfTask !== dispatchId) return retried(dead.latestOfTask)
  const status = task && SETTLED_TASK.has(task.status ?? '') ? (task.status === 'succeeded' ? 'completed' : task.status === 'canceled' ? 'cancelled' : task.status!) : dead?.stage === 'settled' ? 'completed' : null
  return status ? { why: 'settled', short: `task ${status}`, detail: `its task was ${status}`, status } : null
}

/** Why an unlinked lead is not relinked now. */
export type UnlinkedReason = Unlinked['reason']

/**
 * One conversation's relink attempts: one in flight at most; after a failure, a wait that grows. Code
 * `unconfirmed` (Orca took the mail but no link could be confirmed) never waits it out: it holds for
 * the dispatch and pane it names (`dispatchId`, `paneKey`), as the ledger's relinkUnconfirmed does.
 */
export type RelinkMemory = { inFlight?: boolean; failures: number; at: number; sender: string | null; code: string; error: string; dispatchId?: string; paneKey?: string | null }

/** The wait after `n` failed relinks in a row: 1, 5, 25 minutes, then 2 hours. */
export const relinkBackoffMs = (n: number) => Math.min(2 * 3_600_000, 60_000 * 5 ** Math.max(0, n - 1))

/**
 * Pure: relink now, or why not. Never one that runs nowhere (Resume and Restore reopen those), one
 * whose task moved on (its coordinator decides), one live in another terminal, or one whose
 * coordinator has no live session. One attempt at a time; after a failure the same sender waits
 * (relinkBackoffMs), a new sender may try at once. After an unclear result (`unconfirmed`: the mail
 * may have reached the lead) never again on its own, whatever the time or sender. Only when the lead
 * is idle: done, not mid-turn, no question or permission prompt open.
 */
export function relinkDecision(input: { running: boolean; idle: boolean; link: 'dead' | 'elsewhere'; movedOn: MovedOn | null; sender: string | null; memory?: RelinkMemory | null }, now = Date.now()): { relink: true } | { relink: false; reason: UnlinkedReason } {
  const m = input.memory
  if (!input.running) return { relink: false, reason: 'not_running' }
  if (input.movedOn) return { relink: false, reason: 'moved_on' }
  if (input.link === 'elsewhere') return { relink: false, reason: 'elsewhere' }
  if (m?.code === 'unconfirmed' && !m.inFlight) return { relink: false, reason: 'unconfirmed' }
  if (!input.sender) return { relink: false, reason: 'asleep' }
  if (m?.inFlight) return { relink: false, reason: 'relinking' }
  if (m && m.failures > 0 && m.sender === input.sender && now - m.at < relinkBackoffMs(m.failures)) return { relink: false, reason: m.code === 'consumer_fenced' ? 'fenced' : 'failed' }
  if (!input.idle) return { relink: false, reason: 'busy' }
  return { relink: true }
}

/** Pure: the row's words for an unlinked lead, short and on hover. */
export function unlinkedWords(reason: UnlinkedReason, ctx: { coordinator: string; error?: string; movedOn?: MovedOn | null }): { label: string; detail: string } {
  const lost = 'This lead lost its coordinator link when its terminal process exited, so it cannot reach its coordinator.'
  switch (reason) {
    case 'busy': return { label: 'Unlinked · relinks when idle', detail: `${lost} The sidebar relinks it as soon as its turn is over.` }
    case 'relinking': return { label: 'Relinking…', detail: `${lost} The sidebar is relinking it now.` }
    case 'asleep': return { label: 'Unlinked · open coordinator', detail: `${lost} ${ctx.coordinator} is asleep: open it, and the sidebar relinks this lead once it is idle.` }
    case 'fenced': return { label: 'Unlinked · run lost', detail: `${lost} ${ctx.coordinator} no longer holds this lead's run. In ${ctx.coordinator}, run \`orca-flow resume\` to take it back; the sidebar then relinks this lead.` }
    case 'moved_on': return { label: `Unlinked · ${ctx.movedOn?.short ?? 'task moved on'}`, detail: `${lost} It is not relinked on its own: ${ctx.movedOn?.detail ?? 'its task moved on'}. Reattach continues it as a new task in ${ctx.coordinator}'s run (the earlier task stays as it is); or leave it to ${ctx.coordinator}.` }
    case 'elsewhere': return { label: 'Unlinked · runs twice', detail: `${lost} Its link is held by another terminal running the same conversation: close one of the two.` }
    case 'failed': return { label: 'Unlinked · relink failed', detail: `${lost} The last relink failed: ${ctx.error || 'Orca refused it'}. The sidebar tries again later.` }
    case 'unconfirmed': return { label: 'Unlinked · check its chat', detail: `${lost} The sidebar sent it "${RELINK_SUBJECT}", but Orca did not confirm a new link${ctx.error ? ` (${ctx.error.replace(/\.$/, '')})` : ''}. The message may still have reached it: check its chat for it and whether it took the new IDs. The sidebar does not send it again on its own, and no sidebar action resends it; until ${ctx.coordinator} mails it under a new dispatch, or it is resumed in another terminal pane, it can reach ${ctx.coordinator} only with a status note to its run.` }
    case 'not_running': return { label: 'Unlinked', detail: `${lost} It is not running: Resume or Restore reopens it with its link.` }
  }
}

export const RELINK_SUBJECT = 'Your coordinator link was restored'
export const RELINK_BODY = [
  'Your link to your coordinator was lost when your terminal process exited; this message restored it.',
  'Your conversation and work continue unchanged: carry on from where you are.',
  'Your task and dispatch IDs changed: use the IDs in the preamble above from now on to reach your coordinator.',
  'As a lead, end your turns without reporting: send no worker_done until the user says the work is done.'
].join(' ')
export const REOPEN_SUBJECT = 'Your terminal was closed: continue your task'
export const REOPEN_BODY = [
  'Your terminal was closed; this message reopened your conversation in a new one, linked to your coordinator.',
  'You are still the lead for the same work: continue your task as before, from where you left off.',
  'Your task and dispatch IDs changed: use the commands in the preamble above to reach your coordinator.',
  'As a lead, end your turns without reporting: send no worker_done until the user says the work is done.'
].join(' ')

/** The dead dispatch a relink mails, and the terminal (and its pane) its conversation runs in (null: it runs nowhere, so Orca reopens it). */
export type RelinkTarget = { dispatchId: string; runId: string; taskId: string; coordinator: string; agentType: string | null; terminal: string | null; pane?: string | null }

/** Worker states of a dispatch that settled: it links nothing any more. */
const SETTLED_WORKER = new Set(['succeeded', 'completed'])

/**
 * After a relink whose receipt names no new dispatch: whether the lead in `lead.terminal` is linked
 * anyway. Its old dispatch read again (linkState: bound to that terminal or pane), else a live
 * dispatch on that terminal in its run (`worker-list`), shown to tell a follow-up of the old dispatch
 * (`restored`: the relink took) from another dispatch that links it. Null: nothing confirms a link.
 */
async function verifyRelink(run: Run, lead: RelinkTarget): Promise<{ restored?: { dispatchId: string; taskId: string; terminal: string; delivery: string } } | null> {
  if (!lead.terminal) return null
  const fact = factOf(await run(['orchestration', 'worker-show', '--dispatch', lead.dispatchId, '--full']).catch(() => null))
  if (linkState(fact, lead.terminal, { has: () => false }, lead.pane ?? null) === 'linked') return {}
  const listed = await run(['orchestration', 'worker-list', '--run', lead.runId, '--full']).catch(() => null)
  const bound = ((listed?.workers ?? []) as any[]).filter((w) => (w?.terminal ?? w?.agentTerminalHandle) === lead.terminal && typeof w.dispatchId === 'string' && w.dispatchId !== lead.dispatchId
    && !ENDED.has(w.workerState ?? w.state ?? '') && !SETTLED_WORKER.has(w.workerState ?? w.state ?? ''))
  for (const w of bound.slice(0, 3)) {
    const shown = await run(['orchestration', 'worker-show', '--dispatch', w.dispatchId, '--full']).catch(() => null) as ShownWorker | null
    // Bound to the terminal the lead runs in: what a `follow_up` delivery is.
    if (shown?.dispatch?.followUpOf === lead.dispatchId) return { restored: { dispatchId: w.dispatchId, taskId: String(shown.dispatch.taskId ?? w.taskId ?? ''), terminal: lead.terminal, delivery: 'follow_up' } }
  }
  return bound.length ? {} : null
}

/**
 * Relinks a lead by mailing its dead dispatch from `from` (a live terminal of its run's
 * coordinator), as Restore does. With `terminal`, the lead runs there and only a follow-up bound to
 * that same terminal is a relink; a reopen or another terminal means Orca started a second copy,
 * reported as `elsewhere` with what Orca started. Without, it runs nowhere and Orca reopens it.
 * Then keeps the new dispatch open (a lead) and marks the old task continued; those two are best effort.
 * A receipt that names no new dispatch is checked (verifyRelink): linked anyway is success; else
 * `unconfirmed`, never `failed`, since the mail may have reached the lead: nothing resends it on its own.
 */
export async function relinkLead(run: Run, lead: RelinkTarget, from: string, coordinatorName = lead.coordinator, opts: { reattach?: MovedOn } = {}): Promise<RestoreOutcome> {
  const [subject, base] = lead.terminal ? [RELINK_SUBJECT, RELINK_BODY] : [REOPEN_SUBJECT, REOPEN_BODY]
  const body = opts.reattach ? `${base} ${reattachLeadNote(opts.reattach)}` : base
  let receipt: any
  try {
    receipt = await run(['orchestration', 'send', '--from', from, '--to', `dispatch:${lead.dispatchId}`, '--type', 'dispatch', '--subject', subject, '--body', body], { timeoutMs: 120_000 })
  } catch (e) {
    return { dispatchId: lead.dispatchId, ok: false, ...sendError(e as Error, lead, coordinatorName) }
  }
  let restored = typeof receipt?.dispatchId === 'string' && typeof receipt.terminal === 'string'
    ? { dispatchId: receipt.dispatchId as string, taskId: String(receipt.taskId ?? ''), terminal: receipt.terminal as string, delivery: String(receipt.delivery ?? '') }
    : undefined
  if (!restored) {
    // Orca took the mail but its receipt names no new dispatch: the mail may still have reached the
    // lead, so this is never a plain failure. Read again whether it is linked now.
    const verified = await verifyRelink(run, lead)
    if (verified && !verified.restored) return { dispatchId: lead.dispatchId, ok: true }
    if (!verified?.restored) return { dispatchId: lead.dispatchId, ok: false, code: 'unconfirmed', error: `Orca took the message (delivery: ${receipt?.delivery ?? 'unknown'}) but no new dispatch is bound to ${lead.terminal ? 'the terminal it runs in' : 'it'}.` }
    restored = verified.restored
  }
  const warnings: string[] = []
  try { await run(['orchestration', 'worker-keep-open', '--dispatch', restored.dispatchId]) } catch (e) { warnings.push(`It was not kept open: ${(e as Error).message}`) }
  // A reattached lead's old task was retried or settled by someone else: it stays as it is.
  if (!opts.reattach) try {
    await run(['orchestration', 'task-update', '--from', from, '--id', lead.taskId, '--status', 'failed', '--result', `Continued as ${restored.taskId} (dispatch ${restored.dispatchId}) after its link was lost.`])
  } catch (e) { warnings.push(`Its old task ${lead.taskId} keeps its status: ${(e as Error).message}`) }
  if (restored.delivery === 'started_fresh') return { dispatchId: lead.dispatchId, ok: false, code: 'fresh', restored, warnings, error: `Orca could not reopen its conversation: it started a fresh ${lead.agentType ?? 'agent'} lead with the note and a summary of the earlier work.` }
  if (lead.terminal && (restored.delivery !== 'follow_up' || restored.terminal !== lead.terminal)) {
    return { dispatchId: lead.dispatchId, ok: false, code: 'elsewhere', restored, warnings, error: `Orca ${restored.delivery === 'reopened' ? 'reopened it' : 'linked it'} in another terminal (${restored.terminal}) instead of the one it runs in (${lead.terminal}): two copies of this lead run now, close one.` }
  }
  return { dispatchId: lead.dispatchId, ok: true, restored, ...(warnings.length ? { warnings } : {}) }
}

/**
 * Pure: how Resume on an Asleep lead row brings it back. Its ledger dispatch dead, its task not moved
 * on and its coordinator awake: the mail path (Orca reopens it bound to its run). Otherwise Orca's
 * plain resume, with the reason it comes back without its link (none when it had no link to lose).
 */
export function resumeRoute(input: { entry: LeadRecord | null; link: 'linked' | 'dead' | 'elsewhere' | null; movedOn: MovedOn | null; sender: string | null; coordinatorName: string }): { mail: true } | { mail: false; note: string | null } {
  if (!input.entry || input.link !== 'dead') return { mail: false, note: null }
  if (input.movedOn) return { mail: false, note: `Resumed without its coordinator link: ${input.movedOn.detail}, so ${input.coordinatorName} decides what happens to it.` }
  if (!input.sender) return { mail: false, note: `Resumed without its coordinator link: ${input.coordinatorName} is asleep. Open it, and the sidebar relinks this lead once it is idle.` }
  return { mail: true }
}

/** An unlinked lead as the sidebar shows and handles it: what its dead dispatch and task say, who would send, and what to do. */
export type UnlinkedLead = UnlinkedCandidate & { fact: DispatchFact; link: 'dead' | 'elsewhere'; movedOn: MovedOn | null; sender: string | null; decision: ReturnType<typeof relinkDecision>; unlinked: Unlinked }

/**
 * Pure: the candidates whose current dispatch no longer links them (linkState), each with its
 * task's verdict (movedOn), its sender (senderFor), the relink decision and the words for its row.
 * A candidate whose dispatch or run's tasks are not read yet is left out until they are.
 */
export function classifyUnlinked(candidates: UnlinkedCandidate[], ctx: { facts: Map<string, DispatchFact | null>; tasks: Map<string, TaskFact[]>; live: Map<string, string>; runs: { id: string; terminal: string | null }[]; ledger: LeadLedger; coordinators: Pick<CoordinatorInfo, 'key' | 'sessions'>[]; memory: Map<string, RelinkMemory>; nameOf: (key: string) => string; now?: number }): UnlinkedLead[] {
  const out: UnlinkedLead[] = []
  for (const c of candidates) {
    const fact = ctx.facts.get(c.entry.dispatchId)
    const tasks = ctx.tasks.get(fact?.runId ?? c.entry.runId)
    if (!fact || !tasks || !c.agent.terminal) continue
    const link = linkState(fact, c.agent.terminal, ctx.live, c.agent.paneKey)
    if (link !== 'dead' && link !== 'elsewhere') continue
    const taskId = fact.taskId ?? c.entry.taskId
    const moved = movedOn(tasks.find((t) => t.id === taskId), c.entry.dispatchId, fact)
    const runHandle = ctx.runs.find((r) => r.id === c.entry.runId)?.terminal ?? null
    const found = senderFor({ dispatchId: c.entry.dispatchId, runId: c.entry.runId, coordinator: c.entry.coordinator }, { runHandle, live: ctx.live, ledger: ctx.ledger, coordinators: ctx.coordinators })
    // The lead never mails itself.
    const sender = found === c.agent.terminal ? null : found
    const memory = memoryFor(c, ctx.memory.get(c.key))
    const decision = relinkDecision({ running: true, idle: c.agent.state === 'done', link, movedOn: moved, sender, memory }, ctx.now)
    const reason: UnlinkedReason = decision.relink ? 'relinking' : decision.reason
    const name = ctx.nameOf(c.entry.coordinator)
    const words = unlinkedWords(reason, { coordinator: name, error: memory?.error, movedOn: moved })
    const reattach = reason === 'moved_on' ? reattachPlan({ movedOn: moved, sender, memory, coordinatorName: name }) : null
    out.push({ ...c, fact, link, movedOn: moved, sender, decision, unlinked: { reason, ...words, dispatchId: c.entry.dispatchId, ...(reattach ? { reattach: reattach.ok ? { ok: true } : { why: reattach.why } } : {}) } })
  }
  return out
}

/** Whether an unclear relink of `dispatchId` holds back the lead running in `paneKey` (RelinkMemory, LeadRecord.relinkUnconfirmed). */
const holds = (m: { paneKey?: string | null }, paneKey: string) => !m.paneKey || m.paneKey === paneKey

/**
 * Pure: the relink memory that applies to this candidate: the conversation's own, except an unclear
 * relink of another dispatch or pane; and the ledger's unclear-relink mark (which outlives a restart)
 * when nothing is in flight.
 */
function memoryFor(c: UnlinkedCandidate, own: RelinkMemory | undefined): RelinkMemory | undefined {
  const m = own?.code === 'unconfirmed' && (own.dispatchId !== c.entry.dispatchId || !holds(own, c.agent.paneKey)) ? undefined : own
  const mark = c.entry.relinkUnconfirmed
  if (m?.inFlight || m?.code === 'unconfirmed' || !mark || !holds(mark, c.agent.paneKey)) return m
  return { failures: Math.max(1, m?.failures ?? 0), at: Date.parse(mark.at) || 0, sender: m?.sender ?? null, code: 'unconfirmed', error: mark.error, dispatchId: c.entry.dispatchId, paneKey: mark.paneKey }
}

/** Pure: the ledger with an unclear relink of `dispatchId` marked (relinkUnconfirmed), or the same ledger when it has no such entry. */
export function markUnconfirmed(ledger: LeadLedger, dispatchId: string, mark: RelinkUnconfirmed): LeadLedger {
  return ledger[dispatchId] ? { ...ledger, [dispatchId]: { ...ledger[dispatchId], relinkUnconfirmed: mark } } : ledger
}

/** Pure: the ledger with these dispatches' unclear-relink marks gone, or null when none had one. */
export function clearUnconfirmed(ledger: LeadLedger, dispatchIds: Iterable<string>): LeadLedger | null {
  let next: LeadLedger | null = null
  for (const id of dispatchIds) {
    if (!ledger[id]?.relinkUnconfirmed) continue
    const { relinkUnconfirmed: _u, ...rest } = ledger[id]
    next = { ...(next ?? ledger), [id]: rest }
  }
  return next
}

/** Pure: the candidates' dispatches that link them after all (linkState `linked`, as by their pane): no row mark, no relink. */
export function linkedCandidates(candidates: UnlinkedCandidate[], facts: Map<string, DispatchFact | null>, live: { has: (handle: string) => boolean }): string[] {
  return candidates.filter((c) => c.agent.terminal && linkState(facts.get(c.entry.dispatchId), c.agent.terminal, live, c.agent.paneKey) === 'linked').map((c) => c.entry.dispatchId)
}

// ---------- reattach: the user brings back a lead whose task moved on ----------

/**
 * Pure: whether Reattach can run for a lead whose task moved on, or why not in words: its
 * coordinator has no live session, or (as its last attempt said) no longer holds its run.
 */
export function reattachPlan(input: { movedOn: MovedOn | null; sender: string | null; memory?: RelinkMemory | null; coordinatorName: string }): { ok: true; sender: string } | { ok: false; why: string } {
  if (!input.movedOn) return { ok: false, why: 'its task did not move on: the sidebar relinks it on its own' }
  if (!input.sender) return { ok: false, why: `${input.coordinatorName} is asleep: open it first` }
  if (input.memory?.code === 'consumer_fenced' && input.memory.sender === input.sender) return { ok: false, why: `${input.coordinatorName} no longer holds its run: run \`orca-flow resume\` there first` }
  return { ok: true, sender: input.sender }
}

/** What the reattached lead is told about its earlier task, after the relink or reopen note. */
export const reattachLeadNote = (m: MovedOn) =>
  `The user reattached you: ${m.detail.replace(/^its task/, 'your earlier task')}, so you continue as a new task, and your coordinator decides with the user which one continues.`

/** Pure: the status note to the coordinator after a Reattach, so it knows two agents now hold that work. */
export function reattachNote(input: { title: string; newTask: string; oldTask: string; movedOn: MovedOn }): { subject: string; body: string } {
  const was = input.movedOn.why === 'retried' ? `retried as ${input.movedOn.newer ?? 'another dispatch'}` : input.movedOn.status ?? 'settled'
  return { subject: `Lead reattached: ${input.title}`, body: `${input.title} was reattached by the user as ${input.newTask}. Its earlier task ${input.oldTask} was ${was}; both now exist, decide with the user which continues.` }
}

/**
 * Tells the coordinator about a Reattach. It goes from the reattached lead's new dispatch with no
 * recipient: Orca delivers that to the dispatch's creator, the coordinator terminal that mailed it,
 * as unhandled mail its `check` shows (mail `--to run:<id>` from a worker lands handled, and from the
 * coordinator to its own run is mail to itself). Falls back to `--to run:<id>` from the coordinator.
 * Null when sent; else why not, as a warning.
 */
export async function sendReattachNote(run: Run, note: { subject: string; body: string }, route: { leadTerminal: string; sender: string; runId: string }): Promise<string | null> {
  try {
    await run(['orchestration', 'send', '--from', route.leadTerminal, '--type', 'status', '--subject', note.subject, '--body', note.body])
    return null
  } catch (first) {
    try {
      await run(['orchestration', 'send', '--from', route.sender, '--to', `run:${route.runId}`, '--type', 'status', '--subject', note.subject, '--body', note.body])
      return null
    } catch (e) { return `Its coordinator was not told: ${(first as Error).message}; ${(e as Error).message}` }
  }
}
