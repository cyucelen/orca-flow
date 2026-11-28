// Types for automations.mjs.
import type { OrcaRun, PairedHost } from './hosts.mjs'
export type AutomationRun = { status: string; trigger: string | null; at: number | null; runNumber: number | null; error: string | null }
export type AutomationItem = {
  key: string; id: string; host: { id: string; name: string }; environmentId: string | null; name: string; enabled: boolean
  rrule: string | null; timezone: string | null; agentId: string | null; model: string | null; promptStart: string
  nextRunAt: number | null; lastRunAt: number | null; lastRun: AutomationRun | null; lastRunKnown: boolean
  projectId: string | null; path: string | null; runContext: { projectId?: string; path?: string }; sourceContext: { projectId: string } | null; owner: string | null
}
export type AutomationHost = { host: { id: string; name: string }; ok: boolean; error?: string; items: AutomationItem[]; projects: { id: string; displayName: string }[] }
export type AutomationsRead = { hosts: AutomationHost[]; items: AutomationItem[] }
export type OwnerCoordinator = { name: string; repos?: string[]; dir?: string }
export type AutomationRow = { id: string; name: string; host: string; hostId: string; owner: string | null; enabled: boolean; schedule: string; agent: string | null; lastRun: (Omit<AutomationRun, 'runNumber'> & { ago: string }) | null; nextRunAt: number | null; next: string; promptStart: string }
export const LOCAL: { id: 'local'; name: string }
export const RUNS_LIMIT: number
export const NEEDS_YES: string
export const HOSTS_OFF_NOTE: string
export function ownerOf(automation: unknown, coordinators: OwnerCoordinator[], projects: { id: string; displayName: string }[]): string | null
export function scheduleInWords(rrule: unknown, timezone?: string | null, localTz?: string): string
export function lastRunOf(runs: unknown, automationId: string): AutomationRun | null
export function failedRun(lastRun: AutomationRun | null): boolean
export function withTimeout(run: OrcaRun, ms?: number): OrcaRun
export function readAutomations(opts: { run: OrcaRun; hosts?: PairedHost[]; timeoutMs?: number }): Promise<AutomationsRead>
export function withOwners(read: AutomationsRead, coordinators: OwnerCoordinator[]): AutomationItem[]
export function matchAutomations(items: AutomationItem[], query: string): AutomationItem[]
export function ago(t: number | null, now: number): string
export function inTime(t: number | null, now: number): string
export function automationRow(item: AutomationItem, now: number): AutomationRow
export function formatAutomations(rows: AutomationRow[], opts?: { notes?: string[]; failed?: { name: string; error: string }[] }): string
export function automationsCommand(args: Record<string, any>, deps: { orca: OrcaRun; probeOrca?: OrcaRun; out: (s: string) => void; err: (s: string) => void; now: () => Date; hostsEnabled: boolean; coordinators: OwnerCoordinator[] }): Promise<number>
