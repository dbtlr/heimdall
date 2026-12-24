---
description: "Design contract for the Heimdall dashboard: what leads on each screen, what signals mean, and how to review a change."
---

# Heimdall dashboard design contract

**Show what the fleet is doing on an ordinary day.** An operator should be able to point to a System, see what is running there, tell how recent the evidence is, and recognize what needs action. When something fails, give it priority and a direct path to the evidence. When nothing needs action, give that space back to the work. Reading leads on every screen. An approved browser can also change what the Hub holds, in a dialog over a page that stays still.

Apply these rules to mocks, implementation, and review. They describe the target for new and changed UI, not a claim that every [shipping screen](README.md) already follows them. Use the [glossary](../../docs/glossary.md) for names and the [reference](../../docs/reference/README.md) for how to interpret the Hub’s readings. Following a link should add detail without changing the answer.

## What leads on each screen

On desktop (1024 px and wider), combine Home and Systems in one **Fleet** overview. The heading refers to the monitored fleet, regardless of provisioner. Show these in order:

1. **Summary.** Show reporting and sleeping Systems, Service health, job outcomes, and running Sessions. Give counts in context: “1 of 24 Services down” or “23 up · 1 unknown”. Don't repeat the summary in a second verdict or a row of metric cards.
2. **Exceptions, only when present.** List open alerts before warnings. Leave notes out. Name the subject, System, problem, and duration or last success. Link to the evidence: “View checks”, “View runs”, or the Condition itself. If space is short, show how many more there are and link to all of them.
3. **Systems by default.** Use one row per paired System. Align Last seen, CPU trend and current value, memory, disk, Services, jobs, and active projects. Keep the same Systems and exceptions when switching to the six-hour comparison of CPU and agent activity. This is a view of the board, not a history page.
4. **Supporting detail.** Show today's list-price cost by project, the usual cost by this time when known, recent job outcomes, and disk growth by System and mount. Label forecasts as estimates and use the Hub's limits.

On a phone, keep the short Home briefing, bottom navigation, and safe areas. Open details on demand rather than shrinking the desktop table. At every width, keep the same status, units, time window, and destination for the same fact.

| Question | Where to look |
| --- | --- |
| What is happening on one System? | Its Vitals, processes, records, and open Conditions. Keep unpaired history distinct from the paired fleet. |
| Is a Service up? | Services for status and installed versions. Open the Service for checks, availability, stops, and version history. |
| Did a job run? | Jobs, directly in desktop navigation. Lead with failing or overdue jobs, then show recent outcomes and next due times. |
| Which work coincided with load? | Agents, then the project or Session for requests, models, and cost. Overlap alone does not establish cause. |
| What can wait? | Maintenance for available updates, pending packages, and reboots. Keep warnings and alerts visible with other actionable Conditions. |
| What changed? | Activity for history and pinned moments, or a System's Activity tab. Keep the [old history route](src/routes/timeline.tsx) redirecting to Activity. |
| Can I trust the data? | Show evidence age in place. Link to Hub status for intake, processing, storage, and delivery problems. |

## Keep urgency, evidence, and history separate

**Read the Hub's level.** Alert means act now, warning means act this week, and note means information. A System's health follows its worst open level. Notes alone leave it healthy, however many there are. Old evidence never lowers an open level. Show active silences and failed delivery. A silence holds delivery only. Delivery trouble belongs to the Hub, not to a System.

**Report coverage separately.** Last seen means the Hub heard from a System, not that a check passed. Distinguish no Systems paired, no Report yet, expected sleep, stale readings, and a failed read. Show when retained readings were observed. Never substitute zero for missing data or infer “all healthy” from the absence of warnings and alerts.

**Keep restarts out of attention.** An open Service down Condition wins. Otherwise, show “Up” only with fresh passing checks and “Unknown” without sufficient evidence. Label checks held during sleep as last known. Keep the restart note and filter in Services and stops in Activity. Even repeated restarts add no badge or sort priority. Don't guess whether a stop was intentional.

**Name what you count.** An attention badge counts what needs action in that section. The Services badge counts down Services, not stops or Conditions. Hide a zero attention badge. Keep zero results visible in filters. Don't interchange counts of Conditions, affected Systems, and affected Services.

**Separate deadlines from outcomes.** A job can be overdue before its first run or after a successful run. Show both facts: “Overdue · No run recorded” or “Overdue · Last success yesterday”. A failed backup marks the job and System, not the CPU trace.

**Name the time window.** Running means a Session had a request in the last five minutes, not that a process is alive. Distinguish the Session's lifetime cost from today's cost since the viewer's local midnight. Include completed Sessions in the daily project breakdown. Use the same requests as the daily total. When only some requests have a price, show “At least” with the priced subtotal. When requests exist but none has a price, show “No list price”.

