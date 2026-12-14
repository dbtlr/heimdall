# Send alerts through ntfy

The Hub sends alert messages to one ntfy topic. Delivery is off until you configure it. Notes and warnings remain visible in the dashboard.

## Connect the topic

1. Subscribe to a private topic in ntfy. Use a topic you control. On a public server with no access token, anyone who knows the topic name can read the messages.
2. In the Hub’s `~/.config/heimdall/hub.toml`, add the following section. Replace all example values. Use a dashboard URL that your receiving device can open privately.

   ```toml
   [delivery]
   url = "https://ntfy.example"
   topic = "replace-with-your-topic"
   dashboard = "https://dashboard.example"
   ```

   If the ntfy server requires an access token, add `token` under `[delivery]`. Protect the file with owner-only permissions. Use the final ntfy URL because the Hub rejects redirects.
3. On the Hub’s System, send a test message. This command reads the file directly.

   ```sh
   heimdall-hub delivery test
   ```

   For the example server, the success line reads as follows.

   ```text
   Sent a test message through ntfy.example.
   ```

4. Open **Heimdall test** on your device. Check that its link opens the dashboard.
5. **Existing alerts can send immediately.** Run `heimdall-hub service restart` to enable automatic delivery.

## Interpret a message

The Hub checks delivery every 30 seconds. It sends one push when a Condition reaches alert. After 10 minutes below alert, the Hub sends a recovery message. Repeated alerts during those 10 minutes count toward the same delivery.

If ntfy is unreachable, the Hub checks the current state again on the next pass. An alert that starts and clears entirely during an outage can pass without a push. Use **Activity** to check its history.

## Pause delivery during maintenance

On the Hub’s System, silence a paired System for the maintenance window.

```sh
heimdall-hub silence laptop-1 --for 1h30m
```

Run `heimdall-hub silence` to see the end time. To resume early, run `heimdall-hub silence laptop-1 --clear`.

Silences survive a Hub restart. The dashboard still shows Conditions and health. An alert still active when the silence ends can send on the next pass.

[Delivery rules and failures](../spec.md#alert-delivery) · [Troubleshooting](../troubleshooting/README.md) · [User guide](../README.md)
