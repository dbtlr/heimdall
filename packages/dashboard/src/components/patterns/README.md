---
description: "The dashboard's shared controls: which pattern answers each operator action, where its example lives, and how to test and upgrade UI SDK."
---

# Dashboard pattern catalog

Use this catalog before you add a control. Find the operator's action, then extend the pattern that answers it. The [design contract](../../../DESIGN.md) sets the look and the signals. The [dashboard agent guide](../../../AGENTS.md) covers UI SDK behavior and upgrades.

## Find the pattern for an action

| Operator action | Pattern | Semantics | Example |
| --- | --- | --- | --- |
| Change a shareable view, such as a range or a kind | [View links](view-links.tsx) | Router links. `aria-current` marks the view in force. Back restores the last view. | `ViewLinksExample`, [range picker](../range-picker.tsx), [Activity kinds](../activity-filters.tsx) |
| Choose one local view, such as what a list shows | [Exclusive choice](exclusive-choice.tsx) | A radio group with one tab stop. The arrow keys move the choice. | `ExclusiveChoiceExample`, [Session Trace](../session-trace.tsx) |
| Choose one of a few that need explaining | [Exclusive choice](exclusive-choice.tsx) with a `hint` on each option | The same radio group, one option under another. Each hint describes its radio, and the whole row is the target. | `ExplainedChoiceExample`, [price source](../price-source-inspector.tsx) |
| Narrow a list, then apply or cancel | [Filter dialog](filter-dialog.tsx) | A modal dialog. Each group of choices is a toggle group. The feature keeps a draft and updates the URL only when the operator presses **Show**. | `FilterPatternsExample`, [Services filters](../service-filters.tsx) |
| Remove one filter, or all of them | [Active filters](active-filters.tsx) | A named button for each filter. Two or more filters add **Clear all**. Keyboard removal moves focus to the next filter, or to the previous one at the end. After the last removal or **Clear all**, focus goes to the control supplied in `filterRef`. | `FilterPatternsExample` |
| Reach this device's settings and a few pages from the top bar | [Top bar panel](top-bar-panel.tsx) | An icon button with a name opens a panel beside it and leaves the page usable. Escape, a press outside and focus leaving close it, and focus returns to the button. `aria-current` marks the button while one of its pages is open. | `TopBarPanelExample`, [desktop More](../more-menu.tsx) |
| Show a control only to a browser that can use it | [OperatorControl](../operator.tsx) | Takes no space for a reader. Its child gets the reason to show while the Hub cannot be reached, and disables itself with it. Wrap the trigger, never a code or a token. | `OperatorExample` |
| Finish a task, or open one | `BUTTON_LOOKS` from [button look](../ui/button-look.ts) on a native button | `primary` once for each open task, `quiet` for triggers and the way out, `danger` only to confirm. `disabled` removes the fill. Use `aria-disabled` while a command waits for its own answer, so it keeps focus. | `ButtonLooksExample` |
| Choose any number of things, then save them | [Checkbox](../ui/checkbox.tsx) in a `Field` | The label and its hint are part of the target. The feature keeps the draft, says how much of it is not saved, and saves it with one button. | [A client’s grants](../access-clients.tsx) |
| Type a name or a code | [Text field](text-field.tsx) | A visible label, a hint, and an error that replaces the hint and is read out. It takes no `name`, so an early submit cannot put a code in the URL. | `TextFieldExample` |
| Edit a setting's value | [Text field](text-field.tsx) with `unit`, `isDraft` and `fact` | `unit` stands inside the field and describes it. A dashed edge marks a value that is not applied. `fact`, such as the active value, stays above an error. `isRefused` marks a field whose error stands beside it, and `aria-describedby` ties that error to it. `isInline` puts the label before a short field and `fact` after it. | `SettingFieldExample`, [limit fields](../limit-fields.tsx), [price fields](../price-fields.tsx), [retention windows](../retention-inspector.tsx) |
| Type a secret that is never shown again | [Text field](text-field.tsx) with `type="password"` and no `value` | The field keeps its own text, so the secret never reaches the markup. A new `key` empties it. The feature says that one is entered instead of showing it. | `SecretFieldExample`, [delivery fields](../delivery-fields.tsx) |
| Open one of a list of settings, and change it | [List with an inspector](list-inspector.tsx) | `ListInspector` puts the inspector beside the list from 1024 px and in its place below that. Each `InspectorRow` is one router link that covers the row, so the address holds the choice. `Inspector` shows what is in force. It pins its title and its foot and scrolls between them. `InspectorTrigger` in the title row, or in the foot on a phone, opens the `SettingEditor`: a side task dialog with the evidence, the fields and `EditBar`, which keeps the reason for a refusal, the draft count, **Discard**, **Close** and the one primary button in view. `opener` takes the focus back, and `heading` does if the change removed it. `isRevoked` keeps the reason and the draft and takes the primary button away. `RestBar` is the inspector’s own foot. It holds only what is still true: a pending change, a `draft` that was left, and why controls are disabled. A control that removes itself gives its focus to what stands around it with `useAround`. `link` stands in the title row at every width, `isPlain` leaves out the selection’s edge, and `isWide` keeps the trigger in the foot on desktop too. | `ListInspectorExample`, [Condition limits](../limits-section.tsx), [Delivery](../delivery-section.tsx), [Prices](../prices-section.tsx), [Retention](../retention-section.tsx) |
| See where a value came from, who locked it, or that it is a draft | [Source label and draft label](source-label.tsx) | Words in a quiet label. A lock replaces the origin and names the manager. The dashed label is a draft, in the words of `notApplied`. | `SourceLabelExample` |
| End a manager’s lock on a setting | [Setting lock](setting-lock.tsx), in a “Managed settings” part of the inspector | A row with the manager and **Release**, which asks in a dialog through a confirmation. The feature says what stays, sends the release, and says in a notice what came of it. | [Condition limit locks](../limit-locks.tsx), [Delivery](../delivery-inspector.tsx) |
| Learn why a changed setting is not in use | `pendingOutcome` and `refusedOutcome` from [setting outcome](setting-outcome.tsx), in an outcome line | Pending has the working mark until the Hub records the change, or the warning mark with the reason it could not load it. A refusal starts “Not applied.” and stands in the foot of the editor. Once the Hub records a change, [`useMadeNotice`](../../lib/use-made-notice.ts) says so in a notice. | `SettingOutcomeExample` |
| Learn that somebody else changed a setting under an open draft | `DraftNotice` from [setting outcome](setting-outcome.tsx) above the fields | A status region that stays rendered and empty while the form is open, so a screen reader hears the notice once and focus stays in the field. The feature says who, when and from what, and that the draft is kept. | [Limit outcomes](../limit-outcomes.tsx), [price source](../price-source-inspector.tsx) |
| Ask a question or open an editor over the page | [Task dialog](task-dialog.tsx) | A modal dialog: a sheet on a phone, in the middle from 640 px, and with `placement="side"` on the right from 1024 px. The title and `foot` stay in view while the rest scrolls. `TaskButtons` puts the way out first and the one primary button last. `isHeld` keeps it open while a change is out, and `isKept` leaves out the press outside and the swipe, for a value shown once. The page under it stays still, and focus returns to the trigger or to the first of `returnTo` that is on the page. Render it outside the `OperatorControl` around its trigger, so a browser revoked meanwhile keeps it. A question from an editor is a second dialog on top. | `TaskDialogExample`, [pricing another model](../price-another-model.tsx), [setting editors](list-inspector.tsx) |
| Confirm a destructive change, or one that needs a question first | [Confirmation](confirmation.tsx) | A task dialog, opened by the button with `useConfirmation().trigger`. The button stays where it is. **Cancel** or Escape closes the question alone, and `returnTo` takes the focus after a change that removes the trigger. It holds both buttons while it waits, closes once the change is made, and stays open with a refusal. For a change that loses nothing, `isDestructive={false}` gives the final button the `primary` look. `lead` stands above the lists, and `changesTitle` heads the first one. A draft that says what it would do uses the same `FactLists`. `settlesMs` ignores a confirming press that comes with the question, such as the second of a double tap. `onRefused` closes the question and hands a refusal to the feature, for an editor under it that says why and keeps the draft. `outcome` says a refusal in the feature’s own words. `operation` names what the final button asks the Hub for. While the Hub is away, the question says so, holds that button, and sends nothing. | `ConfirmationExample`, [releasing a lock](../limit-locks.tsx), [shorter retention](../retention-inspector.tsx), [purging a System](../retired-inspector.tsx) |
| Copy a code or a token shown once | [Shown once](shown-once.tsx) | A labelled group for a task dialog of its own, with `isKept`, so only its button or Escape closes it. **Copy** answers “Copied” on the button and to a screen reader. On plain HTTP it copies the selected text. | `ShownOnceExample` |
| Learn that a change was made, or that a command without a dialog failed | `notify` from [notice](notice.tsx) | A message over the page. One that only confirms leaves after six seconds. One with a `detail`, which says what to do next, and one that failed or may have, stay until **Dismiss**. The page itself shows what holds now. | `NoticeExample`, [delivery](../delivery-inspector.tsx) |
| Learn what a command is doing, or why it was refused | [Outcome line](outcome-line.tsx) | A status region that stays rendered, so a screen reader hears each outcome. In a dialog it stands above the buttons. `reserve` keeps the button below it still. | `OutcomeLineExample` |
| Read a status | [Status label](status-label.tsx) | The shared mark beside a visible word. The word takes the level's readable ink, or muted ink for a fact that asks for no action. `asleep` shows the moon of expected sleep and `unpaired` a dashed ring, each with muted words. | `StatusLabelExample`, [Services table](../services-table.tsx), [Doctor](../doctor.tsx), [Condition detail](../condition-detail.tsx) |
| Pick a key of a chart to filter a list | A router link per key, as the [Agents breakdown](../agents-breakdown.tsx) uses | The pick lives in the URL. `aria-current` marks the picked key. A long name wraps. | [Agents breakdown](../agents-breakdown.tsx) |
| Show a filter kept in the URL | `FilterPillLabel` from [filter pill](filter-pill.tsx), inside a router link | The link removes the filter and names that action. | [Agents Sessions](../agents-sessions.tsx) |
| Open a Service, a Condition or a System | A router link, such as the [Services table](../services-table.tsx) row | Native navigation. The row shows where the link goes, such as **View checks**, without hover. | — |

