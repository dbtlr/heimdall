# Pair a new System with the Hub

Add a machine to your dashboard and check that the Hub receives its CPU and memory readings. The example calls the new System `laptop-1`.

## Before you start

- Make sure the Hub and dashboard are running on your private network. The dashboard has no login.
- [Install the Collector binary](../getting-started/install.md#install-the-collector) on the new System.
- Choose a unique name of 1 to 63 lowercase letters, digits, and internal hyphens. If you reuse a name, the Hub replaces the other Collector’s token when you redeem the code.

## Set the Hub address on the new System

Use the account that will run the Collector. Pairing saves the System’s identity in that account’s state directory.

If the configuration directory is missing, run `mkdir -p ~/.config/heimdall`.
In `~/.config/heimdall/collector.toml`, set `hub` before the first table heading. Use the address that the Collector can reach.

| Where does the Hub run? | Value for a Hub on the default port |
| --- | --- |
| On this System | `hub = "http://127.0.0.1:8080"` |
| On another System | `hub = "http://hub.example:8080"` |

For a remote Hub, replace `hub.example` with its private network name. The Hub listens on `127.0.0.1` by default. For remote access, [configure a private listener or proxy](../hosting/README.md#connect-a-remote-collector).

## Pair the Collector

1. **On the Hub’s System**, issue a Pairing code for the new System.

   ```sh
   heimdall-hub pair laptop-1
   ```

   The Hub prints an expiry time and a command that starts with `heimdall-collector pair`. You can also [issue the code from an approved browser](#issue-a-code-without-the-hubs-command-line).

2. **On the new System**, run the command that the Hub printed. The code works once and expires after 10 minutes.

   Look for this line in the output.

   ```text
   Paired as laptop-1.
   ```

   The Collector now has its identity. The Hub needs no restart.

3. **On the new System**, start the Collector with the command that applies to your installation.

   - If the Collector has no Service yet, run `heimdall-collector service install`.
   - If the Service is already installed, run `heimdall-collector service restart`.

## Check that the Hub receives samples

1. Open the dashboard. **Fleet** lists every paired System, and on a phone **Home** shows a tile for each.
2. Select **laptop-1**.
3. Check that the latest CPU and memory readings are newer than the time you started the Collector.

**Last seen** tells you when the Hub heard from the System. Even a rejected Report can update that time.

## Issue a code without the Hub’s command line

The code is a credential. **Whoever redeems it reports as that System.** The Hub shows it once, so hand it over directly and do not store it.

**In an [approved browser](../hosting/approve-devices.md):**

1. Open **More**, then **Collectors**. Select **Issue code for a new System**.
2. Enter the System’s name and select **Issue code**. The code opens in a dialog of its own. If the name is already paired, the button reads **Issue replacement code** and the current Collector keeps reporting until the code is redeemed.
3. Select **Copy command**. If you close the dialog, **Show code** opens it again while the code waits. **After you leave the page, nothing can show the code again.**
4. Run the command on the new System, then [start the Collector there](#pair-the-collector). If the page is still open, the code disappears within about 15 seconds of its use, and the dialog says that the System is paired. If you closed the dialog, a notice says so.

For a System that is already on the page, select it and then **Issue replacement code**, or **Issue Pairing code** if it is unpaired.

**From a program:**

| From | How |
| --- | --- |
| A coding agent | [Grant it `pairing_codes`](../integrations/agents.md#issue-a-pairing-code) and ask it for a code |
| A provisioner | Call the [Pairing code endpoints](../reference/http.md#pairing-code-endpoints) |

With either, run `heimdall-collector pair` with the code on the new System. Then [install or restart its Service](#pair-the-collector), because a running Collector keeps using the old token.

A System has one waiting code at most. A new code replaces the one that is waiting, whoever issued it.

## Withdraw a code

If you issued a code by mistake or it reached the wrong person, withdraw it before it is redeemed. A System that is already paired keeps its token and keeps reporting.

**In an approved browser**, select the System on **Collectors**, then **Withdraw code**, and confirm. The code’s own dialog has the same button. If the code was used, replaced, or withdrawn meanwhile, or it expired, a notice says which.

**On the Hub’s System**, name the System.

```sh
heimdall-hub pair laptop-1 --withdraw
```

Expected output for a System that is already paired

```text
Withdrew the Pairing code for laptop-1.
laptop-1 stays paired. Its token still works.
```

If the output says that `laptop-1 has no Pairing code waiting`, the code expired, was withdrawn, or was already used. Check **Paired** for the System on **Collectors**. If the wrong Collector used the code, [unpair the System](../hosting/maintenance.md#retire-a-system) and pair it again.

Withdrawing a code is not unpairing. Unpairing ends the token too, along with any waiting code and the System’s silence. It keeps the history and leaves the Collector running until you [uninstall it there](../hosting/maintenance.md#retire-a-system).

## Troubleshoot pairing and missing readings

- **The Hub refused the code.** Repeat steps 1 and 2. A new code replaces the previous code for the same System.
- **The Collector could not reach the Hub.** Check the address in `collector.toml`. On a different System, `127.0.0.1` points to the Collector’s own machine.
- **Pairing succeeded, but no samples appear.** On the new System, run `heimdall-collector service status`. Check the Service state, the System name, and the Hub address. If the output says `not paired`, check that the Service uses the same account and state directory you used in step 2.
- **Reports stopped, and the Collector’s log says `Hub answered 403`.** Check **Collectors**. Someone may have unpaired the System, or paired another Collector under its name. To connect this one again, repeat the procedure with a new code. The System’s history continues.

If the Collector can no longer save its identity after the Hub accepts a code, fix the state directory permissions. Issue another code and repeat the procedure. The Hub has already spent the previous code.

[Move the Hub or rotate a token](../hosting/maintenance.md) · [Pairing and Report responses](../reference/http.md) · [User guide](../README.md)
