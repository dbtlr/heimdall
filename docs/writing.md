# Write and review Heimdall documentation

Give the reader one useful result per page. Use the practical instruction rules from ASD-STE100 Simplified Technical English. Keep natural phrasing and Heimdall’s own technical vocabulary. This is a house style, with no formal compliance score.

## Choose where the information belongs

| Reader’s goal | Write | Example |
| --- | --- | --- |
| Learn by completing a first setup | A tutorial with one working path and checkpoints | [Monitor your first System](getting-started/README.md) |
| Complete a specific task | A procedure with prerequisites and recovery | [Pair a System](collectors/pair.md) |
| Understand why something happened | An explanation with a concrete example | [Offline delivery](collectors/offline.md) |
| Look up an exact value or rule | A reference with stable headings | [Configuration](reference/configuration.md) |

Keep the root README focused on what Heimdall does and where to start. Package READMEs guide developers. Link the [user guide](README.md) to tasks and the [reference](reference/README.md) to exact settings. Link to the schema that enforces a payload and explain how to use it. Keep each rule in one place.

## Decide what belongs in shared guidance

Add a [principle](principles.md) only when it resolves a recurring choice. Add an [architecture boundary](architecture.md) when a future change could break an important guarantee without failing a check. State what the rule protects. Update a changed rule in place and keep historical reasoning with the work. The [glossary](glossary.md) defines terms.

## Write a procedure

1. State the result. Name the required account, files, and running components.
2. Put warnings before the action that exposes data, changes an identity, or deletes history.
3. Name the System at each change of location. Put the condition before the action. For example, “If the Service is already installed, run `heimdall-collector service restart`.”
4. Give each numbered step one main action. Use active verbs and present tense. Keep the reason beside the step when it changes what the reader does.
5. Show how to recognize success. Include a first recovery step for a likely failure. Explain what a misleading signal means. For example, **Last seen** can advance after a rejected Report.

Aim for about 20 words in an instruction and 25 in a description. Split a long sentence where the thought changes. Keep the condition with its action. Use the [glossary](glossary.md) consistently, including **System**, **Collector**, **Hub**, and lowercase **dashboard**.

Use sentence case for headings. Start task headings with a verb. Use bold for interface labels and code formatting for exact commands, settings, and output. Use fictional System names and private example addresses. Keep credentials, real Pairing codes, and personal data out of examples.

## Choose a visual that answers a question

If one sentence answers the question, use that sentence. Choose a visual when it makes a relationship, choice, or result easier to see.

| Question | Format | Worked example |
| --- | --- | --- |
| What do I type and what should I see? | Separate input and output blocks | [Record an Application](integrations/provision.md) |
| Where does the file go? | A directory tree for each relevant System | [Configuration files](#show-only-the-relevant-files) |
| Which case applies? | A table with the condition first | [Missing records](integrations/records.md#check-for-missing-records) |
| Which component receives the request? | A Mermaid flowchart | [Read API](integrations/records.md) |
| Which component waits for a reply? | A Mermaid sequence diagram when several components take turns | [Pairing exchange](#show-who-waits-for-a-reply) |

### Separate input from output

Put runnable shell input in a `sh` block without a prompt. Label the following `text` block as expected output. If only part of the output matters, call it an excerpt. Name values that vary.

See the [Application example](integrations/provision.md#record-the-installed-version). The message `Recorded application webapp.` confirms a local write. To verify delivery, [read the record from the dashboard](integrations/records.md).

For HTTP examples, identify the component, method, path, status, and response fields the reader needs. Use valid JSON even for excerpts. State what you omitted. For silent commands, show an independent check.

### Show only the relevant files

Use a `text` block to preserve alignment. This example shows two accounts on different Systems. Each `~` refers to the local account.

**Hub’s System**

```text
~/.config/heimdall/
├── hub.toml
└── dashboard.toml
```

**Monitored System**

```text
~/.config/heimdall/
└── collector.toml
```

The optional `dashboard.toml` changes the dashboard listener. The database URL belongs in `hub.toml`. If only one file matters, give its path in the step.

### Show who waits for a reply

A Pairing code only becomes useful to the Collector when the operator passes it to the new System. The Hub must be listening when the Collector redeems the code.

```mermaid
sequenceDiagram
    participant O as Operator
    participant C as Collector
    participant H as Hub
    O->>H: Issue a code on the Hub's System
    H-->>O: Command with a one-use code
    O->>C: Run command on the new System
    C->>H: POST /api/v1/pair
    H-->>C: System name and token
    C-->>O: Paired as laptop-1.
```

Use short labels and give each arrow a clear direction. Keep JSON and commands outside the diagram. Explain the key relationship in prose for readers without Mermaid. Check a narrow layout and light and dark themes. Use text labels so meaning survives without color.

## Prompts for future agents

### Update documentation with a feature

> Name the affected task. Find its procedure and reference entry before editing. Update the actions, expected results, and exact settings that changed. Link to the existing procedure from related pages. Add a README link only when readers need a new starting point.

### Rewrite a dense section

> Read the glossary, relevant guidance and implementation. Write one task using the pairing guide as a model. Keep warnings where the reader makes a choice. Name the machine and account before each command. Move exceptions and protocol details to reference. Check the old links after the move.

### Review the result

> Follow the steps with only the guide and its links. Flag the first point where you must guess an account, machine, value, or expected result. Find a case where the success check could mislead you. Verify commands, output, defaults, and response fields in isolation. Name the question each visual answers. Render Mermaid and check the arrows against the implementation. Check links and anchors. Report the exact passage, consequence, smallest correction, and any checks you could not run.
