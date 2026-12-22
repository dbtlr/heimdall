---
description: "Record an installed Application, monitor its Service, check files for Drift, and remove obsolete records."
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

Recording needs no token of its own, because the local Collector sends the records. To let a provisioner change what the Hub holds, [set up a client](clients.md) for it. The provisioner calls the Hub’s [operator API](../reference/http.md#operator-api) directly with that client’s token. With the matching grants, it can [silence a System’s alerts](clients.md#silence-a-system-during-maintenance), [test alert delivery](clients.md#test-alert-delivery), [issue and withdraw Pairing codes](clients.md#pair-a-system-while-you-provision-it), and [unpair a System](clients.md#unpair-a-system-you-retire).

Store the token with your provisioner’s other secrets, never in its declarations. A Collector’s token does not work here, and a client’s token cannot send Reports.

## If a record is missing

- If the Collector refuses the input, check the error message. Each command accepts one JSON object of up to 1 MiB. Check the [allowed fields](../reference/records.md#fields). The Collector rejects unknown fields and leaves the old record in place.
- If the command succeeds but the dashboard shows an old version, check the account and `stateDir`. The command and the running Collector must use the same state directory.
- If the account and directory match, [check when the Hub received the records](records.md#check-for-missing-records).

[Integrations](README.md) · [User guide](../README.md)
