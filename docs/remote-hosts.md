# Paired hosts

Orca can pair other machines (servers) with this one, for example a machine with more RAM to take
work this one has no room for. Orca Flow lets anyone see those hosts, and lets a coordinator start a
lead on one when the user chooses it. Coordinators always run on this Mac; the lead works in its own
worktree on the host and starts its workers there with `--worktree current` (no `--on`). A lead never
uses `--on`; one that wants work on another host asks its coordinator. Nothing moves to another host
on its own. Orca Flow is installed on the host too, so that lead has the skill: its commands talk to
that host's own Orca (its `current`, capacity and workers), while its run and mailbox stay on this Mac.

This is opt-in: it stays off until **Paired hosts** is switched on in Orca Flow Settings → Features (off, no host is polled or shown, and `hosts`, `dispatch --on` and `capacity --on` refuse). It needs Orca host API 1.11 ([stablyai/orca#51918](https://github.com/stablyai/orca/pull/51918)); Orca Flow does not detect the Orca version for this.

## Supported

- **`orca-flow hosts [--json]`**: this machine and each paired host, read-only: reachable or
  unavailable (with a reason), Orca version, RAM total and available, installed agents, whether it
  takes remote workers, its worktree count, and its host-version limits (below). Each command has
  its own timeout (8 s) and at most 2 hosts are read at once. With no paired host it prints one line.
- **`orca-flow capacity --on <host> [--repo <name>] [--json]`**: the capacity verdict on that
  host, priced as `orca-flow capacity` prices it here: its available memory minus the margin,
  against one agent (the median of that host's agent sessions) plus the project's environment.
  This machine's memory is not part of it.
- **`orca-flow dispatch --on <host> --role lead ...`**, for leads only, started by a coordinator
  (`--role worker` with `--on` is refused: exit 1, nothing started). `--on` takes the host's name (any
  case) or its environment id; a name two hosts share is refused with their ids. Before anything
  starts, each read-only and bounded:
  1. the host is reachable (else "caca is unavailable: <reason>");
  2. its Orca lists `orchestration.federation.v1` (else refused, naming its version);
  3. the placement exists there: `--worktree new-top-level` or `new-child` with `--repo` naming a
     project on that host, or an exact selector (`id:`, `path:`, `name:`, `branch:`, `identity:`)
     of a worktree on that host. `--worktree current`, or none, is this machine's worktree and is
     refused;
  4. the routed agent, or the one the user named, is installed there (else refused, listing what it
     has; nothing is swapped);
  5. that host's memory has room (exit 2 when it does not, or when it cannot be read: capacity
     there is never guessed).

  Then `orca orchestration worker-start --on <environment id>` with everything else as for a start
  here (task, spec, model, effort, `--keep-open`, `--run`, `--parent`, `--deps`). The Run and the
  mailbox stay on this machine, so the lead's questions and `worker_done` reach the coordinator that
  started it, as for a local lead. Address it by its dispatch id.
- **`--dry-run` with `--on`** runs every check and prints the exact `worker-start` command and the
  host's verdict; it starts nothing.
- **Unknown outcome**: the pending-start record carries `--on`, so running the same command again
  replays the start to the same host and never starts a second worker.
- **`--retry-of` a lead start that ran on a host** is refused unless `--on` is given again: Orca's
  `worker-start` does not carry placement over, and a retry without it would start on this machine.
  The refusal names the previous host and worktree.
- **routes.jsonl**: a start on a host gains `host: { id, name }` (`id` is Orca's host id,
  `runtime:<environment id>`). Local starts have no `host` field, so older readers are unaffected.

With no host paired (or `orca environment list` failing), every command works exactly as before:
dispatch never reads the host list unless `--on` is given.

- **`orca-flow automations`**: lists, runs, turns on or off and edits the Orca automations of this Mac and of each paired host (each on its own host, via `--environment`); with Paired hosts off it lists this Mac only. Removing or creating one needs the user's yes (`--user-said-yes`).

## Host-version limits found

Checked read-only on 2026-11-28 with this machine on Orca 1.4.263 and caca on 1.4.232:

- caca's `orca status` lists `orchestration.federation.v1`, so it takes workers started from here,
  but not `orchestration.remote-owned-workers.v1`, `orchestration.peer-mail.v1`,
  `orchestration.worker-auto-release.v1` or `orchestration.worker-keep-open.v1`, which this machine
  lists. `orca-flow hosts` shows those as its host-version limits; dispatch adds a note when
  `--keep-open` goes to a host whose Orca does not list `worker-keep-open`. Orca's own docs say an
  Orca too old for mail between hosts answers `server_mail_unsupported`, and one too old to nest
  across machines starts a `new-child` worker top-level with a warning in the receipt.
- A lead started on a host shows under the coordinator that owns its run (or the local lead that
  dispatched it), open or finished. This machine's own record of it has only `server`, so Flow asks
  the host for its record of that dispatch (`worker-list --run <run> --on <host> --full`, read-only,
  one call per run and host) and joins its terminal handle to the host agent with that exact `address`;
  none or several such agents, a record for another run or dispatch, or a host whose Orca has no
  `--on` or gives no handle links nothing, and that agent shows only if the rule below shows it.
  A missed read keeps the last verified link. A just-started host agent waits for the first
  ownership check that follows it (up to 30 s), so it is never shown under You first; if that check
  does not complete in time, an agent only a link could show stays hidden until a check links it.
- Orca lists no models for another host: the model and effort pass through unverified, and the
  agent runs on that host's own account.
- The plugin API's `workspace.list` does not list a paired host's workspaces, so the sidebar
  cannot open or focus a remote workspace.
- `orca worktree ps` here names a paired host under `hostScope.omittedHostIds` and returns only
  this machine's rows; a paired host's own rows call themselves `hostId: 'local'` and are re-keyed
  by host id before any join (skills/orca-flow/scripts/hosts.mjs).
- `orca diagnostics memory --environment` is a process sweep (about 0.4 s on caca), so it is read
  per command, not polled fast. Memory pressure is a macOS reading of this machine and is not read
  on a host.
- Project environments (dev servers) are measured on this machine only, so a project on a host is
  priced at the 1.5 GB fallback.
- `worker-start --on` takes a saved environment by name or id; dispatch passes the environment id,
  since two hosts may share a name. This was checked only with refused calls against host names
  that do not exist; no worker was started on caca.

## Which of a host's chats the sidebar shows

With Paired hosts on, the sidebar shows only the chats on a host that belong to this Mac; the host's
own chats (the ones already there, ones opened on the host, its own automations) are hidden. The
host itself stays: in the host chip, the Hosts card (its worktree count is the host's own inventory,
hidden chats included), `orca-flow hosts`, `capacity --on` and `dispatch --on`. There is no toggle;
Paired hosts off shows no host rows at all. A host agent shows when:

1. this Mac's lineage links it to a dispatcher here (the host's record joined by `address`, above),
   or did so earlier while its pane is still listed; or