## Use Slate consistently

Reuse a shared component first. Compose it or add an option before creating another. Use Dusk's navy surfaces or Daylight's warm white surfaces. Keep the plum gradient, bridge and star, and cream serif Heimdall wordmark in the header in both themes. The phone tab bar is plum in Dusk. In Daylight it takes the opaque page surface under one fine rule, with no shadow or blur. Its current tab uses link ink, a bolder label, and a heavier icon stroke. Use Inter for interface text and readings. [The stylesheet](src/styles.css) owns the values. Use its semantic tokens, not colors sampled from a mock.

Keep header ink independent of page ink. Give surfaces, borders, focus, links, selection, hover, plot gaps, level marks, labels and text on fills their own roles. Check the rendered combinations, including gradients and translucent fills. Require 4.5:1 for ordinary text and 3:1 for meaningful graphics and focus indicators. Keep status words visible alongside shapes, including when evidence is unknown.

- **Layout.** Use [contentFrame](src/lib/layout.ts). Left-align names and right-align readings. Reserve space for failure labels so columns stay put on refresh. Separate comparable rows with spacing and rules. Use a [card](src/components/ui/card.tsx) for a distinct task such as an inspector, not for each value or inside another card.
- **Type.** Give each desktop destination one visible page title. Start with 24 px semibold for the title, 16 px sentence-case headings, 14 px rows, and 12–13 px supporting text. Use foreground or muted foreground, not `--dim`, for essential qualifiers, times, and actions. Apply tabular figures only to aligned readings and clocks. Inter's tabular hyphen spreads names like `server-1` apart. Reserve monospace for literals such as paths and versions.
- **Status.** Pair words with marks through the [status label](src/components/patterns/status-label.tsx), which uses [ConditionGlyph](src/components/condition-glyph.tsx) and readable ink for each level: red square for alert, orange triangle for warning, amber diamond for note, green ring for cleared, muted hollow ring for unknown. A green dot marks a healthy reporting System. A moon marks expected sleep. Neither hides an open warning or alert.
- **Charts.** Use `--plot` for neutral measurements. On the System page, keep memory dashed and teal (`--series-1`) in both **Overlay** and **Separate** so it stays recognizable when switching layouts. Only a resource's own Condition overrides its color. Reserve `--chart-1` through `--chart-3` for Harnesses. Give Antigravity jade (`--chart-3`) and unknown Harnesses neutral gray (`--harness-other`). Use `--series-*` for other breakdowns, including indigo for the second series. Use `--role-delegated` for delegated work and reserve orchid shades for review. Match CSS and SVG hatching for an unknown seat. Match legend marks to lines and bars. Label units and scales. Distinguish the latest sample from a bucket average.
- **Time.** Reuse the [shared axis components](src/components/axis-track.tsx). Align ticks across lanes. Break lines at gaps. Retain the trace up to sleep and mark the known sleep interval, without shading earlier missing samples as sleep.
- **Navigation.** Use `--link` for navigation and `--select` for choices and pins. An available update is neither a selection nor a Condition. Follow the [Services table](src/components/services-table.tsx) for a single link covering a row, with a visible action and keyboard focus. Give distinct actions separate named targets. Never rely on hover alone.
- **Full-page states.** Mark a page with nothing to show with the [bridge keeper](src/components/keeper-scene.tsx): first setup, no System paired with saved history, page not found, and a page that could not load. While no paired System has sent a first Report, the scene stands in for the readings on Fleet and Home. On the page of each paired System that has not reported, it stands in for that System's readings. Keep the drawing decorative and let the heading and text carry the meaning. Link each action to a real destination. Keep empty filters, failed refreshes, and live incidents plain, including failing alert delivery beside a scene, and keep the readings, navigation, and last successful update in view during a failed refresh. Show a sign-in scene only with a real sign-in flow.
- **Controls.** Use [view links](src/components/patterns/view-links.tsx) for shareable views, an [exclusive choice](src/components/patterns/exclusive-choice.tsx) for a local view, and the [filter dialog](src/components/patterns/filter-dialog.tsx) for narrowing results. Use 12 px labels and a flat 26 px neutral selection inside a 44 px target. Show the choice with weight and ink as well as fill. Keep zero-count choices readable and usable. Only an action that is unavailable takes the disabled look. Give each active filter its own remove button, and add **Clear all** for two or more. Preserve shareable views, filters, and pins in the URL so Back restores context.

## Make a change in a dialog

**Show a control only where this browser can use it.** Wrap each one in [OperatorControl](src/components/operator.tsx), which the Hub's answer opens. A browser that is not approved sees no control, no disabled button, and no hint outside More and Access. While the Hub is unreachable, disable the controls an approved browser had and give the reason in one sentence. Don't report that browser as unapproved.

