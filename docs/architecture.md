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

[Hub settings](glossary.md#hub-settings) cover four areas: Condition limits, the delivery channel, prices, and the [retention windows](#what-deletes-history). An approved device, a granted client, a provisioner, and the local CLI all change them under the same Hub rules. The running Hub applies a change without a restart, and a restart never undoes one.

### Where a setting lives

The Hub’s database is the one home of every Hub setting. It holds each setting as written, with its origin. It records a lock and its manager separately, so releasing the lock leaves the value and its origin in place. Any other copy is derived. The Hub rewrites it when it starts and when it applies a change, so a copy that an older Hub overwrote is put right.

Startup configuration keeps the database URL, the host, the port, the insight reader, and references to secrets. These stay on the Hub’s System.

Every reader of a Hub setting reads the stored settings. None takes a Hub setting from startup configuration. The running Hub’s delivery pass, Condition passes, price fetch, prune, and delivery test use the active version. A command from the local CLI, such as a delivery test or a price update, uses the newest stored version, because it can run while the Hub is stopped. If the area’s startup inputs were never imported, the command imports them first, except for [prices](#what-an-upgrade-keeps).

Delivery and price fetching can turn on or off while the Hub runs. Whether delivery is on, and the dashboard address in a message’s links, are settings of their own in the delivery area. They are outside the delivery channel, so turning delivery off keeps the stored delivery channel.

### What makes a change valid

One change can edit several settings. The Hub validates the whole configuration that would result, for the fleet default and every System together, in the transaction that stores it. It stores all of the change or none of it. If a new fleet default conflicts with a limit that one System sets for itself, the refusal names that System. The rule crosses areas where one depends on another: a Condition limit is judged from raw Vitals, so its window must end at least one day before their retention does. The Hub refuses a change to either one that breaks this, and names the System and the limit.

A change drafted from the stored settings names the version they were read at. If a newer version is stored by then, the Hub refuses the change and the caller keeps its draft. No edit silently overwrites another. A configuration document names no version. It states what its manager wants whatever is stored, and the rules for initial and managed values decide what it changes.

Each kind of change has its own grant: applying a configuration document, changing Condition limits, changing the delivery channel, changing prices, and changing retention windows. The first covers every setting that a document names, so it needs none of the others, with one exception: a document that [shortens a retention window](#shorten-a-retention-window) needs that grant too. The Hub [enforces and records](#who-may-change-hub-state) these changes like any other, and the dashboard and its MCP tools forward them.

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

An upgrade leaves every value in effect as it was, with one exception: a server or dashboard address that holds the ntfy topic in its path is imported without it. Every reader of the settings sees the dashboard address, and ntfy takes a message at its root. The Hub imports each area’s startup inputs once, as values that can be edited. It does so at the first start after the upgrade, or before the first change to that area if a change comes sooner, so a change made early loses none of them. Prices are the exception: only the Hub’s start imports them, because they can come from its own flags and variables, which a command in another shell cannot see, so a price change before that start is refused. An area’s import never runs again. Retention windows never had startup inputs, so they have no import. Because they are checked against the Condition limits, a change to a window waits for the import of those, or brings it about. Startup sets no Hub setting in that area afterwards, even if an operator clears every stored value. The Hub still accepts the old inputs. If they change, a log warning and a notice on **Hub settings** say that the change has no effect. A provisioner that writes those inputs keeps its imported values and makes later changes with a configuration document.

Migrations for Hub settings only add. An older Hub on the upgraded database works from its startup configuration and leaves the stored settings untouched. They apply again after the next upgrade. An older Hub also prunes by the fixed windows it was built with, 14 and 365 days, so running one deletes what a longer stored window kept. `heimdall-hub settings export` prints the stored settings as TOML, without the secrets.

## What deletes history

The Hub prunes what has outlived its [retention window](glossary.md#hub-settings), about once an hour. An operator can also [purge](glossary.md#health-and-history) an unpaired System, or, from the local CLI, one Service. Nothing deletes a transcript on its own, and no deletion instructs a Collector.

A deletion cannot be undone. A shortened window and a System’s purge can therefore each be previewed, an approved device must review the preview first, and no permission for an ordinary change allows either. The Hub works out every preview, with the same rules that the deletion follows, so the two cannot disagree. A preview is a read and needs no credential.

### Shorten a retention window

Two windows are Hub settings, for the whole fleet. One covers raw Vitals, with the Harness process readings on the same time axis. The other covers the five-minute rollups made from them, disk use included. Rollups are kept at least as long as raw Vitals. Job runs, Service stops, change records, and Hub capacity history have fixed rules of their own.

A change that makes a window shorter than it was is a separate kind of change, however it is asked for: a new value, a cleared one, or a configuration document. The comparison is with the stored value, or with the built-in default where none is stored, so the first change on a Hub can be a shortening too. An approved device or the local CLI can make it. A client needs the grant for exactly that, and needs nothing else to shorten a window through the operator API. Neither the grant for retention windows nor the one for configuration documents includes it. One request that shortens a window and lengthens the other needs both grants. A document needs its own grant as well.

An approved device confirms what it reviewed. Its change names the stored version and the time of the preview. The Hub refuses it if a newer version is stored, or if the preview is more than 10 minutes old or later than the Hub’s clock.

The change deletes nothing itself. The next prune does, by the windows active at that moment, so restoring the longer window first keeps the data. A longer window never brings back what was pruned. Sessions keep their requests, costs, and project, but one can lose its link to the process that ran it, and the preview counts those. If the running Hub has no windows, or cannot confirm that it has the newest stored ones, it prunes no Vitals, records the pass as failed, and tries again at the next one.

Every reader of Vitals follows the active windows and none assumes a length. Where no running Hub has recorded an active version, a reader goes by the stored windows, or the built-in ones where none are stored.

### Purge a System

A purge covers one unpaired System by name. Its scope is the monitoring history, the transcripts with the Session facts derived from them, or both. Transcripts are included only if they are named, and each scope has its own grant. The System’s own Hub settings, and any locks on them, go with the monitoring history, and the preview names them. A purge of the transcripts alone leaves them.

A later purge can still delete the transcripts that an earlier one kept. A System whose monitoring history was purged is known by the transcripts it left, whichever release purged it. If no change record says when, no date is shown.

The Hub checks twice that the caller has the grant, that the System is unpaired, that no Pairing code is waiting for its name, and that the scope it names holds nothing that was not there when the caller reviewed it. It compares what was uploaded and set, not what the Hub derives from that, so a Session parsed since then from a transcript that was already there is no reason to refuse. Neither is what a prune removed meanwhile. The first check comes before the answer, and a request that fails it is refused and starts nothing. The second is in the transaction that deletes. A purge that fails there has already started, so it deletes nothing and ends as `failed`.

While a purge deletes, the prune leaves that System’s Vitals, job runs and Service stops to a later prune and still prunes the other Systems.

A purge can outlast a request, so the answer says that it started. Every purge of a System leaves a change record, from the local CLI too. The record says `unknown` until the purge ends. The transaction that deletes everything also records `applied`, so the record is true whatever stops the Hub. A purge that did not commit deleted nothing. The Hub records it as `failed` when it stops or next starts, or within about 30 seconds after the database has ended what the purge was doing.

A purge that keeps Sessions keeps their costs and their project. The Hub finds a Session’s repository through the Harness processes seen in its directory, so before it deletes those it stores each directory’s repository. Those links go with the transcripts.

## What stays private

The dashboard trusts a [private network](hosting/README.md) that only the operator can reach. Its server reads the Hub’s database directly using the Hub’s role. Keep that access on the trusted side of the application.

The Hub stores only hashes of the tokens and codes it issues. One appears only in the answer that issues it, never in a read, log, error, or diagnostic.

The [delivery channel](glossary.md#hub-settings)’s topic and access token are the exception, because the Hub must send them to ntfy. The Hub stores them encrypted, with a key that stays on its own System and never enters the database. The database alone, or a backup of it, cannot reveal them. They can be entered but never read back, and rotating one is an ordinary change that replaces it. A change to the server must enter the topic and the access token again, so a stored secret is never sent to a server that it was not entered for. A read says only whether each one is set, and no read, log, error, or diagnostic shows its value. A provisioner can instead keep a secret in a file on the Hub’s System. Startup configuration names that file, and a configuration document can say only that the channel uses it. No client can point the Hub at a file of its choosing. The Hub reads the file when it sends and never stores the secret.

The database and its backups hold the query of a price list’s address as typed, while reads and change records show `?…` in its place. Logs name only the list’s host. `heimdall-hub settings export` leaves the query out and adds a comment that says to add it.

Process observation excludes command-line arguments and environment variables. Transcript capture requires explicit selection of a source and can include secrets. Ordinary dashboard, API and [insight reader](insight-reader.md) results expose facts about work without exposing the conversations.

## What survives

The Hub keeps captured transcripts as written until explicit deletion. The Hub can rebuild parsed Session facts from the archive. List-price estimates also depend on dated price history. After deletion, derive Session facts and totals only from surviving transcripts. Independent observations such as aggregate Hub capacity history survive. Change records survive a System’s purge. A System’s own Hub settings, and any locks on them, survive unpairing and go with a [purge of its monitoring history](#purge-a-system).

[Principles](principles.md) · [Glossary](glossary.md)