2. its parent pane on that host (`parentPaneKey`) is shown: a lead's workers follow the lead, and a
   hidden chat's helpers stay hidden with it (never a standalone row under You); or
3. it is a root (no parent pane listed on that host), no link names it, and Orca on that host
   records its worktree as created by this Mac: `creatorProvenance` is `paired-device` with this
   Mac's own `pairedDeviceId` for that host (from `orca environment list`). This is Orca's own rule
   for a workspace that is not someone else's. A missing provenance does not count: main
   worktrees have none, and that is where a host's own chats live.

A worker this Mac dispatched under a hidden chat still shows (rule 1), nested under its dispatcher.
A host worktree with no shown chat is left out of the tree, except one Orca records as created by
this Mac (rule 3's test), which shows even idle. Nothing is ever decided by title, repo, worktree
name, path, branch or host name, and nothing on the host is closed, slept, removed or changed: this
only filters what the sidebar draws (and so Up next, counts and badges). Summaries are written only
for the chats shown; a turn that ended while its chat was hidden is summarized at the first probe
after the chat shows (up to 60 s later), and the host's own chats spend no model calls.

On a restart the last-known rows (hosts.json) go through the same rule: before a lineage pass
links a lead, and before `environment list` names this Mac's device id (kept in memory only, never
saved or printed), nothing of the host draws. The rows in hosts.json are kept as the host's
`worktree ps` gave them, its `creatorProvenance` included.

Limits:
- Orca records who created a workspace, not who opened each chat in it: a chat opened on the host
  inside a worktree this Mac created shows (rule 3), and a chat this Mac opened by hand in the host's
  main worktree, not dispatched, is hidden.
- A host whose Orca gives no `address` join (no handle in its worker record) or no
  `creatorProvenance` shows only what the remaining rules allow: on such a host this Mac's leads can
  stay hidden.
- A link verified only once is not saved: after a restart a lead shows again when a pass links it.
  A lead whose run is no longer among the 30 most recent runs, or whose terminal was released, is not
  linked.

## Sleep on a paired host

Right-click a paired host's agent and choose Sleep: it closes that one terminal on that host. Flow
checks the host and agent again first, lists that worktree's terminals on the host, and refuses
when it cannot find exactly one. Every other action on a paired host's agent stays unavailable.

## Not supported

- Moving a live session (a running lead or worker) from one host to another.
- Automatic placement: Orca Flow never picks a host, and never moves work to a host when this
  machine's gate says no.
- Remote cleanup: the finished-worktree sweep stays on this machine; nothing is stopped, removed or
  archived on a paired host.
- `orca-flow plan` on a host: a plan runs in one worktree on this machine.
- Pairing, waking, updating or changing a host, or copying accounts or secrets to it: do that in
  Orca (Settings, or `orca pair`).
