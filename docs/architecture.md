# Architecture boundaries

## Who owns each fact

A provisioner owns its declarations and compares them with what it recorded. Heimdall stores no declarations. The Collector holds optional installation records and checks them against observations on its own System. It never reads the provisioner’s private records. The Hub mirrors what the Collector reports.

The Collector initiates communication with the Hub. It takes no instructions from the Hub about what to run, observe or record. It never connects to the Hub’s database. Acknowledging an upload tells the Collector what arrived.

Systems sleep, lose connectivity and upgrade separately. Extend Reports additively within a version. Keep retries safe when samples arrive late or in different batches. A missing optional section gives no evidence that the System removed anything.

## Who makes a judgment

The Hub owns persistent fleet history and assigns each Condition its level. A System’s most urgent open Condition determines whether it needs action. Missing evidence alone cannot lower that level or establish recovery. A silence pauses delivery while the Condition remains visible. Trouble with the Hub’s own processing or delivery belongs to the Hub.

The dashboard’s pages, APIs and agent tools share definitions. Each MCP tool and statistics API read uses one database snapshot. Agent tools limit results and count omissions. Read access grants no authority to change Hub state or operate a System.

## What stays private

The dashboard trusts a [private network](hosting/README.md) that only the operator can reach. Its server reads the Hub’s database directly using the Hub’s role. Keep that access on the trusted side of the application.

Process observation excludes command-line arguments and environment variables. Transcript capture requires explicit selection of a source and can include secrets. Ordinary dashboard, API and [insight reader](insight-reader.md) results expose facts about work without exposing the conversations.

## What survives

The Hub keeps captured transcripts as written until explicit deletion. The Hub can rebuild parsed Session facts from the archive. List-price estimates also depend on dated price history. After deletion, derive Session facts and totals only from surviving transcripts. Independent observations such as aggregate Hub capacity history survive.

[Principles](principles.md) · [Glossary](glossary.md)
