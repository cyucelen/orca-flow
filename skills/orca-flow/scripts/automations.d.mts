// Types for automations.mjs.
import type { OrcaRun, PairedHost } from './hosts.mjs'
export type AutomationRun = { status: string; trigger: string | null; at: number | null; runNumber: number | null; error: string | null }
export type RecentRun = { runNumber: number | null; status: string; trigger: string | null; at: number | null; error: string | null; workspaceId: string | null }
export type AutomationItem = {
  key: string; id: string; host: { id: string; name: string }; environmentId: string | null; name: string; enabled: boolean
  rrule: string | null; timezone: string | null; agentId: string | null; model: string | null; promptStart: string
  nextRunAt: number | null; lastRunAt: number | null; lastRun: AutomationRun | null; lastRunKnown: boolean
  runs: RecentRun[]; missedRunPolicy: string | null; missedRunGraceMinutes: number | null
  projectId: string | null; path: string | null; runContext: { projectId?: string; path?: string }; sourceContext: { projectId: string } | null; owner: string | null
}
/** A run that names its session: `paneKey` is the host's own pane key (not namespaced), as `orca worktree ps` lists it. */
export type PaneRun = { automationId: string; runNumber: number | null; status: string; paneKey: string; at: number | null }
/** `paneRuns` is null when the runs read failed (then nothing is known, not "no runs"). */
export type AutomationHost = { host: { id: string; name: string }; ok: boolean; error?: string; items: AutomationItem[]; projects: { id: string; displayName: string }[]; paneRuns?: PaneRun[] | null }
export type AutomationsRead = { hosts: AutomationHost[]; items: AutomationItem[] }
export type OwnerCoordinator = { name: string; repos?: string[]; dir?: string }
export type AutomationRow = { id: string; name: string; host: string; hostId: string; owner: string | null; enabled: boolean; schedule: string; agent: string | null; lastRun: (Omit<AutomationRun, 'runNumber'> & { ago: string }) | null; nextRunAt: number | null; next: string; promptStart: string }
export const LOCAL: { id: 'local'; name: string }
export const RUNS_LIMIT: number
export const PANE_RUNS_LIMIT: number
export function paneRunsOf(runs: unknown): PaneRun[]
export const NEEDS_YES: string
export const HOSTS_OFF_NOTE: string
export function ownerOf(automation: unknown, coordinators: OwnerCoordinator[], projects: { id: string; displayName: string }[]): string | null
export function scheduleInWords(rrule: unknown, timezone?: string | null, localTz?: string): string
export function lastRunOf(runs: unknown, automationId: string): AutomationRun | null
export function failedRun(lastRun: Pick<AutomationRun, 'status' | 'error'> | null): boolean
export function recentRuns(runs: unknown, automationId: string, n?: number): RecentRun[]
export function missedRunInWords(policy: string | null | undefined, graceMinutes: number | null | undefined): string
export function displayName(name: string, owner: OwnerCoordinator | null | undefined): string
export function envArgs(host: { id: string; environmentId?: string | null }): string[]
export function withTimeout(run: OrcaRun, ms?: number): OrcaRun
export function readAutomations(opts: { run: OrcaRun; hosts?: PairedHost[]; timeoutMs?: number; local?: boolean }): Promise<AutomationsRead>
export function withOwners(read: AutomationsRead, coordinators: OwnerCoordinator[]): AutomationItem[]
export function matchAutomations(items: AutomationItem[], query: string): AutomationItem[]
export function ago(t: number | null, now: number): string
export function inTime(t: number | null, now: number): string
export function automationRow(item: AutomationItem, now: number): AutomationRow
export function formatAutomations(rows: AutomationRow[], opts?: { notes?: string[]; failed?: { name: string; error: string }[] }): string
export function automationsCommand(args: Record<string, any>, deps: { orca: OrcaRun; probeOrca?: OrcaRun; out: (s: string) => void; err: (s: string) => void; now: () => Date; hostsEnabled: boolean; coordinators: OwnerCoordinator[] }): Promise<number>
