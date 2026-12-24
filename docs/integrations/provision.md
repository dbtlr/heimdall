---
description: "Record an installed Application, monitor its Service, check files for Drift, remove obsolete records, and apply Hub settings from a configuration document."
---

# Record an Application and a Service

Use the Collector on the System where your provisioner installed the software. Run the commands as the account that runs the Collector, even if another account installed the software.

The examples use an Application called `webapp` and a systemd user Service. Substitute your own names and settings. **A new record with the same kind and name replaces the whole previous record.**

## Record the installed version

After a successful install or update, pipe one JSON object to the Collector.

```sh
printf '%s\n' '{"name":"webapp","version":"1.4.2"}' |
	heimdall-collector record application
```

**Expected output**

```text
Recorded application webapp.
```

This confirms that the Collector saved the record locally. The Collector can accept records before [pairing](../collectors/pair.md). The dashboard shows the new record after the Hub accepts a Report that includes it.

The Application record reports the version you supplied. To check for newer releases, include the upstream in `source`, such as `github:owner/repo`, and link a Service to the Application. See [installed versions and upstreams](../reference/records.md#service-targets-and-versions) for channel and package rules.

## Monitor the Service

Choose the supervisor that actually starts the Service. Use `systemd-user` for a user unit and `systemd` for a system unit. For launchd, Docker, or a Service with no supervisor, see the [Service targets](../reference/records.md#service-targets-and-versions).

1. Record the Service under the Collector’s account. If the Service has no HTTP health check, omit `health`.

   ```sh
   heimdall-collector record service <<'JSON'
   {
     "name": "webapp",
     "application": "webapp",
     "supervisor": "systemd-user",
     "unit": "webapp.service",
     "health": "http://127.0.0.1:8081/health"
   }
   JSON
   ```

   **Expected output**

   ```text
   Recorded service webapp.
   ```

2. In the dashboard, open [**Services**](../dashboard/services-and-jobs.md#check-a-service). Find `webapp` on the System you updated.
3. [Check the Service state through the API](records.md) if you need to confirm which check failed.

The `application` field connects the Service to the version you recorded. The Collector checks the supervisor and health URL independently, about once per minute. A running process can fail its health check.

Use an HTTP URL with a port and a literal loopback address, either `127.0.0.1` or `[::1]`. The Collector rejects `localhost`. A Service with `supervisor` set to `none` and no health URL appears as unchecked. See [Service down](../reference/conditions.md#services) for when a failed check raises a Condition.

## Check files for Drift

After a successful deployment, record the SHA-256 digest of each file your provisioner wrote. Use the expected content from that deployment. Recording an unexpected change as the new baseline would hide it.

The example shows the JSON input for `heimdall-collector record files`. Replace the path and digest with your own.

```json
{
  "name": "webapp-config",
  "files": [
    {
      "path": "/etc/webapp.conf",
      "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    }
  ]
}
```

Pipe the JSON object to the Collector as you did for the Application. Look for `Recorded files webapp-config.`

A changed or missing file raises [Drift](../reference/conditions.md#files). An unreadable file has an unknown state. Check the Collector account’s file access before assuming the file matches.

## Remove obsolete records

After uninstalling the Service, remove its record. Forgetting a record leaves the software on the System untouched.

```sh
heimdall-collector forget service webapp
```

**Expected output**

```text
Forgot service webapp.
```

If the record is already absent, the command succeeds and prints `No service webapp is recorded.` The Application and files records remain separate. After removing those items, use `forget application webapp` and `forget files webapp-config` with the same binary.

## Let a provisioner change the Hub

Recording needs no token of its own, because the local Collector sends the records. To let a provisioner change what the Hub holds, [set up a client](clients.md) for it. The provisioner calls the Hub’s [operator API](../reference/http.md#operator-api) directly with that client’s token. With the matching grants, it can [silence a System’s alerts](clients.md#silence-a-system-during-maintenance), [test alert delivery](clients.md#test-alert-delivery), [issue and withdraw Pairing codes](clients.md#pair-a-system-while-you-provision-it), [unpair a System](clients.md#unpair-a-system-you-retire), and [apply Hub settings](#apply-hub-settings).

Store the token with your provisioner’s other secrets, never in its declarations. A Collector’s token does not work here, and a client’s token cannot send Reports.

## Apply Hub settings

A **configuration document** states the [Hub settings](../glossary.md#hub-settings) your provisioner wants. It covers Condition limits, [alert delivery](#manage-the-delivery-channel), [prices](#manage-prices), and [retention windows](#manage-retention). The Hub applies the whole document or refuses it, and the running Hub needs no restart.

Choose a part for each limit.

| You want | Part | What happens |
| --- | --- | --- |
| A starting value that an operator can change | `initial` | It applies if nobody ever set the limit, or if the limit still has your provisioner’s own earlier initial value. It never replaces an edit. |
| A value that only your provisioner changes | `managed` | It replaces the stored value and **locks the limit**. Every other caller is refused, and the refusal names your provisioner. |

**A document states everything you manage.** If you leave out a limit that you managed before, the Hub releases it and keeps its value.

These steps run on the Hub’s System, as the account that runs the Hub. Start the Hub once before the first document, so that it has [imported `[conditions]`](../reference/configuration.md#where-conditions-in-hubtoml-applies).

1. Save this document as `heimdall-settings.toml`. The tables are those of `[conditions]`, below the part’s name.

   ```toml
   [initial.conditions.disk]
   alert = 92

   [managed.conditions.cpu]
   percent = 85

   [managed.conditions.systems.server-1.disk]
   alert = 95
   ```

2. Apply it under a name for your provisioner. Use the same name every time, because that name holds the locks.

   ```sh
   heimdall-hub settings apply heimdall-settings.toml --manager deploy-agent
   ```

   **Expected output**, where the versions vary

   ```text
   Applied the configuration document of deploy-agent.
     disk.alert for the fleet default = 92 (initial): applied
     cpu.percent for the fleet default = 85 (set, managed by deploy-agent): applied
     disk.alert for server-1 = 95 (set, managed by deploy-agent): applied
   Condition limits. Version 2 is stored and pending. The Hub last recorded that it uses version 1.
   Delivery. Version 1 is stored, and the Hub that started last recorded that it uses it.
   Prices. Version 1 is stored, and the Hub that started last recorded that it uses it.
   Retention. Version 1 is stored, and the Hub that started last recorded that it uses it.
   ```

3. After a few seconds, check that the Hub uses them with `heimdall-hub settings show`.

Apply the document on every run of your provisioner. An unchanged document changes nothing. If an operator raised the disk alert to 94 meanwhile, the next run leaves it and says so.

```text
  disk.alert for the fleet default = 94 (set): left, because it was edited
```

If the command exits with 1, no setting changed. A command that runs before the Hub’s first start still imports `[conditions]` from the configuration file that it found, and says so.

| The error says | What to do |
| --- | --- |
| `is managed by` another name | Leave that limit out of your document, or have an operator [release it](../hub/README.md#release-a-managed-limit). |
| One limit `must be above` another | Two limits conflict, perhaps with one that a System sets for itself. Correct the document or that System’s limit. |
| `not a setting` | The document has a key this Hub version does not know. Check the [format](../reference/configuration.md#configuration-document). |

### Manage the delivery channel

A provisioner can lock where alerts go and leave everything else to the operator. Keep the topic and token in files that your provisioner places on the Hub’s System, so that the document holds no secret.

1. Place the two files so that only the Hub’s account can read them. Each holds one secret and nothing else.
2. Name them in the Hub’s `~/.config/heimdall/hub.toml`, with the one server they are for. Restart the Hub.

   ```toml
   [delivery_secrets]
   server = "https://ntfy.example"
   topic_file = "/run/secrets/ntfy-topic"
   token_file = "/run/secrets/ntfy-token"
   ```

   An older Hub does not start with this section. Remove it before you [run an older Hub again](../reference/configuration.md#run-an-older-hub-again).

3. Add the channel to your document. The initial values turn delivery on once and leave the operator free to change them.

   ```toml
   [managed.delivery.channel]
   server = "https://ntfy.example"
   topic = { localFile = true }
   token = { localFile = true }

   [initial.delivery]
   on = true
   dashboard = "https://dashboard.example"
   ```

4. Apply the document as [above](#apply-hub-settings), then run `heimdall-hub delivery test`.

To rotate a secret, replace the content of its file. The next message uses it, and the document stays the same.

You can write the topic or token as text in the document instead. The Hub stores it encrypted, and applying the same document again changes nothing. **The document then holds the secret, so protect it.** The [reference](../reference/configuration.md#delivery-in-a-document) gives each key.

### Manage prices

A document can set the price source and dated overrides. Each override is a setting of its own, so you can lock one price and leave the others to the operator.

1. Add the prices to your document. This one locks the source and starts with one override that an operator can change or remove.

   ```toml
   [managed.prices]
   source = "https://prices.example/list.json"

   [[initial.prices.overrides]]
   model = "example-model"
   validFrom = "2026-10-01"
   contextWindow = 200000
   input = 2
   output = 10
   ```

2. Apply the document as [above](#apply-hub-settings). The running Hub fetches from the new list within seconds.

If an operator removed the override, the next run leaves it removed and says `left, because it was cleared`. For a new price from a later day, add another entry and keep the old one, so that earlier requests keep their price. The [reference](../reference/configuration.md#prices-in-a-document) gives each key.

### Manage retention

A document can set how long the Hub keeps raw Vitals and five-minute rollups, in days.

1. Add the windows to your document. This one locks the first and gives the second a starting value.

   ```toml
   [managed.retention]
   rawVitalsDays = 30

   [initial.retention]
   rollupDays = 730
   ```

2. Apply the document as [above](#apply-hub-settings).

**A document that shortens a window deletes history, so the Hub refuses all of it.** To allow it on the Hub’s System, add `--shorten-retention`. Preview it first on [**Hub settings**](../dashboard/change-retention.md#keep-history-for-less-time). A client needs the `shorten_retention` [grant](clients.md#create-a-client) beside `configuration_document`. Applying the same document again shortens nothing, so later runs need no option.

Raw Vitals must stay at least one day longer than the longest Condition window. If the document changes both, the Hub checks the result as a whole.

### Apply it from another System

A client with the `configuration_document` [grant](clients.md#create-a-client) sends the same document to the Hub as JSON. The client’s name is the manager. A client named `deploy-agent` and `--manager deploy-agent` are one manager, so either can change what the other locked. Use the `client.header` file from [Check the token](clients.md#check-the-token), and replace the address with your Hub’s.

```sh
curl -sS -X PUT -H @client.header -H 'content-type: application/json' \
  -d '{"initial":{"conditions":{"disk":{"alert":92}}},"managed":{"conditions":{"cpu":{"percent":85}}}}' \
  http://127.0.0.1:8080/api/v1/operator/configuration-document
```

This excerpt from an HTTP 200 response omits `change`, `delivery`, `prices`, `retention`, and the second setting. `active` is true once the running Hub uses the result.

```json
{
  "manager": "deploy-agent",
  "conditions": {
    "version": 3,
    "active": true,
    "problem": null,
    "settings": [
      {
        "system": null,
        "field": "disk.alert",
        "value": 92,
        "origin": "initial",
        "manager": null,
        "changed": false,
        "left": "equal"
      }
    ],
    "released": [{ "system": "server-1", "field": "disk.alert" }]
  }
}
```

**This smaller document releases the limit of `server-1`**, because it no longer names it. The answer lists it under `released`. See the [configuration document endpoint](../reference/http.md#configuration-document-endpoint) for each field and refusal.

## If a record is missing

- If the Collector refuses the input, check the error message. Each command accepts one JSON object of up to 1 MiB. Check the [allowed fields](../reference/records.md#fields). The Collector rejects unknown fields and leaves the old record in place.
- If the command succeeds but the dashboard shows an old version, check the account and `stateDir`. The command and the running Collector must use the same state directory.
- If the account and directory match, [check when the Hub received the records](records.md#check-for-missing-records).

[Integrations](README.md) · [User guide](../README.md)
