# Architecture boundaries

## Who owns each fact

A provisioner owns its declarations and compares them with what it recorded. Heimdall stores no declarations. The Collector holds optional installation records and checks them against observations on its own System. It never reads the provisioner’s private records. The Hub mirrors what the Collector reports.

The Collector initiates communication with the Hub. It takes no instructions from the Hub about what to run, observe or record. It never connects to the Hub’s database. Acknowledging an upload tells the Collector what arrived.

Systems sleep, lose connectivity and upgrade separately. Extend Reports additively within a version. Keep retries safe when samples arrive late or in different batches. A missing optional section gives no evidence that the System removed anything.

## Who makes a judgment

The Hub owns persistent fleet history and assigns each Condition its level. A System’s most urgent open Condition determines whether it needs action. Missing evidence alone cannot lower that level or establish recovery. A silence pauses delivery while the Condition remains visible. Trouble with the Hub’s own processing or delivery belongs to the Hub.

The dashboard’s pages, APIs and agent tools share definitions. Each MCP read tool and statistics API read uses one database snapshot. Agent tools limit results and count omissions.

## Who may change Hub state

Reading needs no credential on the trusted network and gives no authority to make changes. The local CLI is the root of trust. It works directly on the database, so it can issue an approval code or revoke a device or client while the Hub and dashboard are stopped. An [approved device](glossary.md#authority-to-change-hub-state) can make every change in the [operator API](reference/http.md#operator-api) except one: it cannot [apply a configuration document](#what-a-provisioner-can-set). A client can make only the changes it is granted, and can never approve devices or manage clients.

The Hub alone enforces permission for that API, in the transaction that makes the change. Provisioners call the Hub directly. The dashboard forwards a browser’s change or an MCP client’s call with that caller’s own credential, and never writes to the database. Hiding a control is not enforcement. Browsers send cookies unprompted, so the dashboard also checks that a browser’s change came from its own pages.

The Hub records who made each change, what it was, its target, when, and the outcome. A change affects Hub state only, except a delivery test, which sends one message through the Hub’s own channel. No change instructs a Collector. An approval code and a Pairing code cannot stand in for each other.

## Who sets a Hub setting

[Hub settings](glossary.md#hub-settings) cover three areas: Condition limits, the delivery channel, and prices. An approved device, a granted client, a provisioner, and the local CLI all change them under the same Hub rules. The running Hub applies a change without a restart, and a restart never undoes one.

### Where a setting lives

The Hub’s database is the one home of every Hub setting. It holds each setting as written, with its origin. It records a lock and its manager separately, so releasing the lock leaves the value and its origin in place. Any other copy is derived. The Hub rewrites it when it starts and when it applies a change, so a copy that an older Hub overwrote is put right.

Startup configuration keeps the database URL, the host, the port, the insight reader, and references to secrets. These stay on the Hub’s System.

Every reader of a Hub setting reads the stored settings. None takes a Hub setting from startup configuration. The running Hub’s delivery pass, Condition passes, price fetch, and delivery test use the active version. A command from the local CLI, such as a delivery test or a price update, uses the newest stored version, because it can run while the Hub is stopped. If the area’s startup inputs were never imported, the command imports them first, except for [prices](#what-an-upgrade-keeps).

Delivery and price fetching can turn on or off while the Hub runs. Whether delivery is on, and the dashboard address in a message’s links, are settings of their own in the delivery area. They are outside the delivery channel, so turning delivery off keeps the stored delivery channel.

### What makes a change valid

One change can edit several settings. The Hub validates the whole configuration that would result, for the fleet default and every System together, in the transaction that stores it. It stores all of the change or none of it. If a new fleet default conflicts with a limit that one System sets for itself, the refusal names that System.

A change drafted from the stored settings names the version they were read at. If a newer version is stored by then, the Hub refuses the change and the caller keeps its draft. No edit silently overwrites another. A configuration document names no version. It states what its manager wants whatever is stored, and the rules for initial and managed values decide what it changes.

Each kind of change has its own grant: applying a configuration document, changing Condition limits, changing the delivery channel, and changing prices. The first covers every setting that a document names, so it needs none of the others. The Hub [enforces and records](#who-may-change-hub-state) these changes like any other, and the dashboard and its MCP tools forward them.

### When a change takes effect

A stored change is pending until the running Hub loads that version, or a later one, and records it as the one it runs. Then the change is active. Storing a value is no evidence that the Hub uses it, so a pending change always reads as pending. If the Hub could not load it, the reading says why.

A change through the operator API is active before its answer returns, unless the Hub cannot load or record the version: the answer then says `active: false` and gives the problem. The running Hub picks up a change from the local CLI within seconds. New limits govern later judgments only. Past Condition transitions stay as they were.

### What a provisioner can set

Any provisioner can apply a configuration document, through the operator API or with `heimdall-hub settings apply`. Both follow the same Hub rules and answer with each setting’s origin, its manager if it has one, and whether it is active. Only a client with that grant or the local CLI applies one. An approved device does not, because a manager needs a name that stays the same.

The manager is a name: the calling client’s name, or the name given to the local CLI. The same name is the same manager through either route. Revoking a client leaves its locks in place until they are released, and a client created later with that name is that manager. The Hub keeps the resulting settings and not the document, so the provisioner still owns its declarations.

- **An initial value is a starting point.** It applies where no value was ever stored, or where the stored value is still the same manager’s unedited initial value. It never replaces an operator’s edit. Clearing a value is an edit, so a value that an operator cleared stays cleared.
- **A managed value is locked.** It replaces an unmanaged value, and nobody else can change it until the lock is released. No grant overrides a lock, and neither does an approved device.

A lock covers exactly the field and the scope that the document names. A System can still set its own limit where only the fleet default is managed. The delivery channel is the one exception. Managing it locks the server, topic, and token together, so a secret is never sent to a server that its manager did not choose. That lock leaves out whether delivery is on and the dashboard address. A document locks either one only by naming it.

A document states its manager’s whole managed set. A setting that the manager held before and now omits is released, and it keeps its value. If a document manages a setting that another manager holds, the Hub refuses the whole document and names the holder. No client can take over a lock. An approved device or the local CLI can release one, after a confirmation, and the Hub records the release.

### What an upgrade keeps

An upgrade leaves every value in effect as it was, with one exception: a server or dashboard address that holds the ntfy topic in its path is imported without it. Every reader of the settings sees the dashboard address, and ntfy takes a message at its root. The Hub imports each area’s startup inputs once, as values that can be edited. It does so at the first start after the upgrade, or before the first change to that area if a change comes sooner, so a change made early loses none of them. Prices are the exception: only the Hub’s start imports them, because they can come from its own flags and variables, which a command in another shell cannot see, so a price change before that start is refused. That import never runs again. Startup sets no Hub setting in that area afterwards, even if an operator clears every stored value. The Hub still accepts the old inputs. If they change, a log warning and a notice on **Hub settings** say that the change has no effect. A provisioner that writes those inputs keeps its imported values and makes later changes with a configuration document.

Migrations for Hub settings only add. An older Hub on the upgraded database works from its startup configuration and leaves the stored settings untouched. They apply again after the next upgrade. `heimdall-hub settings export` prints the stored settings as TOML, without the secrets.

## What stays private

The dashboard trusts a [private network](hosting/README.md) that only the operator can reach. Its server reads the Hub’s database directly using the Hub’s role. Keep that access on the trusted side of the application.

The Hub stores only hashes of the tokens and codes it issues. One appears only in the answer that issues it, never in a read, log, error, or diagnostic.

The [delivery channel](glossary.md#hub-settings)’s topic and access token are the exception, because the Hub must send them to ntfy. The Hub stores them encrypted, with a key that stays on its own System and never enters the database. The database alone, or a backup of it, cannot reveal them. They can be entered but never read back, and rotating one is an ordinary change that replaces it. A change to the server must enter the topic and the access token again, so a stored secret is never sent to a server that it was not entered for. A read says only whether each one is set, and no read, log, error, or diagnostic shows its value. A provisioner can instead keep a secret in a file on the Hub’s System. Startup configuration names that file, and a configuration document can say only that the channel uses it. No client can point the Hub at a file of its choosing. The Hub reads the file when it sends and never stores the secret.

The database and its backups hold the query of a price list’s address as typed, while reads and change records show `?…` in its place. Logs name only the list’s host. `heimdall-hub settings export` leaves the query out and adds a comment that says to add it.

Process observation excludes command-line arguments and environment variables. Transcript capture requires explicit selection of a source and can include secrets. Ordinary dashboard, API and [insight reader](insight-reader.md) results expose facts about work without exposing the conversations.

## What survives

The Hub keeps captured transcripts as written until explicit deletion. The Hub can rebuild parsed Session facts from the archive. List-price estimates also depend on dated price history. After deletion, derive Session facts and totals only from surviving transcripts. Independent observations such as aggregate Hub capacity history survive. Change records survive a System’s purge. A System’s own Hub settings, and any locks on them, survive unpairing and go with its purge.

[Principles](principles.md) · [Glossary](glossary.md)
