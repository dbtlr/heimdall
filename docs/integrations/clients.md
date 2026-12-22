---
description: "Give an agent or provisioner its own token, grant it specific changes, replace the token safely, and revoke it."
---

# Give an agent or provisioner its own identity

A **client** is one program that identifies itself to the Hub with its own token, such as a coding agent or a provisioner. A new client can only read. You grant it each kind of change separately, and you can revoke it without affecting any other client.

Reading needs no client. **The `unpair` grant has no effect today.** You can already set it, and it takes effect when a Hub version adds that change. The other three work now.

## Before you start

- Use a browser that is an [approved device](../hosting/approve-devices.md). A client cannot create clients or change grants, including its own.
- Creating a client, setting its grants, and replacing its token need the dashboard’s **Access** page. That page ships in the same release as clients. The local CLI can only list and revoke clients.
- Decide where the program keeps secrets. The token is shown once.

## Create a client

1. On the **Access** page, create a client. Name it after the program that will use it, such as `deploy-agent`. A client cannot be renamed.
2. Copy the token into the program’s secret storage. **Anyone who holds the token can make every change you grant to this client.**
3. Grant only the changes the program needs.

   | Grant | Allows |
   | --- | --- |
   | `silence` | Set and clear silences |
   | `delivery_test` | Send a test message |
   | `pairing_codes` | Issue and withdraw Pairing codes for any System. Whoever holds a code can report as its System. |
   | `unpair` | Unpair a System |

If the token never appeared, revoke the client and create it again. Until you revoke it, it holds its name.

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

3. Delete `client.header`.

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
    "reason": "The ntfy server answered 403, so check the topic and the access token in hub.toml."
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
3. **On the new System**, run `heimdall-collector pair` with the code within 10 minutes. If `paired` was true, the System’s old token stops working now.
4. If you no longer need the code, withdraw it instead. Replace `12` with the `id`.

   ```sh
   curl -sS -X DELETE -H @client.header http://127.0.0.1:8080/api/v1/operator/pairing-codes/12
   ```

Withdrawing never ends a working token. The code `conflict` means that a Collector already used the Pairing code. See the [Pairing code endpoints](../reference/http.md#pairing-code-endpoints).

## Replace a token

Replace a token that may have leaked, or on your own schedule. The client keeps its name and grants. **The old token stops working at once**, so the program cannot make changes until it has the new one. Its reads continue.

1. If the program must not fail partway through its work, stop it first. If the token leaked, do not wait.
2. On the **Access** page, replace the client’s token. Copy the new token into the program’s secret storage.
3. Restart the program if it reads its secrets only when it starts.
4. [Check the new token](#check-the-token).

If the new token never appeared, replace it again. The one you missed stops working.

To change tokens without a gap, create a second client under another name with the same grants. Move the program to it, check its token, and then revoke the first client.

## See what a client did

The Hub [records each change](../reference/http.md#change-records) with the name of the client that made it. It also records a change that the client was not allowed to make, once for each kind of change and UTC day with a count. If you see refusals you did not expect, check the program before you grant more.

## Revoke a client

Revoking ends the token at once and frees the name. **It cannot be undone.** On the **Access** page, revoke the client. If you cannot use an approved device, [revoke it on the Hub’s System](../hosting/approve-devices.md#revoke-a-client).

A change that the Hub was already making finishes first. The Hub refuses the client’s next one.

[Integrations](README.md) · [Operator API](../reference/http.md#operator-api) · [User guide](../README.md)
