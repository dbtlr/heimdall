---
description: "Give an agent or provisioner its own token, grant it specific changes, replace the token safely, and revoke it."
---

# Give an agent or provisioner its own identity

A **client** is one program that identifies itself to the Hub with its own token, such as a coding agent or a provisioner. A new client can only read. You grant it each kind of change separately, and you can revoke it without affecting any other client.

Reading needs no client.

## Before you start

- Use a browser that is an [approved device](../hosting/approve-devices.md). A client cannot create clients or change grants, including its own.
- The dashboard manages clients under **More › Access**. The local CLI can only list and revoke them.
- Decide where the program keeps secrets. The token is shown once.

## Create a client

1. Open **More › Access**. Under **Clients**, select **Add client**.
2. Name it after the program that will use it, such as `deploy-agent`, then select **Add client** beside **Cancel**. A client cannot be renamed.
3. Copy the token into the program’s secret storage, then select **Done**. The dashboard never shows that token again. **Anyone who holds the token can make every change you grant to this client.**
4. On the client’s page, select **Change grants**. Under **Changes this client may make** and **History this client may delete**, check only the changes the program needs. The Hub and its API use the names in the second column.

   | On the page | Grant | Allows |
   | --- | --- | --- |
   | **Silence Systems** | `silence` | Set and clear silences |
   | **Test alert delivery** | `delivery_test` | Send a test message |
   | **Issue and withdraw Pairing codes** | `pairing_codes` | Issue and withdraw Pairing codes for any System. Whoever holds a code can report as its System. |
   | **Unpair Systems** | `unpair` | Unpair any System, which cuts its Collector off and keeps its history |
   | **Change Condition limits** | `condition_limits` | Change the limits the Hub judges Conditions by, for the fleet and for any System. Loose limits can keep an alert from being raised. |
   | **Change alert delivery** | `delivery_settings` | Send alerts to another ntfy server or topic, or turn delivery off. **The next alerts go where this client says.** It can never read the topic or token. |
   | **Change prices** | `prices` | Change where the Hub fetches list prices from, and add, change, or remove dated overrides. Wrong prices change every cost estimate. |
   | **Lengthen retention windows** | `retention` | Keep raw Vitals and rollups for longer, which takes more space. **It cannot shorten a window**, which deletes history. |
   | **Apply a configuration document** | `configuration_document` | Set and **lock** any Hub setting that a document can name, under this client’s name. It needs none of the other grants, except to shorten a retention window. |
   | **Shorten retention windows** | `shorten_retention` | **Delete every System’s Vitals or rollups** from before a shorter window |
   | **Purge monitoring history** | `purge_monitoring` | **Delete everything an unpaired System reported**, with its own Hub settings. Its transcripts stay. |
   | **Purge transcripts** | `purge_transcripts` | **Delete an unpaired System’s transcripts** and the Sessions and costs derived from them |

   **The last three delete history for good, and nobody is asked first.** Grant one only to a program that you trust to choose what goes. None of them includes another.

5. Select **Save grants**. The grants are saved once the editor closes. A save changes only the boxes you changed, so it keeps what another device set meanwhile. If you select **Close** instead, the client’s page says how many grants are not saved, until you leave **Access**.

