// Keeps a lead's terminal open when Orca reopened its dispatch without that.
//
// A lead is started kept open (`retainedReason: user_requested`), so it stays after it reports. Orca
// drops that when it reopens the lead's conversation in a NEW terminal: `orchestration send --to
// dispatch:<id>` to an agent whose terminal is gone answers `delivery: reopened` and creates a
// follow-up dispatch (`followUpOf` = the old one) whose terminal resource has `retainedReason: null`.
// About 2 minutes after that lead sends worker_done, Orca releases (closes) the terminal. A
// `follow_up` into a live retained terminal keeps the retain; only the reopen path loses it. Restore
// and Reattach keep their new dispatch open themselves (src/lost-leads.ts); this covers the rest.
//
// So on each refresh, every live dispatch that belongs to a lead the ledger follows, still holds its
// task and whose terminal is not retained gets one `worker-keep-open`. Which dispatches belong to a
// lead: the ledger's current dispatch of each lead (an entry, its `links` and `restoredAs`, followed to
// the newest; src/lost-leads.ts rememberLeads also adds the follow-ups it sees live on the lead's
// conversation), or a dispatch that follows one up (`followUpOf`, read once per dispatch with
// worker-show and followed up the chain). A worker that is no lead is never touched, and nothing here
// releases, stops or closes anything.
//
// Old sessions stay as they are: a dispatch the ledger says was continued by another (restoredAs: a
// Restore, Relink or Reattach replaced it), a lead the user dismissed, a follow-up of either, and a
// dispatch that already reported or was ended (not `keepable`) are never kept open, so nothing here
// holds on to a replaced or finished lead's terminal.
//
// A retain someone cleared on purpose (`worker-release`) is not put back: a dispatch seen retained,
// or kept here, is never kept again, and one whose release was asked for (`releaseState` is not
// `not_requested`) or whose terminal is gone is not keepable (src/coordinators.ts Attempt.keepable).
// A failed keep-open is a warning, tried again after a wait that doubles.
import type { Attempt } from './coordinators.ts'
import { currentDispatch, type LeadLedger } from './lost-leads.ts'

type Run = (args: string[], options?: { timeoutMs?: number }) => Promise<any>

/** What this reads of a live dispatch. */
export type LiveDispatch = Pick<Attempt, 'dispatchId' | 'keptOpen' | 'keepable'>

/** What the worker remembers between refreshes (for its life). */
export type KeepState = {
  /** Dispatches seen retained or kept here: whatever happens to the retain later is the user's. */
  settled: Set<string>
  /** Failed calls by key (`keep:<dispatch>`, `show:<dispatch>`): when, and how many times. */
  retry: Map<string, { at: number; failures: number }>
  /** A dispatch's `followUpOf` (null: it follows up nothing), read once. */
  followUpOf: Map<string, string | null>
}

export const newKeepState = (): KeepState => ({ settled: new Set(), retry: new Map(), followUpOf: new Map() })

/** A failed call waits this long before its first retry, then twice as long each time, up to the cap. */
export const RETRY_MS = 30_000
export const RETRY_CAP_MS = 10 * 60_000
/** worker-show calls per pass to follow a chain; each answer is kept for good. */
export const MAX_LOOKUPS = 12

const retryAt = (r: { at: number; failures: number }) => r.at + Math.min(RETRY_MS * 2 ** (r.failures - 1), RETRY_CAP_MS)
const due = (state: KeepState, key: string, now: number) => { const r = state.retry.get(key); return !r || now >= retryAt(r) }

/**
 * The dispatches the ledger knows: `current`, each followed lead's newest dispatch (not continued, not
 * dismissed); `old`, every other one it names (continued by another, or of a dismissed lead).
 */
function ledgerDispatches(ledger: LeadLedger): { current: Set<string>; old: Set<string> } {
  const named = new Set<string>()
  for (const [id, entry] of Object.entries(ledger)) {
    named.add(id)
    if (entry?.restoredAs) named.add(entry.restoredAs)
    for (const link of entry?.links ?? []) named.add(link)
  }
  const current = new Set<string>()
  const old = new Set<string>()
  for (const id of named) {
    const followed = currentDispatch(id, ledger) === id && !ledger[id]?.dismissedAt
    ;(followed ? current : old).add(id)
  }
  return { current, old }
}