- **Dialogs, sheets and the side panel.** Open every question and every editor over the page, in the [task dialog](src/components/patterns/task-dialog.tsx). A dialog brings focus to the next action. On a phone it is a sheet as tall as its content, with its buttons at the bottom. On a wider screen a question is a small dialog in the middle. An editor is a panel on the right from 1024 px, with the page readable beside it, and a dialog in the middle below that.
- **Keep the page still.** Nothing on the page moves when a task opens, changes, is refused, or closes. Never swap a button, a field, or a foot for a question, an editor, or an outcome in the same place. The trigger stays where it is and takes the focus back.
- **Write controls.** Give each open task one primary button, named for its result: “Silence for 2h”, not “Save”. Use quiet buttons for the triggers and the way out. Set a lesser command inside a task as underlined text beside what it concerns, with a 44 px target.
- **Values shown once.** Open a code or a token in a dialog of its own, which only its button or Escape closes, never a press outside. Show it in one [bordered panel](src/components/patterns/shown-once.tsx) with its purpose, how long it lasts, and **Copy**, which answers “Copied”. Leave **Copy** out of a code that is typed on another device. Keep it in the state of the page that asked for it. It never enters a URL, storage, a log, or a cached read, and leaving the page drops it. While a code still waits, the page offers to show it again.
- **Destructive actions.** Keep the trigger neutral. Ask once, with a [confirmation](src/components/patterns/confirmation.tsx). Name the subject, what changes, and what stays. A choice that changes what is deleted changes the words of that list, not its rows. Fill only the final button red. Red ink and red marks still mean alert, so a refusal takes the warning mark.
- **Disabled buttons.** Remove the fill and mute the ink. Keep the edge, size, and label. Don't fade the button.
- **Unsaved changes.** Never show a draft as saved. Count what is not saved beside the button that saves it, and offer **Discard**. A failed save keeps the draft.
- **Outcomes.** A change that was made closes its dialog. Say so in a [notice](src/components/patterns/notice.tsx) over the page, which leaves after six seconds. One that says what to do next stays until it is dismissed. The page itself shows what holds now, so nothing depends on reading the notice. A refused change keeps the dialog open, with the reason in a [line above its buttons](src/components/patterns/outcome-line.tsx) and everything that was typed. When the Hub does not answer, keep the dialog open, say that the change may have been made, and show the current state.

## Show the consequence of a setting

**Read a setting on the page, and change it in the editor.** From 1024 px, a setting's inspector stands beside its list and stays in view while the list scrolls. Below that, it is a page of its own with a way back to the list. The address holds which setting is open. Its button opens the editor over it, and the inspector keeps showing the values in force. Leave the page's introduction to the list.

**Pin what decides.** Keep the title at the top of the editor. At its foot, keep the reason for a refusal, how much is not applied, **Discard**, **Close**, and the one primary button. Only the evidence and the fields scroll between them. On a phone, the foot sits on the keyboard while a person types. The inspector's own foot holds only what is still true of the setting, such as a pending change.

- **Drafts.** A dashed edge means “not applied” and nothing else: on a field, on a chart and on the list row. Keep showing the active values in the list, and name the active value under each drafted field. A muted value in an empty field is inherited. Say so, and say when it would follow a draft. Closing the editor or leaving the page keeps the draft, and the inspector says that there is one. Say how far a change to the fleet default reaches under its heading, before it is sent.
- **Pending and active.** A stored change is pending until the running Hub records it. Give it the working mark, say what the Hub goes by until then, and give the Hub's reason if it could not load it. Only the Hub's record makes a change active. Never infer that from a successful request.
- **Origins and locks.** Say who set each value and when. A locked setting shows its value and its manager as text, without a field, and leaves its neighbors editable. An approved device releases it after a question that says what stays and what would lock it again. The button that confirms it is not red, because no value is lost.
- **Limits on a scale.** Draw each level's mark where the level begins, a bracket back to where it recovers, and a labelled line at the active value while another one is drafted or pending. Run note, warning, alert in every list, sentence and row of fields. Show a conflict between two limits on the scale as soon as it is drafted. When limits have no shared scale, say what they mean in a sentence.
- **Refusals.** Start with “Not applied.” Name the System, or the fleet default, and both values. Mark both fields in words and with the warning edge, wherever each value is held, and suggest values that work. A drafted field keeps its dashed edge and its active value. If somebody else changed the settings first, say who, when and from what, show the values as they are now, and keep the draft.
- **Many Systems.** Open the fleet default, the System being edited, and up to three Systems in conflict. Give every other System one line with its own values and a way to open it. The line of any other System in conflict says so.

## Choose the interaction