To change the grants later, select the client in the list and repeat steps 4 and 5. If you save the grants without **Issue and withdraw Pairing codes**, the Hub also withdraws every code the client issued that still waits. Systems already paired stay paired. If the token never appeared, or you closed it too soon, [replace it](#replace-a-token).

To connect a coding agent, continue with [its MCP configuration](agents.md#give-the-agent-its-own-identity). A provisioner sends the token to the Hub itself.

## Check the token

Reading works without a token, so a successful read proves nothing about it. Ask the Hub who the token names.

1. **On the program’s System**, create `client.header` with mode `0600` and this one line. Use your own token. The file keeps the token out of the shell history and the process list.

   ```text
   Authorization: Bearer <token>
   ```

2. Send the request. Replace the address with [your Hub’s](../reference/configuration.md), as this System reaches it.

   ```sh
   curl -sS -H @client.header http://127.0.0.1:8080/api/v1/operator/self
   ```

   **Expected output** for a client with the `silence` grant

   ```json
   {
     "caller": { "id": "1", "kind": "client", "name": "deploy-agent" },
     "operations": ["set_silence", "clear_silence"]
   }
   ```

3. Delete `client.header` after the last request that needs it. The sections below use it too.

`operations` lists the changes this client can make on this Hub version. It does not list the grants, and it is empty for a client that can only read. If the answer has the code `unauthorized`, the token was replaced or revoked, or was copied incompletely.

## Silence a System during maintenance

A provisioner with the `silence` grant can hold a System’s alerts while it works. Send each request to the Hub from the program’s System, with the `client.header` file from [Check the token](#check-the-token).

1. Set the silence. Replace the System, the address, and the end. The end is an instant, so sending the request again changes nothing.

   ```sh
   curl -sS -X PUT -H @client.header -H 'content-type: application/json' \
     -d '{"until":"2026-12-22T14:00:00Z"}' \
     http://127.0.0.1:8080/api/v1/operator/systems/laptop-1/silence
   ```

2. Keep `silence.id` from the answer.
3. When the work ends, clear that silence. Replace `7` with the `id`.

   ```sh
   curl -sS -X DELETE -H @client.header http://127.0.0.1:8080/api/v1/operator/silences/7
   ```

If someone replaced the silence meanwhile, clearing yours answers `"change": null` and leaves theirs in place. If the program stops before the last step, the silence ends by itself. See the [silence endpoints](../reference/http.md#silence-endpoints) for each refusal.

## Test alert delivery

A program with the `delivery_test` grant can check that the Hub’s alerts reach ntfy. **This sends one real, low-priority message** to everyone who receives them. Use the `client.header` file from [Check the token](#check-the-token).

```sh
curl -sS -X POST -H @client.header -H 'content-type: application/json' \
  -d '{}' http://127.0.0.1:8080/api/v1/operator/delivery-tests
```

This excerpt from an HTTP 200 response shows a message that ntfy refused. It omits the other fields.

```json
{
  "change": {
    "operation": "test_delivery",
    "outcome": "failed",
    "reason": "The ntfy server answered 403, so check the topic and the access token."
  }
}
```

**Read `outcome`, not the HTTP status.** The status is 200 for a failed test too. Only `applied` means that ntfy accepted the message. After `unknown` or a lost answer, check the device before you send another. See the [delivery test](../reference/http.md#delivery-test) for each outcome and refusal.

## Pair a System while you provision it

A provisioner with the `pairing_codes` grant can issue the code that its new System redeems. Use the `client.header` file from [Check the token](#check-the-token).

1. **On the program’s System**, issue the code. Replace the System and the address.

   ```sh
   curl -sS -X POST -H @client.header -H 'content-type: application/json' \
     -d '{"system":"laptop-1"}' \
     http://127.0.0.1:8080/api/v1/operator/pairing-codes
   ```

2. Keep `pairingCode.id` from the answer. Keep `pairingCode.code` out of logs. **The Hub shows the code once.**
3. **On the new System**, run `heimdall-collector pair` with the code within 10 minutes. If `paired` was true, the System’s old token stops working now. Then [install or restart its Service](../collectors/pair.md#pair-the-collector), because a running Collector keeps using the old token.
4. If you no longer need the code, withdraw it instead. Replace `12` with the `id`.

   ```sh
   curl -sS -X DELETE -H @client.header http://127.0.0.1:8080/api/v1/operator/pairing-codes/12
   ```

Withdrawing never ends a working token. The code `conflict` means that a Collector already used the Pairing code. See the [Pairing code endpoints](../reference/http.md#pairing-code-endpoints).

## Unpair a System you retire

A provisioner with the `unpair` grant can cut a retired System off from the Hub. **Its Collector cannot report again without a new Pairing code.** The Hub keeps the System’s history. Use the `client.header` file from [Check the token](#check-the-token).

1. If the provisioner can still reach the retiring System, run `heimdall-collector service uninstall` there. Unpairing does not stop the Collector.
2. **On the program’s System**, find the pairing. Replace the System and the address with your dashboard’s.

   ```sh
   curl -fsS http://127.0.0.1:3000/mcp \
     -H 'content-type: application/json' \
     -H 'accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"collectors","arguments":{"system":"laptop-1"}}}'
   ```

   Keep `pairingId` from `result.structuredContent.systems`. It is null for a System that is not paired.

3. End that pairing on the Hub. Replace `9` with the `pairingId`.

   ```sh
   curl -sS -X DELETE -H @client.header http://127.0.0.1:8080/api/v1/operator/pairings/9
   ```

This excerpt from an HTTP 200 response shows that a waiting code ended too. It omits the other fields.

```json
{
  "change": {
    "operation": "unpair_system",
    "target": { "id": "9", "kind": "pairing", "name": "laptop-1" },
    "detail": {
      "pairingCode": { "id": "12", "expiresAt": "2026-12-22T14:00:00.000Z" },
      "silence": null
    }
  }
}
```

If `change` is null, that pairing had already ended or was replaced, so read it again before you retry. See the [unpairing endpoint](../reference/http.md#unpairing-endpoint).

## Purge a System you retired

**A purge deletes history for good, and nobody is asked first.** [Back up the database](../hosting/maintenance.md) if you may need any of it. A provisioner needs `purge_monitoring` to delete what the System reported, `purge_transcripts` to delete its transcripts and Sessions, or both grants for both. The System must be [unpaired](#unpair-a-system-you-retire). Use the `client.header` file from [Check the token](#check-the-token).

1. Ask the Hub what a purge would delete. This changes nothing.

   ```sh
   curl -sS 'http://127.0.0.1:8080/api/v1/operator/system-purge-preview?system=laptop-1'
   ```

   Check the counts, and check that `refusal` is null. Keep `review`.

2. Start the purge. Replace the `review` with yours. Name `transcripts` in `scope` only if they should go too.

   ```sh
   curl -sS -X POST -H @client.header -H 'content-type: application/json' \
     -d '{"system":"laptop-1","scope":["monitoring"],"review":"<review>"}' \
     http://127.0.0.1:8080/api/v1/operator/system-purges
   ```

   The answer has the `outcome` `unknown`, because the purge has only started. Keep `change.id`.

3. Ask the dashboard how it ended. Replace the address with your dashboard’s.

   ```sh
   curl -fsS http://127.0.0.1:3000/mcp \
     -H 'content-type: application/json' \
     -H 'accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"collectors","arguments":{"system":"laptop-1"}}}'
   ```

   In `result.structuredContent.purges`, find the entry whose `changeId` is your `change.id`. Repeat the request while its `outcome` is `running`. `applied` means that everything you named was deleted, and `failed` that nothing was, with the `reason`. If the entry has another `changeId`, somebody purged the System again, and **Recent changes** under **More › Access** has the result of yours. Do not judge by a new preview, because the System can hold something new by then.

The code `review_required` means that the System holds something new since your preview, so nothing was deleted. Look at a new preview before you try again. The code `conflict` means that the System is paired, a Pairing code waits for it, or another purge is running. See the [System purge endpoints](../reference/http.md#system-purge-endpoints).

## Set Condition limits while you provision

A provisioner with the `condition_limits` grant can set the limits a System is judged by. Use the `client.header` file from [Check the token](#check-the-token).

1. **On the program’s System**, read the stored version. Replace the address with your dashboard’s.

   ```sh
   curl -fsS http://127.0.0.1:3000/mcp \
     -H 'content-type: application/json' \
     -H 'accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"hub_settings","arguments":{"system":"laptop-1"}}}'
   ```

   Keep `result.structuredContent.conditionLimits.version.storedVersion`. The tool refuses a System that is not paired and has no limits of its own. Leave `system` out for that one.

2. Send the change to the Hub. Replace `3` with the version.

   ```sh
   curl -sS -X PUT -H @client.header -H 'content-type: application/json' \
     -d '{"version":3,"edits":[{"system":"laptop-1","field":"disk.alert","value":95}]}' \
     http://127.0.0.1:8080/api/v1/operator/condition-limits
   ```

3. Check `conditionLimits.active` in the answer. If it is true, the Hub judges by the new limit. If it is false, the change is stored and `problem` says what it waits for.

The code `stale_version` means that somebody changed a limit after step 1. Read again and check that your change still makes sense. For `invalid_settings`, `problems` names the System and the two limits that conflict. In both cases nothing changed. See the [Condition limits endpoint](../reference/http.md#condition-limits-endpoint).

## Change alert delivery

A program with the `delivery_settings` grant can rotate the access token without seeing the old one. Use the `client.header` file from [Check the token](#check-the-token).

1. Read `delivery.version.storedVersion` with `hub_settings`, as in [Set Condition limits](#set-condition-limits-while-you-provision).
2. Save the change as `delivery.json`, readable only by the program’s account. Replace `3` with the version.

   ```json
   { "version": 3, "channel": { "token": "replace-with-the-new-token" } }
   ```

3. Send the file, so that the token never becomes an argument that other processes can see. Then delete it.

   ```sh
   curl -sS -X PUT -H @client.header -H 'content-type: application/json' \
     -d @delivery.json http://127.0.0.1:8080/api/v1/operator/delivery-settings
   ```

4. Check that `delivery.active` is true, then [send a test](#test-alert-delivery) if the client has that grant.

Use HTTPS or an encrypted private network to reach a Hub on another System, because the request holds the token. See the [delivery settings endpoint](../reference/http.md#delivery-settings-endpoint) for a new server and each refusal.

## Apply a configuration document

To set limits and delivery at once, give starting values, or lock settings against other changes, grant the provisioner `configuration_document` and [apply Hub settings](provision.md#apply-hub-settings). A setting that another manager locked answers `locked`, whichever grants the client has.

## Replace a token

Replace a token that may have leaked, or on your own schedule. The client keeps its name and grants. **The old token stops working at once**, so the program cannot make changes until it has the new one. Its reads continue.

1. If the program must not fail partway through its work, stop it first. If the token leaked, do not wait.
2. Under **More › Access**, select the client, then **Replace token**. Confirm with **Replace token**, copy the new token into the program’s secret storage, and select **Done**.
3. Restart the program if it reads its secrets only when it starts.
4. [Check the new token](#check-the-token).

If the new token never appeared, replace it again. The one you missed stops working.

Replacing the token also withdraws every Pairing code the client issued that still waits, and the dialog with the new token names their Systems. If the program was pairing one of them, let it issue another code. A System that already used a code stays paired. If the token leaked, check **Recent changes** for each System the client issued a code for, and unpair any you did not pair yourself.

To change tokens without a gap, create a second client under another name with the same grants. Move the program to it, check its token, and then revoke the first client.

## See what a client did

**Recent changes** under **More › Access** names the client that made each change. The Hub [records them](../reference/http.md#change-records) for a year. It also records a change that the client was not allowed to make, once for each kind of change and UTC day with a count. If you see refusals you did not expect, check the program before you grant more.

## Revoke a client

Revoking ends the token at once and frees the name. **It cannot be undone.** Hub settings that the client locked stay locked until someone [releases them](../hub/README.md#release-a-managed-limit). A client you create later with the same name holds those locks again. Under **More › Access**, select the client, then **Revoke client**. Check the name and confirm with **Revoke client**. If you cannot use an approved device, [revoke it on the Hub’s System](../hosting/approve-devices.md#revoke-a-client).

A change that the Hub was already making finishes first, except a purge, which then deletes nothing. The Hub refuses the client’s next one. A retention window that the client shortened stays shorter, and the next prune, within about an hour, deletes by it. To keep the history, [set the longer window again](../dashboard/change-retention.md) before then.

Revoking also withdraws every Pairing code the client issued that still waits, and the notice names their Systems. A System that already used a code stays paired. Check **Recent changes** for each System it issued a code for, and unpair any you did not pair yourself.

[Integrations](README.md) · [Operator API](../reference/http.md#operator-api) · [User guide](../README.md)
