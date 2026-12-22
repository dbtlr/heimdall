# Architecture boundaries

## Who owns each fact

A provisioner owns its declarations and compares them with what it recorded. Heimdall stores no declarations. The Collector holds optional installation records and checks them against observations on its own System. It never reads the provisioner’s private records. The Hub mirrors what the Collector reports.

The Collector initiates communication with the Hub. It takes no instructions from the Hub about what to run, observe or record. It never connects to the Hub’s database. Acknowledging an upload tells the Collector what arrived.

Systems sleep, lose connectivity and upgrade separately. Extend Reports additively within a version. Keep retries safe when samples arrive late or in different batches. A missing optional section gives no evidence that the System removed anything.

## Who makes a judgment

The Hub owns persistent fleet history and assigns each Condition its level. A System’s most urgent open Condition determines whether it needs action. Missing evidence alone cannot lower that level or establish recovery. A silence pauses delivery while the Condition remains visible. Trouble with the Hub’s own processing or delivery belongs to the Hub.

The dashboard’s pages, APIs and agent tools share definitions. Each MCP read tool and statistics API read uses one database snapshot. Agent tools limit results and count omissions.

## Who may change Hub state

Reading needs no credential on the trusted network and gives no authority to make changes. The local CLI is the root of trust. It works directly on the database, so it can issue an approval code or revoke a device or client while the Hub and dashboard are stopped. An [approved device](glossary.md#authority-to-change-hub-state) can make every change in the [operator API](reference/http.md#operator-api). A client can make only the changes it is granted, and can never approve devices or manage clients.

The Hub alone enforces permission for that API, in the transaction that makes the change. Provisioners call the Hub directly. The dashboard forwards a browser’s change or an MCP client’s call with that caller’s own credential, and never writes to the database. Hiding a control is not enforcement. Browsers send cookies unprompted, so the dashboard also checks that a browser’s change came from its own pages.

The Hub records who made each change, what it was, its target, when, and the outcome. A change affects Hub state only, except a delivery test, which sends one message through the Hub’s own channel. No change instructs a Collector. An approval code and a Pairing code cannot stand in for each other.

## What stays private

The dashboard trusts a [private network](hosting/README.md) that only the operator can reach. Its server reads the Hub’s database directly using the Hub’s role. Keep that access on the trusted side of the application.

The Hub stores only hashes of tokens and codes. A token or code appears only in the answer that issues it, never in a read, log, error, or diagnostic.

Process observation excludes command-line arguments and environment variables. Transcript capture requires explicit selection of a source and can include secrets. Ordinary dashboard, API and [insight reader](insight-reader.md) results expose facts about work without exposing the conversations.

## What survives

The Hub keeps captured transcripts as written until explicit deletion. The Hub can rebuild parsed Session facts from the archive. List-price estimates also depend on dated price history. After deletion, derive Session facts and totals only from surviving transcripts. Independent observations such as aggregate Hub capacity history survive. Change records survive a System’s purge.

[Principles](principles.md) · [Glossary](glossary.md)
