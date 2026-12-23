# Change a Condition limit

Change when a disk, CPU, memory, clock, process, or update Condition appears, for the whole fleet or for one System. The running Hub uses the new limit without a restart. The example lowers the fleet’s disk alert to 88% while `server-2` has a warning of its own.

## Before you start

- [Approve this browser](../hosting/approve-devices.md). A browser that is not approved shows the limits and offers no control.
- Decide who the limit is for. A change to the fleet default reaches every System that does not set that limit itself.

A limit that is too loose can keep an alert from being raised. New limits govern later judgments. Conditions that the Hub already recorded keep their history.

## Change the limit

1. Open **More**, then **Hub settings**, then **Condition limits**.
2. Select **Disk**. From 1024 px, its limits open beside the list. On a narrower screen, they open as a page.
3. Select **Change disk limits**.
4. Under **Fleet default**, set **Alert** to `88`. The dashed mark on the scale is your draft, and the line beside it is the limit in use. The text above the scale says how many Systems the change reaches.
5. If the scale says that two limits are too close, change one of them. Each level must be more than the recovery margin above the one below it. In the example, `server-2` has a warning of 84%, only 4 points below the new alert. Set its **Warning** to `82`.
6. Select **Apply disk limits**. Both edits go to the Hub as one change.

Look for **Active since** with the time and the new values. The label beside each value now names this browser.

**Pending** means that the Hub stored the change and does not use it yet. The line says which values the Hub uses until then. If it stays, [check that the Hub is running](check-the-hub.md).

## Set or reset one System’s limit

1. Under **Show limits for**, choose the System.
2. Open the kind of limit and select its **Change** button.
3. Type a value to set it for this System only. An empty field inherits the fleet default, which it shows in muted text.
4. To drop every value the System sets here that you can edit, select **Reset to inherit**. A managed value stays.
5. Select the button that applies the change. Nothing changes before that.

In the fleet’s editor, **Set for one System** opens the same fields for a System that you choose from its list. If you move through the list with the arrow keys, press Enter or select **Open its fields** to confirm the System.

## Finish a change the Hub refused

A refusal starts with **Not applied**. Nothing changed, and your draft is still there.

| What the page says | What to do |
| --- | --- |
| A System’s limits are too close together | Use one of the suggested values, then apply again. |
| Somebody changed these limits after the page read them | Read the marked fields, which say who changed them and what they were. Apply again if your draft still makes sense. |
| A manager holds the limit | Take it out of your draft, or [release it](#release-a-managed-limit). |
| This browser is no longer approved | Approve it again. |

If the Hub did not answer, the change may have been made. Check the values on the page before you apply again.

A draft stays while you open other pages. The list marks it **not applied**. Reloading the page drops it.

## Release a managed limit

A provisioner can lock a limit. Its label says **managed by** with the provisioner’s name, and it has no field. If you can, change the limit in that provisioner’s configuration document instead.

1. Open the kind of limit. Find the limit under **Managed settings**.
2. Select **Release**, then **Release the lock**.

The value stays as it is, and you can now change it. The provisioner’s next configuration document locks it again unless you remove the limit there.

You can also [set limits on the Hub’s System](../hub/README.md) or [from an MCP client](../integrations/clients.md#set-condition-limits-while-you-provision). The [limits reference](../reference/configuration.md#limits-and-their-defaults) lists every limit and its default.

[Use the dashboard](README.md)