Extend the existing component for the action first. Prefer a native element when it supplies the required behavior. Use UI SDK for complex interactions.

| Operator action | Start here | Who owns the behavior |
| --- | --- | --- |
| Open a Service or change a shareable view | [Services table](src/components/services-table.tsx), [view links](src/components/patterns/view-links.tsx) or [Agents breakdown](src/components/agents-breakdown.tsx) | A router link preserves the destination in the address. |
| Change what the Hub holds | [OperatorControl](src/components/operator.tsx) around the trigger, then `send` from `useOperator`. Use [`useHubChange`](src/lib/use-hub-change.ts) instead when the dialog closes on its answer and the page must already show what the Hub holds. Keep `send` when the answer itself supplies what the page shows, such as a token or a silence. | The Hub decides. The session asks who this browser is, and the page is read again after a change. |
| Read a list of settings and change one | [List with an inspector](src/components/patterns/list-inspector.tsx), as [Condition limits](src/components/limits-section.tsx) uses it | A router link per row keeps the choice in the address. The inspector shows what is in force, and its button opens the editor in a [task dialog](src/components/patterns/task-dialog.tsx). The feature owns the draft in a [task store](src/lib/setting-drafts.ts), says what the change did, and sends it. |
| Say where a setting came from, who locked it, or that it is a draft | [Source and draft labels](src/components/patterns/source-label.tsx) | The feature supplies the origin, the manager and the count. |
| Say whether a stored setting is in use | [Setting outcomes](src/components/patterns/setting-outcome.tsx) in an outcome line | The Hub's recorded version decides between pending and active. |
| Ask a question or open an editor over the page | [Task dialog](src/components/patterns/task-dialog.tsx) | The dialog primitive manages focus and dismissal. The pattern picks the sheet, the middle, or the side. The feature owns whether it is open. |
| Confirm a destructive change | [Confirmation](src/components/patterns/confirmation.tsx), in a task dialog | The pattern manages the wait and the refusal. The feature supplies the words and the change. |
| Say that a change was made | [Notice](src/components/patterns/notice.tsx) | The pattern shows it over the page and lets it leave. The feature supplies the words. |
| Run a command or remove a filter | [Active filters](src/components/patterns/active-filters.tsx) | A named button invokes the feature's action. |
| Choose one local view | [Exclusive choice](src/components/patterns/exclusive-choice.tsx) | The radio group manages keyboard selection. The feature owns the value. |
| Apply or cancel filters | [Filter dialog](src/components/patterns/filter-dialog.tsx), as [Service filters](src/components/service-filters.tsx) uses it | The dialog primitive manages focus and dismissal. The feature owns the draft and updates the URL when the operator presses **Show**. |
| Reach settings and a few pages from the top bar | [Top bar panel](src/components/patterns/top-bar-panel.tsx), as [desktop More](src/components/more-menu.tsx) uses it | The popover primitive manages focus and dismissal. The feature owns the panel's rows, closes it when a link is followed, and says when the trigger is current. |
| Read evidence | [Status label](src/components/patterns/status-label.tsx), [Condition glyph](src/components/condition-glyph.tsx) and [attention status](src/components/attention-status.tsx) | The feature supplies the recorded fact. Shared components render its mark and words. |

Keep UI SDK component and behavior imports in primitives under `src/components/ui`. The [global stylesheet](src/styles.css) imports `@ui-sdk/core/layer.css` before Tailwind. Compose them in `src/components/patterns`, which the [pattern catalog](src/components/patterns/README.md) lists with an example of each. Keep chart rendering in the existing Recharts adapter. A link and a local choice share one look through [segment-look.ts](src/components/ui/segment-look.ts) while each keeps its own semantics.

## Review the changed paths

1. Trace a failure from the summary to its evidence. Check subject, level, and time. Clear it: the action disappears and the history remains.
2. Try a quiet fleet with several recovered restarts, then a missing check, a sleeping laptop, a job overdue before its first run, and an open alert with old evidence. Check the badge, row, and detail together.
3. Try empty, single, and overflowing lists, long names, and three-digit counts. Reach every omitted item. Tab through the actions and identify states without color.
4. Compare 1024 and 1440 px with 768 and 390 px. If phone behavior or layout changed, check it on a real iPhone. Verify that switching views and returning from detail preserve context.
5. For a change, try a browser that is not approved, an approved one, one revoked while its page is open, and a stopped Hub. Load the page again in each state. For a reader and for an approved browser, nothing may move when the Hub answers. With a stopped Hub, only the reason line may move the page. On the first load after a revocation, only the controls that leave may move it. Refuse a change, lose its answer, and complete each task by keyboard. Measure the page under a dialog as it opens, changes, is refused, and closes: nothing may move. On a phone, focus returns to the button that opened the sheet.