/** `lead`; `other` (it follows up nothing a followed lead runs); or the dispatch whose `followUpOf` is still to be read. */
function belongsTo(id: string, known: { current: Set<string>; old: Set<string> }, followUpOf: Map<string, string | null>): 'lead' | 'other' | { lookup: string } {
  const seen = new Set<string>()
  for (let at: string | null = id; at; at = followUpOf.get(at) ?? null) {
    if (known.current.has(at)) return 'lead'
    // A follow-up of a replaced or dismissed dispatch is an old session come back: left alone.
    if (known.old.has(at) || seen.has(at)) return 'other'
    seen.add(at)
    if (!followUpOf.has(at)) return { lookup: at }
  }
  return 'other'
}

/**
 * Pure: what to do about these live dispatches now. `keep`: the lead dispatches whose terminal is not
 * retained, to run worker-keep-open on. `lookup`: dispatches whose `followUpOf` is needed to tell.
 * `retained`: the ones already retained, to remember. Nothing in `state` changes.
 */
export function keepOpenPlan(live: LiveDispatch[], ledger: LeadLedger, state: KeepState, now = Date.now()): { keep: string[]; lookup: string[]; retained: string[] } {
  const known = ledgerDispatches(ledger)
  const keep = new Set<string>()
  const lookup = new Set<string>()
  const retained: string[] = []
  for (const a of live) {
    if (a.keptOpen) { retained.push(a.dispatchId); continue }
    if (!a.keepable || state.settled.has(a.dispatchId)) continue
    const verdict = belongsTo(a.dispatchId, known, state.followUpOf)
    if (verdict === 'other') continue
    if (verdict === 'lead') { if (due(state, `keep:${a.dispatchId}`, now)) keep.add(a.dispatchId) } else if (due(state, `show:${verdict.lookup}`, now)) lookup.add(verdict.lookup)
  }
  return { keep: [...keep], lookup: [...lookup], retained }
}

/**
 * Keeps open every live lead dispatch that lost its retain: reads the follow-up chains it needs, then
 * runs worker-keep-open once per dispatch (a failure is a warning, retried later). Returns what it
 * kept and what went wrong; `state` remembers both for the next pass.
 */
export async function keepLeadsOpen(run: Run, live: LiveDispatch[], ledger: LeadLedger, state: KeepState, now = Date.now()): Promise<{ kept: string[]; warnings: string[] }> {
  const warnings: string[] = []
  let plan = keepOpenPlan(live, ledger, state, now)
  for (const id of plan.retained) state.settled.add(id)
  let looked = 0
  while (plan.lookup.length && looked < MAX_LOOKUPS) {
    for (const id of plan.lookup.slice(0, MAX_LOOKUPS - looked)) {
      looked++
      try {
        const shown = await run(['orchestration', 'worker-show', '--dispatch', id, '--full'])
        if (!shown || typeof shown !== 'object') throw new Error('Orca returned nothing')
        state.followUpOf.set(id, shown.dispatch?.followUpOf ?? null)
        state.retry.delete(`show:${id}`)
      } catch (e) {
        const key = `show:${id}`
        state.retry.set(key, { at: now, failures: (state.retry.get(key)?.failures ?? 0) + 1 })
        warnings.push(`Could not tell whether ${id} follows up a lead: ${(e as Error).message}`)
      }
    }
    plan = keepOpenPlan(live, ledger, state, now)
  }
  const kept: string[] = []
  for (const id of plan.keep) {
    try {
      await run(['orchestration', 'worker-keep-open', '--dispatch', id])
      state.settled.add(id)
      state.retry.delete(`keep:${id}`)
      kept.push(id)
    } catch (e) {
      const key = `keep:${id}`
      state.retry.set(key, { at: now, failures: (state.retry.get(key)?.failures ?? 0) + 1 })
      warnings.push(`Could not keep ${id} open: ${(e as Error).message}`)
    }
  }
  return { kept, warnings }
}