The examples live in [examples.tsx](examples.tsx). Open `/dev/patterns` on the development server to try them. A production build answers 404 at that path and leaves the examples out.

## Keep each layer to its job

- **Primitives** in [`../ui`](../ui) are the only modules that import UI SDK components and behaviors. The [global stylesheet](../../styles.css) imports `@ui-sdk/core/layer.css` before Tailwind. Each one applies Heimdall's tokens and owns keyboard, focus and dismissal. [segment-look.ts](../ui/segment-look.ts) and [button-look.ts](../ui/button-look.ts) hold looks that native elements share without loading UI SDK. The first is the compact choice look that links and the segmented control share: a 44 px target, a flat 26 px selection, 12 px labels and a weight change.
- **Patterns** in this directory compose primitives into one named interaction. They take data and callbacks. They do not read the URL or the database, and they never send a change themselves. A draft that outlives its page is the feature's, in a [task store](../../lib/setting-drafts.ts). A pattern made of native buttons may move focus to a neighboring button or a control supplied by the caller before removing the focused button.
- **Type and figures.** A page title is 24 px, a section heading 16 px in sentence case, a row 14 px and supporting text 12–13 px. Use tabular figures only on aligned readings and clocks, never on a name. Set versions, paths and other literals in monospace.
- **Features** supply rows, counts, labels and URL state. They choose a pattern and keep domain rules, such as what a filter matches.

