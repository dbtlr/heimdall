---
description: Terms for Heimdall Systems, provisioner records, health, and agent Sessions.
---

# Glossary

Use these terms in the [user guide](README.md) and [reference](reference/README.md). Each entry also lists words that can cause confusion in this context.

## Language

[Fleet and communication](#fleet-and-communication) · [Authority to change Hub state](#authority-to-change-hub-state) · [Hub settings](#hub-settings) · [Installed software and jobs](#installed-software-and-jobs) · [Health and history](#health-and-history) · [Agent work](#agent-work) · [Session analysis](#session-analysis)

### Fleet and communication

**fleet**: The set of Systems one person monitors. **Fleet**, the dashboard page, is the overview of that fleet from 1024 px, whichever provisioner records its Systems. Elsewhere, capitalized, Fleet names one [provisioner](fleet.md).

_Avoid_: cluster, estate, inventory

**System**: One machine in a fleet that runs a Collector. Its name is a DNS label.

_Avoid_: host, node, box

**Collector**: The process on a System that observes it, keeps its records, and sends Reports and selected transcripts to the Hub.

_Avoid_: agent (reserved for the AI driving a Harness), exporter, daemon

**Hub**: The service that stores Reports and transcripts in PostgreSQL. It mirrors records and derives Conditions and Session insight.

_Avoid_: server, backend

**dashboard**: The web application on the Hub’s System that displays fleet data and serves the read APIs. It reads the Hub’s database without writing to it, and forwards a caller’s changes to the Hub, which decides whether to allow them.

_Avoid_: UI, frontend, console

**Report**: A batch of Vitals samples from one Collector, with any records and observations due for delivery. Transcripts travel separately.

_Avoid_: event, metric, ping

**Vitals**: CPU, memory, disk use, load, and uptime measurements for a System. A sample can also identify processes with high CPU or memory use.

_Avoid_: metrics (too broad), telemetry

**Pairing**: The exchange that gives a Collector its System name and token for a Hub. [Pairing again](hosting/maintenance.md#move-the-hub-or-rotate-a-token) for the same System replaces the token when the Collector redeems the new code. The System’s current pairing lasts until then, or until an operator [unpairs](hosting/maintenance.md#retire-a-system) it.

_Avoid_: enrollment, registration, provisioning (a provisioner's install, not Heimdall's identity)

**Pairing code**: A single-use code that the Hub issues for one System. The Collector exchanges it for its identity within 10 minutes. A code waits until the Collector redeems it, it expires, an operator withdraws it, the device or client that issued it is revoked, the client that issued it gets a new token or loses the grant to issue codes, or a new code for the same System replaces it. A **replacement code** waits for a System that is already paired, whose current token works until the code is redeemed.

_Avoid_: token (the lasting credential a Collector sends with each Report), approval code (it admits a browser, not a Collector), key, password

**first accepted Report**: The first Report the Hub stored under a System's current pairing. Pairing again starts over. A pairing that sent an accepted Report before the Hub recorded first Reports has an unknown first accepted Report. A rejected Report or a transcript upload never counts.

_Avoid_: first contact, first seen (Last seen also moves on a rejected Report)

**unpaired history**: What the Hub keeps of a System after unpairing revokes its token: its retained Vitals, records, Conditions, and Sessions. It stays, under the usual retention, until the System pairs again or a [purge](hosting/maintenance.md) deletes it.

_Avoid_: deleted System (a purge deletes the history), inactive System. Retiring a System unpairs it and keeps this history.

### Authority to change Hub state

**approved device**: One browser that can make every change the Hub offers except applying a configuration document, until it is revoked. It takes a name when the approval code is entered, and an approved device can change that name later. An installed web app or a second browser profile that keeps its own cookies is a separate approved device.

_Avoid_: user, account, login, session (a Session is agent work), paired device (Pairing is for Collectors)

**approval code**: A single-use code that turns the browser where it is entered into an approved device within 10 minutes. The local CLI or an approved device issues it without naming the new device. A browser cannot ask for one.

_Avoid_: Pairing code (it admits a Collector), invitation, login code, password

**client**: A named program, such as an agent’s MCP connection or a provisioner, that identifies itself to the Hub with its own token. A new client can only read.

_Avoid_: user, integration, API key (its token is the credential, not the client), device (a browser)

**grant**: Permission for one client to make one kind of change. Nine grants cover ordinary changes: silencing Systems, testing alert delivery, issuing and withdrawing Pairing codes, unpairing Systems, applying a configuration document, changing Condition limits, changing the delivery channel, changing prices, and changing retention windows. Three more cover deletions: shortening a retention window, purging a System’s monitoring history, and purging its transcripts. No grant includes another.

_Avoid_: role, scope, permission level

**change record**: What the Hub keeps about one change to its state: who made it, what it was, its target, when, and the outcome.

_Avoid_: record (what a provisioner installed), audit log, Activity (the history of the fleet)

### Hub settings

**Hub setting**: One everyday choice that the Hub keeps in its database and can change while it runs, such as a Condition limit, the delivery channel, a price override, or a retention window. A limit for the fleet and the same limit for one System are separate settings. Where the Hub is clear from the context, **setting** is enough.

_Avoid_: startup configuration (it needs a restart), config, preference, option

**startup configuration**: What the Hub reads on its own System when it starts, such as its database URL and port. The Hub records which values it applied and whether each came from a built-in default, `hub.toml`, a command-line flag, or an environment variable. A Hub that recorded nothing leaves that unknown.

_Avoid_: Hub setting (it changes without a restart), applied setting (retired), current configuration (the file can change after the Hub starts)

**origin**: How a Hub setting got its value. A **built-in** value is the default when nothing is stored. An **imported** value was copied from startup configuration once, during an upgrade. A **set** value came from a named device or client, or the local CLI, whether or not a lock now holds it. An **initial** value came from a manager’s configuration document and nobody has edited it since. The Hub keeps that manager’s name with it, so the same manager’s next document can change it. A lock is not an origin.

_Avoid_: source alone (a transcript source), upstream (where software publishes releases), manager (who holds the lock). The origin of a URL is unrelated.

**delivery channel**: The ntfy server, topic, and optional access token that the Hub sends its messages through. Whether delivery is on, and the dashboard address in a message’s links, are separate settings.

_Avoid_: channel alone (a version’s release channel), destination, webhook

**retention window**: How long the Hub keeps one kind of history before it prunes it. Two windows are Hub settings: raw Vitals and five-minute rollups. The others are fixed. The **cutoff** is the moment a window reaches back to. History strictly older than the cutoff is pruned.

_Avoid_: TTL, expiry (a code or a token expires), archive period (transcripts have none)

**shortening**: A change that makes a retention window shorter than its stored value, or than the built-in default where none is stored, so that a prune deletes more. It is its own kind of change with its own grant.

_Avoid_: reduction, cleanup, purge (it covers one System)

**configuration document**: The Hub settings that a provisioner wants, written in one document that the Hub applies whole or refuses whole. Its initial part gives starting values, and its managed part gives values to lock.

_Avoid_: `hub.toml` (startup configuration), manifest, declaration (the provisioner’s own statement, which Heimdall does not store), record

**manager**: The name under which a configuration document is applied: the client’s name, or the name given to the local CLI. The same name is one manager through either route. It holds the locks on the settings that its document manages, and its unedited initial values follow its later documents.

_Avoid_: provisioner (the tool, which can act as a manager), owner, package manager

**managed setting**: A Hub setting that a manager has locked to the value in its configuration document. An initial value is not managed.

_Avoid_: read-only setting, enforced setting

**lock**: What stops anyone but the manager from changing a managed setting. It covers one field in one scope, which is the fleet default or one System. A managed delivery channel has one lock for its server, topic, and access token.

_Avoid_: grant (it permits a kind of change and never overrides a lock), silence

**release**: Ending a lock while the setting keeps its value. The manager releases a setting by leaving it out of its next configuration document. An approved device or the local CLI can also release one.

_Avoid_: unlock, reset (it changes the value). A software release is unrelated.

**pending**: Said of a stored change to Hub settings that the running Hub has not confirmed it uses.

_Avoid_: saved, applied (a change record’s outcome, which does not say that the Hub runs the value), draft (not stored yet), pending update (an operating-system package update)

**active**: Said of the Hub settings that the running Hub has loaded and recorded as the version it runs. A command from the local CLI reads the newest stored version, which may still be pending.

_Avoid_: current, live, effective, open (a Condition)

### Installed software and jobs

**provisioner**: A tool or person that installs software or files and records them with the System’s Collector. The provisioner owns its declarations and checks them against the records.

_Avoid_: installer, manager (the holder of a lock on a Hub setting), Fleet (one provisioner, not the role)

**record**: An Application, Service, job, or set of files that a provisioner tells the Collector it installed. The Hub mirrors these optional records.

_Avoid_: Inventory (retired; it named Fleet's declared snapshot), install record, manifest, declaration

**Application**: Software a provisioner recorded with its version and optional upstream. The Collector reports the version the provisioner supplied.

_Avoid_: package, app

**Service**: A long-running program that a provisioner records with its supervisor details. It can also have a health URL and a link to an Application.

_Avoid_: daemon, process

**installed version**: The version a Service runs, from its Docker image tag or linked Application. For a non-Docker Service with an `apt:` or `brew:` source, a fresh package observation takes precedence for the Service only. The Application record keeps the version the provisioner supplied.

_Avoid_: current version, deployed version

**upstream**: Where a Service’s software publishes releases, such as a GitHub repository, npm package, container image repository, or operating system package.

_Avoid_: source (a transcript source), origin, registry (one kind of upstream)

**available update**: A newer upstream release on the installed version’s channel. It appears with the Service and does not raise a Condition.

_Avoid_: outdated, pending update (an operating-system package update), Drift

**package source**: One package manager installation that the Collector checks for pending updates, such as APT or a Homebrew prefix.

_Avoid_: source (a transcript source), manager (the program, not its installation)

**Service stop**: Evidence from a supervisor that a Service stopped. A reboot or a failed health check alone does not count.

_Avoid_: incident, outage, restart event

**job**: A scheduled program that a provisioner records with its scheduler and schedule. The Hub uses its reported runs to detect failures and overdue work.

_Avoid_: cron, task, Backup Job (a backup is a job whose runs report an output file)

**run**: One occurrence of a job, identified by the job and start time. Its result includes the finish time, exit status, and optional output file details.

_Avoid_: execution, invocation, attempt

**Drift**: A recorded file that is missing or whose content differs from the recorded hash. An unreadable file alone does not establish Drift.

_Avoid_: change, diff

### Health and history

**Condition**: A state the Hub identifies for a System that needs attention or action. A Condition can change level while it stays open.

_Avoid_: alert (a level, not the Condition itself), finding, incident

**level**: The urgency of a Condition. A note gives information, a warning calls for action this week, and an alert calls for action now.

_Avoid_: severity, priority, score, notification (delivery, not a level)

**delivery**: The messages for a Condition that reaches alert. One push starts a delivery and a recovery message follows after 10 minutes below alert.

_Avoid_: notification, page, alert (a level, not the message)

**silence**: A temporary pause in delivery for one System. Its Conditions remain visible and still determine its health.

_Avoid_: mute, snooze, acknowledgement

**Last seen**: The most recent time the Hub heard from a System under its token. A rejected Report or a transcript upload can update this time without adding Vitals. The last accepted Report is when the Hub last stored a Report.

_Avoid_: heartbeat (the mechanism, not the fact), uptime (a Vital)

**Activity**: The dashboard history of changes across the fleet or on one System. It places changes such as Condition transitions and Service stops alongside Vitals and Sessions.

_Avoid_: Timeline (retired), Compare (retired), event feed, event log (a Report is never an event)

**monitoring history**: Everything that a System’s Reports left on the Hub. It includes Vitals and their rollups, Harness processes and installs, records, installed versions and updates, Conditions with their deliveries, job runs, and Service stops. Transcripts and Session facts are not part of it.

_Avoid_: telemetry, data alone, history alone (where the transcripts could be meant)

**prune**: The Hub’s hourly deletion of history past its retention window.

_Avoid_: purge (an operator’s deletion of one System), cleanup, expiry

**purge**: An operator’s permanent deletion of what the Hub holds for one unpaired System: its monitoring history, its transcripts, or both. A Service can be purged too, from the local CLI.

_Avoid_: prune (it follows a window), unpair (it keeps the history), delete a System

**preview**: What a shortening or a purge would delete and keep, worked out by the Hub at a stated time. It changes nothing.

_Avoid_: dry run, estimate (its counts are exact at that time), draft (a change that is not stored yet)

### Agent work

**Harness**: An agent program that runs Sessions and writes transcripts, such as Claude Code, Codex, or Antigravity CLI.

_Avoid_: client (a named program with its own token), IDE, model

**Harness install**: One copy of a Harness that the Collector identifies from its files. A System can have several copies with different or unknown versions.

_Avoid_: Harness version (a System can hold several), installation

**Harness process**: A running Harness process whose parent does not belong to the same Harness. One process can run several Sessions.

_Avoid_: Session (the conversation, not the process), agent process

**Session**: One main conversation in a Harness, including its subagents. A Harness run started as a separate program has its own Session.

_Avoid_: conversation (as a synonym), thread, run (a job's run)

**project**: The Git repository of a Session’s working directory, shared across linked worktrees. Outside a repository, the working directory supplies the project name.

_Avoid_: repo, workspace

**subagent**: A child conversation an agent starts inside the same Harness. Its usage counts toward the main Session.

_Avoid_: sidechain, child Session, worker

**session tag**: A line at the start of a prompt that identifies the role, optional review seat, and launching Session of the work it starts.

_Avoid_: tag line, brief header

**role**: The purpose of a Session or subagent, such as implementation or review. A conversation without its own role inherits the nearest one above it.

_Avoid_: agent type (the Harness's own kind for a subagent), job; a database role is unrelated

**review seat**: A named responsibility within a review panel, such as the reviewer who verifies a result.

_Avoid_: reviewer type, lens

**launching Session**: The Session whose agent starts another Session, as identified by the new Session’s tag.

_Avoid_: parent Session (a subagent's parent is a conversation within its Session), child Session

### Session analysis

**transcript**: A file a Harness writes during a Session, including prompts, responses, and tool calls. The Hub can retain its copy after the Harness deletes the original.

_Avoid_: log (a binary's runtime lines), history

**source**: A named Harness directory that a System’s Collector reads for transcript capture. Each name is unique on that System.

_Avoid_: profile, capture target

**generation**: One continuous sequence of content from a transcript file. Replacement, shrinkage, or a mismatch with previously uploaded content starts a new generation.

_Avoid_: version, revision, upload

**request**: One model call by a Session or subagent, with the model and token counts used to estimate its cost.

_Avoid_: turn (a prompt and everything the agent does in reply), message, API call

**burst**: A group of requests in one conversation with gaps of at most five minutes. A longer gap starts a new burst.

_Avoid_: run (a job's run), streak, spell

**Session insight**: The Sessions, subagents, requests, and tool calls that the Hub derives from archived transcripts. The Hub can rebuild this information from the archive.

_Avoid_: analytics, stats, metrics (too broad)

**list-price cost**: An estimate using token counts and model API list prices for the day of use, including subagent requests. If a price is missing, the priced requests give a lower bound and the unpriced requests remain unknown.

_Avoid_: cost (alone, where a subscription's spend could be meant), bill, charge, spend, price (the per-token rate list-price cost is computed from)
