# Send alerts through ntfy

The Hub sends alert messages to one ntfy topic. Delivery is off until you set it up. Notes and warnings remain visible in the dashboard. You can set up, change, and turn off delivery while the Hub runs.

## Connect the topic

Subscribe to a private topic in ntfy first. Use a topic you control. On a public server with no access token, anyone who knows the topic name can read the messages. Use the final address of the ntfy server, without the topic, because the Hub rejects redirects.

**Alerts that are already open can send as soon as delivery is on.**

### From the dashboard

1. In an [approved browser](../hosting/approve-devices.md), open **More**, then **Hub settings**, then **Delivery**. On a phone, select **ntfy channel** too.
2. Select **Set up delivery**.
3. Enter the ntfy server, the topic, and a dashboard address that your receiving device can open privately. Enter an access token only if the server asks for one. The topic and the token are hidden as you type, and nothing ever shows them again.
4. Select **Turn delivery on**. The dialog closes, and a notice says where alerts go.
5. On the **Delivery** card, select **Send test message**. On a phone, select **‹ Delivery** to return to the card. Check that **Heimdall test** arrived on your device and that its link opens the dashboard.

### From the command line

Run these commands on the Hub’s System, as the account that runs the Hub. Start the Hub once first, so that it has [imported `[delivery]`](../reference/configuration.md#where-delivery-in-hubtoml-applies). A secret is never an argument, because other processes on the System can see those.

1. Set the channel and turn delivery on. Replace the example addresses. The command asks for the topic.

   ```sh
   heimdall-hub delivery set --server https://ntfy.example --topic-from - \
     --dashboard https://dashboard.example --on
   ```

2. If the server requires an access token, store it.

   ```sh
   heimdall-hub delivery set --token-from -
   ```

3. Send a test message.

   ```sh
   heimdall-hub delivery test
   ```

   The versions vary in this expected output.

   ```text
   Sent a test message through ntfy.example, by version 3 of the stored delivery settings.
   ```

4. Open **Heimdall test** on your device. Check that its link opens the dashboard.

In a script, pipe the secret to `--topic-from -` or `--token-from -`, or name a file that holds it instead of `-`. The command reads the file once and stores the secret encrypted.

## Change the channel

On the dashboard, select **Change channel**. An editor opens over the page. An empty topic or token field keeps what is set. A dashed edge marks what is not applied yet. On the command line, name only what changes.

| To | Dashboard | Command |
| --- | --- | --- |
| Replace the access token | Enter it under **New access token**, then select **Replace access token** | `heimdall-hub delivery set --token-from -` |
| Remove the access token | **Remove the token** | `heimdall-hub delivery set --remove-token` |
| Replace the topic | Enter it under **New topic**, then select **Replace topic** | `heimdall-hub delivery set --topic-from -` |
| Use another ntfy server | Enter its address with the topic and token, then select **Change ntfy server** | `heimdall-hub delivery set --server https://ntfy.example --topic-from topic.txt --token-from token.txt` |
| Change where links lead | **Dashboard address** | `heimdall-hub delivery set --dashboard https://dashboard.example` |

**A new server needs the topic again, and the token if one is set.** The Hub never sends a stored secret to a server that it was not entered for. It refuses the change and says which one is missing.

**Never put the topic in an address.** The Hub refuses a dashboard address whose path holds the topic, because every reader can see that address. It cannot check a topic that you keep in a local file.

On the dashboard, a change waits for alert messages that the Hub is already sending, so a slow ntfy server can delay it. Once a notice says that the change was made, no alert goes out on the old channel. A change from the command line waits for nothing. It applies from the next delivery pass, which starts within 30 seconds if no pass is running. A pass that is already sending finishes on the old channel, and the next one starts 30 seconds after it ends.

Replacing a token ends the Hub’s use of the old one with the first message after the change applies. Revoke the old token on the ntfy server too. [Send a test](#test-delivery-again) after every change.

If a value says **Managed by** a name, a provisioner has locked the channel. Change it in that provisioner’s [configuration document](../integrations/provision.md#manage-the-delivery-channel), or select **Release** under **Managed settings**. The command is `heimdall-hub settings release delivery.channel`. The provisioner’s next document locks it again unless you remove the channel there. You can still send a test and change the dashboard address.

## Turn delivery off

On the dashboard, open the **ntfy channel**, select **Turn delivery off**, and confirm it. On the command line, run `heimdall-hub delivery set --off`. The Hub keeps the server, topic, and token. To resume, select **Turn delivery on** or run `heimdall-hub delivery set --on`.

While delivery is off, the Hub pushes nothing. **An alert that starts and clears in that time is never pushed.** To pause one System only, [set a silence](#pause-delivery-during-maintenance).

## Keep the secrets private

The Hub stores the topic and the token encrypted in PostgreSQL. The key is in `~/.local/state/heimdall/hub-secrets.key` on the Hub’s System, and only the Hub’s account can read it. A copy of the database alone does not reveal them. **Back up the key file apart from the database.** Anyone who holds both can read the secrets.

If the key is lost or the database moves without it, the Hub starts and sends no alerts. It says **Cannot send** and [asks for the secrets again](../troubleshooting/README.md#the-hub-cannot-read-the-topic-or-token).

To keep a secret in a file of your own instead, name it in [`[delivery_secrets]`](../reference/configuration.md#secrets-in-local-files). The Hub then reads that file for each message and stores nothing of it.

If you upgraded from a Hub that read `[delivery]` in `hub.toml`, the topic and token are still in that file as plain text. Remove the section once a test arrives.

## Test delivery again

A test sends one real, low-priority message to everyone who receives your alerts. Repeat it after you change ntfy, or when an alert did not arrive.

| From | How |
| --- | --- |
| The Hub’s System | Run `heimdall-hub delivery test`. It uses the newest stored settings, which the Hub can still be about to take up. |
| A browser that is an [approved device](../hosting/approve-devices.md) | [Use the **Delivery** card](#test-from-the-dashboard). |
| A coding agent | [Grant its client `delivery_test`](../integrations/agents.md#test-alert-delivery), then ask it. |
| A provisioner or script | [Call the Hub](../integrations/clients.md#test-alert-delivery) with its client’s token. |

Every way but the first uses the settings that the running Hub uses for alerts.

| Outcome | Meaning | What to do |
| --- | --- | --- |
| Applied | ntfy accepted the message | Check that **Heimdall test** arrived on your device. If it did not, check the device’s subscription to the topic. |
| Failed | ntfy refused the message, or the Hub could not connect | Follow the reason. For 401 or 403, check the topic and the token. |
| Unknown | The message may have arrived | Check your device before you send another. Then check the ntfy server. |

The command prints `Could not send the test message` for both failed and unknown. The [change record](../reference/http.md#change-records) tells them apart. A message that ntfy accepted also ends the delivery failure on **Hub status**. A failed test never causes one. Only one test runs at a time.

### Test from the dashboard

1. In an [approved browser](../hosting/approve-devices.md), open **More**, then **Hub settings**. On a phone, select **Delivery**.
2. On the **Delivery** card, select **Send test message**.

   After ntfy accepts the message, the card says **Test sent at** and the time.

3. Check that **Heimdall test** arrived on your device.

A test uses the channel in use, not a draft that you have not applied. If the test was not sent, or may have been sent, a notice says why and what to check, and stays until you select **Dismiss**. **Test sent at** stays on the card until you leave the page. **Current** or **Failing** at the top of the card describes alerts, not your test.

## Interpret a message

The Hub checks delivery every 30 seconds. It sends one push when a Condition reaches alert. After 10 minutes below alert, the Hub sends a recovery message. Repeated alerts during those 10 minutes count toward the same delivery.

If ntfy is unreachable, the Hub checks the current state again on the next pass. An alert that starts and clears entirely during an outage can pass without a push. Use **Activity** to check its history.

## Pause delivery during maintenance

On the Hub’s System, silence a paired System for the maintenance window.

```sh
heimdall-hub silence laptop-1 --for 1h30m
```

Run `heimdall-hub silence` to see the end time. To resume early, run `heimdall-hub silence laptop-1 --clear`. A new silence replaces the one the System has.

You can also set and clear a silence without a shell on the Hub’s System.

| From | How |
| --- | --- |
| A browser that is an [approved device](../hosting/approve-devices.md) | [Use the System’s page](#silence-a-system-from-the-dashboard). |
| A coding agent | [Grant its client `silence`](../integrations/agents.md#silence-alerts-during-maintenance), then ask it. |
| A provisioner or script | [Call the Hub](../integrations/clients.md#silence-a-system-during-maintenance) with its client’s token. |

A silence holds messages only. The dashboard still shows Conditions and health. It survives a Hub restart and ends when you unpair the System. A silence can last up to 365 days. The Hub [records](../reference/http.md#change-records) who set and cleared each one.

When a silence ends, the next pass sends what is true then. An alert that is still active sends its push only if none was sent before the silence. **One that you were already told about stays quiet**, so quiet does not mean that it recovered. If you got a push before the silence and that Condition has recovered, the recovery message follows. An alert that started and cleared during the silence sends nothing.

### Silence a System from the dashboard

Use an [approved browser](../hosting/approve-devices.md). Any other browser shows the silence, but not these controls.

1. Open the System’s page and select **Silence alerts**. While a silence holds, the button reads **Change silence**.
2. Choose **30m**, **2h**, **8h**, **1d**, or **1w**. For another duration, type it under **Or another length** as the command line takes it, such as `45m` or `1d12h`.
3. Check the end that the dialog shows. Then select the button that names the silence, such as **Silence for 2h**.

   The dialog closes. Under the System’s name, the page now says **Silenced until** the end, with who set that end and when.

4. To resume early, select **Change silence**, then **Clear silence now**. Confirm with **Clear silence**.

If the dialog says that the Hub did not confirm the silence, read what it says the page shows now before you try again. A silence waits for alert messages that the Hub is already sending, so a slow ntfy server can cause this. The dialog closes by itself if the silence turns up.

[Troubleshoot a missing alert](../troubleshooting/README.md#an-alert-did-not-arrive) · [User guide](../README.md)