Lint enforces the import rule. [The boundary test](../../../scripts/import-boundary.test.ts) proves that a pattern, a feature, a route, a server module or a test outside `ui` fails when it imports UI SDK. It also proves that a primitive fails when it imports a package root, an internal or compiled path, or the agent bridge.

## Test a pattern

1. Add focused cases to [patterns.test.tsx](../ui/patterns.test.tsx), or to [change-patterns.test.tsx](../ui/change-patterns.test.tsx) for a pattern that carries a change. Both files sit in `ui` because only that directory may import the test-only agent bridge. Drive each control by keyboard or pointer, and with an agent step that names it.
2. Check what the test document cannot show in a real browser. Serve a production build of the [sample fleet](../../../README.md#seed-a-scratch-database), then run the control check. It covers server rendering, focus return, the URL and Back, a touch sheet, right to left, 44 px targets and 4.5:1 text in both themes at four widths.

   ```sh
   bun packages/dashboard/scripts/check-controls.ts http://127.0.0.1:3000
   ```

3. Measure what the changed routes load, before and after the change.

   ```sh
   bun packages/dashboard/scripts/measure-routes.ts http://127.0.0.1:3000
   ```

## Upgrade UI SDK

The two packages, the lockfile, the skill copy and the agent guide change together in one pull request.

1. From the repository root, change both exact pins in one command. If a release-age policy blocks the install, stop and ask. Do not change the policy.

   ```sh
   (cd packages/dashboard && bun add --exact @ui-sdk/react@<version> @ui-sdk/core@<version>)
   ```

2. Read the new Quick Start in `packages/dashboard/node_modules/@ui-sdk/react/docs/llms.txt`. Compare the skill and the license with the copies in `skills/`. Carry any local edit forward first.
3. Replace the whole skill tree, so files the release removed also go.

   ```sh
   rm -r skills/ui-sdk
   cp -R packages/dashboard/node_modules/@ui-sdk/core/skills/ui-sdk skills/ui-sdk
   cp packages/dashboard/node_modules/@ui-sdk/core/LICENSE skills/ui-sdk.LICENSE
   ```

4. Update [the dashboard agent guide](../../../AGENTS.md) if the Quick Start changed its advice. Check that `.agents/skills/ui-sdk` and `.claude/skills/ui-sdk` still link to `../../skills/ui-sdk`.
5. Run `bun run verify`, the control check and the route measurement. The [setup check](../../../scripts/ui-sdk-setup.test.ts) fails on a pin, version, skill file, link or guide instruction that drifted.
