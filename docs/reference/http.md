# HTTP endpoints

The Hub accepts writes on port 8080 by default. The dashboard serves pages and queries on port 3000, and forwards a browser’s [changes](#operator-api) to the Hub. Both default to loopback. Keep both on a [private network](../hosting/README.md).

## Health

Both processes accept `GET /api/health` without a token. Each checks its own connection to the Hub database. A healthy dashboard response alone cannot establish that the Hub is accepting Reports.

| Status | JSON field `database` | Meaning |
| --- | --- | --- |
| 200 | `"ok"` | The database answered within two seconds. |
| 503 | `"not answering"` | The query failed or timed out, or the dashboard has no database URL. |

The `version` field identifies the responding binary. The Hub returns 404 for `GET /`. The fleet page is on the dashboard.

## Pairing

`POST /api/v1/pair` on the Hub takes a JSON object with a single `code` string. It needs no token. The code request has the form `{"code":"7K3M-Q9XA"}` with a freshly issued code. The [pairing commands](../collectors/pair.md) handle the exchange.

A code has eight Crockford base32 characters. The Hub accepts either case and an optional middle dash. The code expires after 10 minutes. A new code for the System replaces an unused code. The existing token works until redemption. The [local CLI](../collectors/pair.md) and the [operator API](#pairing-code-endpoints) issue codes. A Collector cannot ask for one.

| Status | Response |
| --- | --- |
| 200 | `system` and `token`. The token contains 32 random bytes encoded as base64url. The response uses `Cache-Control: no-store`. |
| 400 | `{"error":"invalid or expired code"}` for an unknown, malformed, expired, or spent code. |
| 429 | `Retry-After` gives the wait in seconds. After 10 failed attempts in a rolling minute, the Hub pauses redemption across all Systems. Successes do not count. |

The Hub keeps SHA-256 hashes of codes and tokens. The Collector creates a missing state directory with mode `0700` and stores the name, token, and Hub origin in `identity.json` with mode `0600`. A refused code, a pause, or an unreachable Hub leaves the file unchanged. The Collector warns if other users can access the file, write to the directory, or own the file. It refuses to run without a valid identity for the configured origin.

## Reports

`POST /api/v1/reports` on the Hub takes a JSON Report with the System’s bearer token. The [wire schema](../../packages/schema/src/report.ts) defines the payload.

| Status | Meaning |
| --- | --- |
| 200 | The response counts stored and skipped samples. |
| 401 | The bearer token is missing. |
| 403 | The token is unknown, ended before the Report was stored, or belongs to a different System. |
| 422 | The Report is invalid or too large. |
| 503 | The Hub could not complete the request. |

Only a 422 can make the Collector discard rejected samples. If optional pending sections accompanied those samples, the Collector first retries them without those sections. Other failures leave the samples queued.

A 422 or a System name mismatch with a known token counts as contact from the token’s System. The Hub raises **Reports rejected** until it stores a Report from that System. See [Last seen](../glossary.md) and the [offline queue](../collectors/offline.md).

Transcript uploads use [generation and chunk endpoints](#transcript-uploads) separately.

## Transcript uploads

Use the System’s bearer token. [Transcript capture](../sessions/capture.md) sends content separately from Reports. See the [request and response schemas](../../packages/schema/src/transcripts.ts).

1. Open a generation with `POST /api/v1/transcripts/generations`. Send JSON with `source` and a `path` relative to the source directory. The Hub returns 201 with `generation` and `held`, the number of uncompressed bytes stored.
2. Send gzip data to `POST /api/v1/transcripts/generations/<id>/chunks`. Set `Heimdall-Offset` to the uncompressed byte offset. Each chunk can contain up to 1 MiB before compression and 2 MiB on the wire.

| Response | What to do |
| --- | --- |
| 200 | Continue at the byte count in `held`. A duplicate chunk adds no bytes. |
| 409 | Resume at `held` if the queued bytes continue there. Otherwise start a new generation. |
| 404 for a chunk | The generation is unknown. Start a new generation from the beginning of the file. |
| 410 | Stop sending the deleted generation. If an open returns 410, stop sending that path. |
| 401 or 403 | Keep queued content and check the Collector’s identity. |
| 413 or 422 | Keep queued content and check the payload, path and size limits. |

## Dashboard reads

The dashboard has no login. The read routes accept GET and HEAD. Other methods receive 405.

| GET path | Result |
| --- | --- |
| `/api/version` | Dashboard version |
| `/api/v1/records` | [Records, checks, and runs](records.md#read-records-back) |
| `/api/v1/service-stops` | [Service stops and filters](#service-stops) |
| `/api/v1/statistics` | [Latest scale readings](#statistics-api) |
| `/api/v1/statistics/daily` | Daily scale history |
| `/api/v1/statistics/passes` | Refresh passes |

See the [records response schema](../../packages/schema/src/records-section.ts). A failed database read returns 503.

### Service stops

Filter by exact `system` and `service` names. Use `since` to include stops starting at or after an ISO 8601 time with an offset or `Z`. Use `unpaired=include` for unpaired Systems. A repeated or empty name or time filter returns 400.

The [response](../../packages/schema/src/service-stops-section.ts) contains one flat `stops` array sorted by `system`, then `service`, then `stoppedAt` newest first. The Hub keeps completed stops for 90 days and ongoing stops until they end.

### Statistics API

Use [Doctor](../dashboard/check-the-hub.md#check-capacity-in-doctor) to interpret measurements. The [response schemas](../../packages/schema/src/statistics-read.ts) distinguish these GET routes from the smaller MCP pages.

| Path under `/api/v1/statistics` | Filters and pagination |
| --- | --- |
| Base path | Each statistic’s latest reading. Compare its `day` with `expectedThrough` to identify missed checks. |
| `/daily` | Optional `statistic`, `from` and `to`. Both UTC dates (`YYYY-MM-DD`) are inclusive. Up to 500 readings, oldest day first. |
| `/passes` | Required `from` inclusive and `to` exclusive. Give ISO 8601 timestamps with offsets or `Z`, at most 14 days apart. Up to 1,000 passes in execution order. |

`/passes` and [`hub_refresh_passes`](#mcp-server) select passes that finished at or after `from` and before `to`. They honor every fractional digit you write. The tool’s `from` and `to` state the window applied. A bound finer than a microsecond is rounded up to the next one. The applied bound shows three fractional digits when it falls on a whole millisecond, and six otherwise.

The tool’s `summary.skippedOrdinals` counts missing observations. Within each Hub run, it counts the ordinals between the window’s lowest and highest that no stored pass has. A stored pass that finished outside the window, as can happen after a clock step, does not count.

For either paged route, repeat the filters and set `after` to the previous response’s `next` until it is null. Invalid filters or cursors return 400. An absent day is a gap in observations.

## Operator API

The Hub serves the [approval endpoints](#approval-endpoints), the [client endpoints](#client-endpoints), the [silence endpoints](#silence-endpoints), the [delivery test](#delivery-test), the [delivery settings endpoint](#delivery-settings-endpoint), the [Pairing code endpoints](#pairing-code-endpoints), the [unpairing endpoint](#unpairing-endpoint), the [System purge endpoints](#system-purge-endpoints), the [Condition limits endpoint](#condition-limits-endpoint), the [prices endpoint](#prices-endpoint), the [retention endpoints](#retention-endpoints), the [configuration document endpoint](#configuration-document-endpoint), and the [release endpoint](#release-endpoint). The dashboard forwards a browser’s requests to them, and its MCP tools can [change a silence](#change-a-silence), [test alert delivery](#test-alert-delivery), [issue or withdraw a Pairing code](#issue-or-withdraw-a-pairing-code), [unpair a System](#unpair-a-system), [change Condition limits](#change-condition-limits), [change prices](#change-prices), [change retention windows](#change-retention-windows), [change alert delivery](#change-alert-delivery), [apply a configuration document](#apply-a-configuration-document), and [purge a System](#purge-a-system). Except for configuration documents, an approved browser makes the same changes on the dashboard’s [**Access**](dashboard.md#what-this-browser-can-change), System, **Collectors**, and **Hub settings** pages. [Who may change Hub state](../architecture.md#who-may-change-hub-state) states the rules behind it.

The base path is `/api/v1/operator` on the Hub. Bodies are JSON with `Content-Type: application/json`, up to 16 KiB. Every answer has `Cache-Control: no-store`. The Hub sends no cross-origin (CORS) headers.

### How each caller reaches the Hub

The Hub accepts one credential, `Authorization: Bearer <token>`. It identifies an approved device or a client. A Collector’s token identifies neither.

| Caller | Path to the Hub |
| --- | --- |
| Browser | Calls the same path on the dashboard. The dashboard [checks the origin](#check-the-origin), moves the token from the cookie to the header, and forwards the method, path, and body. It drops any `Authorization` header the browser sent. |
| MCP client | Sends its token in `Authorization` on `POST /mcp`. The dashboard forwards it when a tool makes a change, and with the two previews that the Hub answers, which need no credential. The other read tools ignore it. The MCP server never reads the cookie. |
| Provisioner | Calls the Hub directly with its client token. |
| Local CLI | Works on the database without this API, under the same recording rules. |

The dashboard connects straight to the Hub’s address for these calls. It ignores proxy settings such as `http_proxy` and `HTTPS_PROXY`, so the caller’s token never goes to that proxy. It waits up to 30 seconds and follows no redirect. It returns the Hub’s status, body, and `Retry-After` to a browser, except for the token in a redemption. A client’s new token does reach the browser, because the operator has to copy it. An MCP tool that makes a change instead answers as [every MCP tool does](#mcp-server): a refusal or failure is a tool result with `isError`, holding the Hub’s `error` and `code`. A [delivery test](#test-alert-delivery) that did not succeed holds its `change` instead.

Devices, clients, grants, waiting codes, and change records are ordinary dashboard reads. They never include a token, a code, or a hash.

### Device cookie

Redeeming an approval code sets the cookie. Page scripts cannot read it.

| Attribute | Value |
| --- | --- |
| Name | `__Secure-heimdall-device` over HTTPS, `heimdall-device` over plain HTTP. If both arrive, the dashboard uses `__Secure-heimdall-device`, in whatever order the browser sends them. |
| `Secure` | Set over HTTPS only. The scheme comes from the `Origin` of the redeeming request, not from a forwarded header. |
| `HttpOnly`, `SameSite=Strict` | Always set |
| `Path` | `/api/v1/operator`, so page loads, reads, and MCP calls never carry it |
| `Domain` | Not set. The cookie stays with the exact host name. |
| `Max-Age` | 400 days, the longest browsers allow. `GET /self` renews it. The Hub sets no expiry on the token. |

Over plain HTTP, the token is only as private as the network. Use loopback, an encrypted private network, or an HTTPS proxy. Browsers share cookies across the ports of one host name, so another site there can receive this cookie if a page calls the same path on it.

The Hub refuses a revoked device’s next request. The dashboard leaves the refused cookie in place, where it has no use, and redeeming a new code replaces it. It never deletes a cookie, because another dashboard on the same host name can have set it. Two dashboards on one host name share the cookie, so approving a browser on one ends its approval on the other. Give each its own host name.

An installed web app can keep cookies apart from the browser that installed it. If it opens as read-only, enter a separate approval code inside the app. If the app copied the browser’s cookie, both are one approved device and revoking it ends both.

### Check the origin

The dashboard applies these rules to every request here except GET. A failure answers 403 `cross_origin` and never reaches the Hub.

1. `Origin` must be present and hold an `http` or `https` origin.
2. If `Sec-Fetch-Site` is present, it must be `same-origin`. The browser sets this header, and page scripts cannot change it. It holds behind a proxy that rewrites `Host`.
3. If `Sec-Fetch-Site` is absent, the host and port in `Origin` must match `Host`. Browsers omit the header on plain HTTP outside loopback. There, a proxy must preserve `Host`.

The dashboard reads no `Forwarded` or `X-Forwarded-*` header and needs no public address setting. Every page it serves also refuses to be shown in a frame, so a page of another site cannot place its own content over the dashboard’s controls. A program outside a browser can forge all three headers, but it does not hold the cookie.

### Approval endpoints

Paths are relative to the base path. `<id>` is the identifier of one device or one waiting code.

| Request | Who | Result |
| --- | --- | --- |
| `GET /self` | Anyone | `caller` and `operations` |
| `POST /approval-codes` with `{}` | Approved device | `approvalCode` with `id`, `code`, and `expiresAt` |
| `DELETE /approval-codes/<id>` | Approved device | Withdraws a waiting code, whoever issued it |
| `POST /devices` with `{"code":"7K3M-Q9XA","name":"iPhone"}` | Anyone with a code | `device` with `id` and `name`. The Hub adds `token`, which the dashboard moves into the cookie and removes from the body. |
| `PUT /devices/<id>/name` with `{"name":"Desk Firefox"}` | Approved device, for any device | `device` with `id` and `name` |
| `DELETE /devices/<id>` | Approved device, for any device | Revokes the device and withdraws the waiting approval code and [Pairing codes](#pairing-code-endpoints) it issued |

`caller` holds `kind` (`device` or `client`), `id`, and `name`. It is null without a credential. `operations` lists the [operation names](#change-records) that this Hub version supports and this caller can use. A client with one of several grants for an operation has it in the list, such as `purge_system` for a client that can purge transcripts only. It leaves out `approve_device`, which a code authorizes instead of a caller. A revoked or unknown token gets 401.

**Approval codes.** A code has the form of a [Pairing code](#pairing) and lasts 10 minutes. It names no device. Each issuer, which is the local CLI or one approved device, has at most one waiting code. Issuing again replaces that issuer’s code and leaves the others. Send a code only in a request body, never in a URL.

**Device names.** The new device sends its own name with the code. A name is display text of 1 to 40 Unicode characters after trimming, with no control characters. Two approved devices cannot hold the same name, compared without case. Revoking a device frees its name.

**Redemption.** The Hub checks the code first. Only a valid code gets an answer about the name. A taken or invalid name leaves the code waiting and does not count as a failed redemption, so the device can try another name. `POST /devices` ignores any credential, so a browser with a revoked cookie can redeem a new code. If the browser was already approved, its earlier device stays in the list until it is revoked.

**Failed codes.** After 10 failed redemptions in a rolling minute, across all browsers, the Hub pauses redemption. Successes do not count. This limit is separate from the Pairing limit. Reaching one never pauses the other.

**Inspection and revocation.** Each device shows who issued its code and when it last used this API, or that it never has. The Hub stores a first use at once and later ones at most once an hour, so the time can trail by an hour. Redeeming the code is not a use. Revoking a device leaves the devices it approved and the clients it created in place.

**Recovery.** If every approved device is lost, use the local CLI on the Hub’s System. These commands work while the Hub and the dashboard are stopped. Redeeming the code needs both running.

| Command | Result |
| --- | --- |
| `heimdall-hub access approve` | Prints an approval code and its expiry |
| `heimdall-hub access devices` | Lists the approved devices with their `id` and name |
| `heimdall-hub access revoke <id>` | Revokes the device with that `id`, as the endpoint does. It takes no name, because any approved device can change a name. |
| `heimdall-hub access clients` | Lists the clients with their `id`, name, and grants |
| `heimdall-hub access revoke-client <id>` | Revokes the client with that `id`, as the endpoint does. A device can have the same `id`, so the commands are separate. |

A lost device keeps its name until it is revoked. Revoke it before you give a new device the same name.

### Client endpoints

Only an approved device can use these endpoints, whichever device created the client. The local CLI can [list and revoke clients](#approval-endpoints), but it cannot create one or set grants.

| Request | Result |
| --- | --- |
| `POST /clients` with `{"name":"deploy-agent"}` | Creates a client without grants. Answers `client` and its `token`. |
| `PUT /clients/<id>/grants` with `{"grants":["silence"]}` | Makes the list everything the client is granted. An empty list makes it read-only. A list that takes `pairing_codes` away also [withdraws the client’s waiting Pairing codes](#pairing-code-endpoints). Answers `client`. |
| `PUT /clients/<id>/grants` with `{"added":["silence"],"removed":["unpair"]}` | Adds and removes only the grants it names, and leaves the others as they are. Removing `pairing_codes` also [withdraws the client’s waiting Pairing codes](#pairing-code-endpoints). Answers `client`. |
| `POST /clients/<id>/token` with `{}` | Issues a new token, ends the old one at once, and withdraws the waiting [Pairing codes](#pairing-code-endpoints) the client issued. The `id`, name, and grants stay. Answers `client` and the new `token`. |
| `DELETE /clients/<id>` | Revokes the client and withdraws the waiting [Pairing codes](#pairing-code-endpoints) it issued |

`client` holds `id`, `name`, and `grants`. No other answer or read ever shows a client’s token.

**Two ways to set grants.** A request holds either `grants` or both `added` and `removed`. Any other combination answers 400 `invalid_request`, and so does a grant named in both lists. So does a name in any of these lists that is not a [grant](#grants) this Hub knows. Either list can be empty. The Hub applies `added` and `removed` to the list it holds when it makes the change, in one transaction. A change that another device made to any other grant therefore stays. Use this form to change a list that you read earlier, because `grants` also replaces what changed since. Adding a grant that the client has, or removing one that it lacks, changes nothing. A Hub without this form answers 400 `invalid_request` and changes nothing, although its `operations` lists `set_client_grants`. The dashboard then says that the Hub needs an upgrade, and does not send `grants` instead.

**Client names.** A client name follows the rule for a device name. Two clients cannot hold the same name, compared without case. A client can share its name with a device. Revoking a client frees its name. A client cannot be renamed.

**Inspection.** Each client shows its grants, the device that created it, when, and its last use, which the Hub stores as it does for a device. Reading over MCP is not a use.

### Silence endpoints

An approved device or a client with the `silence` [grant](#grants) can use these endpoints. The local CLI makes the same changes with [`heimdall-hub silence`](../hub/alerts.md#pause-delivery-during-maintenance).

| Request | Result |
| --- | --- |
| `PUT /systems/<name>/silence` with `{"until":"2026-12-22T14:00:00Z"}` | Holds alert delivery for that System until then, replacing any silence it has. Answers `silence`. |
| `DELETE /silences/<id>` | Ends that one silence, so delivery resumes |

`silence` holds `id`, `system`, `until`, `setAt`, and `setBy`. `setBy` has the `kind` of who set it (`cli`, `device`, or `client`), with an `id` and the name it has now or had last. Both are null for `cli`. A silence set before the Hub recorded this has the kind `unknown`.

**End.** Give `until` as an ISO 8601 date and time with seconds, and with `Z` or an offset such as `+02:00`. It must be in the future and at most 365 days away by the Hub’s clock. Any other end answers 400 `invalid_request`.

**Replacement.** A new end makes a new silence with its own `id`. The end that the System’s silence already has changes nothing, and the answer holds that silence. Clearing a silence that ended, was cleared, or was replaced answers `change` null and leaves the System’s current silence in place.

**Pairing.** Only a paired System can be silenced, and unpairing it ends its silence. If the Hub knows the System but it is not paired, the answer is 409 `conflict`. That includes a System that is only waiting on a Pairing code. If the Hub does not know the name, the answer is 404 `not_found`.

**Delivery.** Setting a silence waits for alert messages that the Hub is already sending, so none for that System leaves after the answer. If that takes more than 20 seconds, for example because ntfy is slow, the answer is 503 `unavailable` and nothing changed. A silence holds delivery only. Conditions stay visible and count toward health.

### Delivery test

An approved device or a client with the `delivery_test` [grant](#grants) can use this endpoint. The local CLI makes the same test with [`heimdall-hub delivery test`](../hub/alerts.md#test-delivery-again).

| Request | Result |
| --- | --- |
| `POST /delivery-tests` with `{}` | Sends one real, low-priority message to everyone who receives alerts. Answers `change`. |

The Hub sends through the delivery settings that it uses for alerts. The request cannot name a channel. The answer is 200 whether or not the message arrived, so read `change.outcome`. `change.reason` says what to check, without the topic, the token, or the server’s address.

| `outcome` | When |
| --- | --- |
| `applied` | ntfy accepted the message. That does not show that a device received it. |
| `failed` | ntfy, or the server at its address, refused the message, or the Hub never connected to it |
| `unknown` | The message may have arrived. There was no answer within 10 seconds, the connection ended before the answer, or a proxy answered 502 or 504 for ntfy. |

**Refusals.** If delivery is off or not set up, or the Hub cannot read a stored secret, the answer is 409 `conflict` and `error` says which. So does a second test while one is being sent, whoever sent the first. Neither sends a message or leaves a record.

**Delivery status.** An accepted message ends the run of failed sends that **Hub status** shows. Any other outcome leaves the status as it was, so a failed test never starts that run or moves its start.

**Interrupted test.** If the Hub stops before it records the result, the outcome stays `unknown`. Another test can start 15 seconds after that one began.

### Delivery settings endpoint

An approved device or a client with the `delivery_settings` [grant](#grants) can use this endpoint. The local CLI does the same with [`heimdall-hub delivery set`](configuration.md#change-delivery-from-the-command-line).

| Request | Result |
| --- | --- |
| `PUT /delivery-settings` with `version` and what changes | Stores the whole change as one new version, or none of it. Answers `delivery` with `version`, `active`, and `problem`. |

```json
{
  "version": 3,
  "channel": {
    "server": "https://ntfy.example",
    "topic": "replace-with-your-topic",
    "token": "replace-with-your-token"
  },
  "dashboard": "https://dashboard.example",
  "on": true
}
```

**What to send.** `version` is `delivery.version.storedVersion` from [`hub_settings`](#hub-settings). Every other key is optional, and what you leave out stays as it is. A null `token` removes the token. `{"localFile": true}` in place of a `topic` or `token` takes it from the [file on the Hub’s System](configuration.md#secrets-in-local-files). A request cannot name a path.

**Write only.** No answer, error, or change record holds a topic or a token. A change record gives each as `set`, `local_file`, or `not_set`, and gives the server and the dashboard address with any path shown only as `…`. A malformed request answers `invalid_request` without repeating any of it.

**A new server.** A change of `server` must hold `topic` too, and `token` if one is set. Otherwise the answer is 400 `invalid_settings`, and `problems` names each missing field.

```json
{
  "code": "invalid_settings",
  "error": "Enter the topic again. The Hub never sends it to a server that it was not entered for.",
  "problems": [
    {
      "kind": "value",
      "system": null,
      "field": "channel.topic",
      "message": "Enter the topic again. The Hub never sends it to a server that it was not entered for."
    }
  ]
}
```

**An address with the topic in it.** Every reader can see the dashboard address. If its path holds the topic that is stored or given, the answer is 400 `invalid_settings` with `Give this address without the topic.` The same holds for a `server` and the topic given with it. The Hub does not compare a topic that comes from a local file or that it cannot read.

**When it applies.** The answer comes once the running Hub uses the change, as for [Condition limits](#condition-limits-endpoint). A test then uses it at once. Alerts use it from the next delivery pass, within 30 seconds. If the Hub is sending alert messages, the change waits for them to finish on the old channel, so the answer can take as long as those sends. No alert or recovery message starts on the old channel after the answer. If the wait passes 20 seconds, the answer is 503 `unavailable` and nothing changed. Turning `on` can send alerts that are open.

**Other refusals.** `stale_version` and `locked` work as for Condition limits. A managed channel has one lock for `channel.server`, `channel.topic`, and `channel.token`. If the Hub cannot use its key file, the answer is 409 `conflict` and its log says why.

### Pairing code endpoints

An approved device or a client with the `pairing_codes` [grant](#grants) can use these endpoints. The local CLI makes the same changes with [`heimdall-hub pair`](../collectors/pair.md). The Hub alone issues codes, and the Collector [redeems them](#pairing) as before.

| Request | Result |
| --- | --- |
| `POST /pairing-codes` with `{"system":"laptop-1"}` | Issues a code for that System. Answers `pairingCode`. |
| `DELETE /pairing-codes/<id>` | Withdraws that one waiting code, whoever issued it |

`pairingCode` holds `id`, `system`, `code`, `expiresAt`, and `paired`. **The code is a credential, and only this answer ever shows it.** Whoever redeems it reports as that System. The [`collectors`](#mcp-server) read gives a waiting code’s `id`, System, and expiry.

**System.** The Hub does not need to know the name. A name that breaks the [rule for System names](../collectors/pair.md#before-you-start) answers 400 `invalid_request`.

**Replacement.** A System has at most one waiting code. A new one gets its own `id` and replaces the one that is waiting, whoever issued it. If `paired` is true, the System’s Collector keeps reporting with its current token. Redeeming the code ends that token and starts a new pairing, which waits for its own first accepted Report.

**Withdrawal.** Withdrawing a code never touches a token or a newer code. A code that expired, was withdrawn, or was replaced answers `change` null. A code that was used answers 409 `conflict` while the System holds the token that it gave. To end that token, [unpair the System](#unpairing-endpoint).

**Codes that end with their issuer’s access.** Three changes also withdraw every waiting code that a device or client issued, in the same transaction:

- Revoking the device or client.
- Replacing the client’s token.
- Changing the client’s grants so that it loses `pairing_codes`. A change that leaves it that grant, or that finds it without one, withdraws nothing.

`change.detail.pairingCodes` of the answer names each withdrawn code. A code that someone else issued since for the same System stays. If a Collector redeemed a code first, its pairing stays, so [unpair the System](#unpairing-endpoint) to end it. Codes that the local CLI issued have no device or client to end with.

An earlier Hub lists the same names in its `operations` and makes the change, but it can leave the codes waiting. Its answer then has no `pairingCodes`: `change.detail` is null, or holds only `added` and `removed` for a change of grants. Any code that waits then still works, so withdraw it yourself.

### Unpairing endpoint

An approved device or a client with the `unpair` [grant](#grants) can use this endpoint. The local CLI does the same by System name with [`heimdall-hub unpair`](../hosting/maintenance.md#retire-a-system).

| Request | Result |
| --- | --- |
| `DELETE /pairings/<id>` | Ends that one pairing and answers `change` |

The [`collectors`](#mcp-server) read gives the `id` of each System’s pairing as `pairingId`. Redeeming a Pairing code always starts a pairing with a new `id`. If the pairing already ended or was replaced, the answer is `change` null and the System’s current pairing stays.

**What ends.** The System’s token, its waiting Pairing code, its silence, and its open alert deliveries end in one transaction. The deliveries close without a message. `change.detail` names the code and the silence that ended.

**What stays.** The Hub keeps the System’s Vitals, records, Conditions, and Sessions under the usual retention. The normal overview leaves the System out. Its [history](../hosting/maintenance.md#retire-a-system) stays readable, and pairing the same name again continues it.

**The Collector.** Unpairing sends the System nothing and uninstalls nothing. The Collector runs until someone stops it there, and each of its requests gets 403. To report again, it needs a new Pairing code. A Report or a transcript upload that the Hub was already storing can finish. It joins the history and pairs nothing. One that had only arrived gets 403 too.

**Delivery.** Unpairing waits for alert messages that the Hub is already sending, so none about that System leaves after the answer. If that takes more than 20 seconds, the answer is 503 `unavailable` and nothing changed.

### System purge endpoints

An approved device can use `POST /system-purges`. A client needs the [grant](#grants) for each part that `scope` names: `purge_monitoring`, `purge_transcripts`, or both. The local CLI does the same with [`heimdall-hub purge system`](../hosting/maintenance.md#delete-a-retired-systems-history), without a review.

| Request | Result |
| --- | --- |
| `GET /system-purge-preview?system=laptop-1` | What each part of that System’s history holds, and why the Hub would refuse a purge now. It needs no credential and changes nothing. |
| `POST /system-purges` with `system`, `scope`, and `review` | Starts the purge and answers `change`, whose `outcome` is `unknown` while it runs |

```json
{ "system": "laptop-1", "scope": ["monitoring"], "review": "5c0f1d…" }
```

**Scope.** `scope` lists `monitoring`, `transcripts`, or both. `monitoring` is everything that the System’s Reports left, with the Hub settings it has for itself and any locks on them. `transcripts` is its transcripts and every Session derived from them. Transcripts stay unless you name them.

**Preview.** A part that holds nothing is null. The counts are exact at `at`, except `sessions` and their cost, which come from stored totals and leave out what the Hub has not parsed yet. A purge deletes that too. `transcripts` is also null if only the paths of deleted transcripts are left, which a purge forgets only if `scope` names `transcripts`.

| Field | Content |
| --- | --- |
| `review` | What the confirmation sends back unchanged |
| `monitoring` | `rawVitals` with `samples` and `processReadings`, `rollups` with `vitals`, `disk`, and `processes`, `from` and `to` for the first and last Vitals, `conditions`, `harnessProcesses`, `jobRuns`, `records`, and `serviceStops`. `settings` names each setting of the System’s own with its `area`, `field`, `value`, and `manager`. |
| `transcripts` | `files`, `bytes` as stored, compressed, `sessions`, and their list-price `costUsd`. If `unpricedRequests` is above 0, the cost is a lower bound. |
| `refusal` | Null, or why the Hub would refuse. `kind` is `paired`, `code_waiting` with `pairingCodeId` and who `issued` it, or `purge_running` with the `system` it is about and when it `startedAt`. |

**Two checks.** The Hub checks before it answers, and again in the transaction that deletes. A request that fails the first check starts nothing.

| Answer | When |
| --- | --- |
| 409 `conflict` | The System is paired, a Pairing code waits for it, or another purge is running. An expired code does not count. |
| 409 `review_required` | `review` is missing, or something in the scope was not there when it was given: an upload, or a changed setting of the System’s own. What a prune or a transcript delete removed does not count. Nor do Sessions that the Hub parsed since. |

The rules are the same for a client, which needs no confirmation from a person. It must send the `review` of a preview too.

A purge that fails the second check deletes nothing and ends as `failed`. It also fails if the caller is revoked or loses a grant that the scope needs, or a setting of the System’s own changes, before the purge has finished.

**While it runs.** The purge outlasts the request. Its [change record](#change-records) says how it ended. A program can read that from `purges` in the [`collectors`](#mcp-server) MCP tool, in the entry whose `changeId` is the `id` of its `change`. A later preview does not say how a purge ended, because the System can hold something new by then. One purge runs at a time, from the operator API or the local CLI. Once the deletion has begun and until it ends, a new Pairing code for that System answers 503 `unavailable` after 2 seconds, and an upload with a token that has ended gets 403. The Hub judges no Conditions of that System in that time. It judges every other System as usual.

**If the Hub stops.** The purge deletes everything or nothing. One that did not finish is recorded as `failed` when the Hub stops, or else when it next starts. If the database is still ending what the purge was doing, the Hub looks again every 30 seconds.

### Condition limits endpoint

An approved device or a client with the `condition_limits` [grant](#grants) can use this endpoint. The local CLI changes one limit at a time with [`heimdall-hub settings set`](configuration.md#commands).

| Request | Result |
| --- | --- |
| `PUT /condition-limits` with `version` and `edits` | Stores every edit as one new version, or none. Answers `conditionLimits`. |

```json
{
  "version": 3,
  "edits": [
    { "system": null, "field": "disk.alert", "value": 88 },
    { "system": "server-2", "field": "disk.warning", "value": 82 }
  ]
}
```

**Version.** Read [`hub_settings`](#hub-settings) first and send its `conditionLimits.version.storedVersion`. If a newer version is stored by then, the answer is 409 `stale_version` with that `storedVersion`, and nothing changed. Read the limits again before you decide.

**Edits.** `field` is a [limit](configuration.md#limits-and-their-defaults) such as `disk.alert`. A null `system` means the fleet default. A null `value` clears the limit. A System then inherits the fleet default, and the fleet default is the built-in limit. Name each limit once. The Hub does not need to know the System, so you can set its limits before you pair it.

**Answer.** `conditionLimits` holds the stored `version`, whether it is `active` in the running Hub, and otherwise the `problem`. A stored change that is not active yet stays stored, and the Hub tries again. Edits that change no value answer `change` null and keep the version.

**Conflicts.** The Hub checks the limits that would result for the fleet and every System. If any do not hold together, the answer is 400 `invalid_settings` and nothing changed. This excerpt shows an alert of 88 against a warning of 84 that `server-2` sets for itself.

```json
{
  "code": "invalid_settings",
  "error": "disk.alert for server-2 must be above disk.warning by more than the recovery margin.",
  "problems": [
    {
      "kind": "gap",
      "system": "server-2",
      "lower": { "field": "disk.warning", "value": 84 },
      "upper": { "field": "disk.alert", "value": 88 },
      "gap": 4,
      "margin": 5,
      "inclusive": false
    }
  ]
}
```

`gap` is `upper` less `lower`. It must exceed `margin`, or may equal it if `inclusive` is true. A value outside its own range has the `kind` `value`, with its `field` and a `message`. A null `system` means the fleet default.

**Locks.** If a [manager](../glossary.md#hub-settings) holds a limit that the edits would change, the answer is 409 `locked` and nothing changed. No grant overrides a lock, and neither does an approved device. `locked` names each limit in the way and its manager. The manager’s own client is refused here too, because it changes a managed limit with its configuration document.

```json
{
  "code": "locked",
  "error": "disk.alert for the fleet default is managed by deploy-agent.",
  "locked": [{ "system": null, "field": "disk.alert", "manager": "deploy-agent" }]
}
```

### Prices endpoint

An approved device or a client with the `prices` [grant](#grants) can use this endpoint. The local CLI does the same with [`heimdall-hub prices source` and `prices override`](configuration.md#change-prices-from-the-command-line).

| Request | Result |
| --- | --- |
| `PUT /prices` with `version` and what changes | Stores the whole change as one new version, or none of it. Answers `prices` with `version`, `active`, and `problem`. |

```json
{
  "version": 3,
  "source": "https://prices.example/list.json",
  "add": [
    {
      "model": "example-model",
      "validFrom": "2026-10-01",
      "promptOver": 200000,
      "contextWindow": 1000000,
      "input": 4,
      "output": 15
    }
  ],
  "remove": [{ "model": "example-model", "validFrom": "2026-07-01" }]
}
```

| Key | Content |
| --- | --- |
| `version` | `version.storedVersion` from [`model_prices`](#model-prices), or `prices.version.storedVersion` from `hub_settings` |
| `source` | Optional. The [price source](configuration.md#price-settings): `litellm`, the address of a list, or `off`. |
| `add` | Optional. New overrides, with the keys of a [JSON entry](configuration.md#price-overrides-as-json). One that is there already refuses the change. |
| `change` | Optional. Overrides that are there. Each entry replaces every price of the override with its `model`, `validFrom`, and `promptOver`. |
| `remove` | Optional. Overrides that are there, by `model`, `validFrom`, and `promptOver` |

To move an override to another day or tier, `remove` it and `add` it in one request.

**Invalid prices.** The answer is 400 `invalid_settings`, and nothing changed. `problems` names each setting in `field` and, for an override, the key at fault in `part`. A duplicate, or an override that is not there, has no `part`.

```json
{
  "code": "invalid_settings",
  "error": "The override of example-model from 1 Oct 2026 for all prompts, the input price: Give a price of 0 or more.",
  "problems": [
    {
      "kind": "value",
      "system": null,
      "field": "override.example-model@2026-10-01",
      "part": "input",
      "message": "Give a price of 0 or more."
    }
  ]
}
```

**When it applies.** The answer comes once the running Hub prices requests by the change. Stored Session totals follow in the background, and `model_prices` counts them. A new list is fetched within seconds.

**Many overrides.** A body holds up to 16 KiB, which is about 100 overrides. Send several requests, each with the version that the last one answered. A provisioner can give a longer list to [`heimdall-hub settings apply`](configuration.md#configuration-document) on the Hub’s System, which has no limit.

**Other refusals.** `stale_version` and `locked` work as for [Condition limits](#condition-limits-endpoint). A lock covers one override or the source.

### Retention endpoints

An approved device can use `PUT /retention` for any change. A client needs a [grant](#grants) for what its edits do.

| The edits | A client needs |
| --- | --- |
| Shorten no window | `retention` |
| Only [shorten](../architecture.md#shorten-a-retention-window) | `shorten_retention` |
| Shorten one window and lengthen the other | Both |

| Request | Result |
| --- | --- |
| `GET /retention-preview?rawVitalsDays=7&rollupDays=365` | What those windows would delete at the next prune, as of now. It needs no credential and changes nothing. |
| `PUT /retention` with `version`, `edits`, and, to shorten from an approved device, `reviewedAt` | Stores every edit as one new version, or none. Answers `retention` with `version`, `active`, and `problem`. |

```json
{
  "version": 2,
  "edits": [{ "field": "rawVitalsDays", "value": 7 }],
  "reviewedAt": "2026-12-23T21:33:00.000Z"
}
```

**Edits.** `field` is `rawVitalsDays` or `rollupDays`. A null `value` clears it, and the [built-in default](configuration.md#retention-windows) applies again. If the default is shorter than the stored value, clearing is a shortening.

**Preview.** Leave out a window to keep its stored value.

| Field | Content |
| --- | --- |
| `version` | The stored version the preview was worked out against |
| `reviewedAt` | The Hub’s time of the preview. Send it back unchanged. |
| `shortens` | Whether either window becomes shorter than its stored value, or than the default where none is stored |
| `rawVitals`, `rollups` | For each window: its `days`, its `cutoff`, and the rows older than the cutoff. `rawVitals` counts `samples` and `processReadings`. `rollups` counts `vitals`, `disk`, and `processes`. `systems` counts the Systems they belong to. |
| `sessions` | How many Sessions would lose their link to the process that ran them. They keep their requests, costs, and project. |
| `nextPruneBy` | When the next prune is due, or null if the Hub cannot tell |
| `problems` | What makes these windows invalid, as for [Condition limits](#condition-limits-endpoint). Empty if they can be stored. |

The counts are exact at `reviewedAt`. The cutoff moves with the clock, so the prune also takes what has crossed it since.

**Confirm.** `reviewedAt` must be at most 10 minutes old and not in the future by the Hub’s clock. Without it, or with one outside those bounds, a shortening from an approved device answers 409 `review_required` and nothing changed. The answer to a client with the grant does not depend on `reviewedAt`.

**Other refusals.** `stale_version`, `locked`, and `invalid_settings` work as for [Condition limits](#condition-limits-endpoint). A window that is too short for a limit has a problem of kind `window`, with the `system`, the `limit`, its `minutes`, and the `leastDays` that would do.

### Configuration document endpoint

Only a client with the `configuration_document` [grant](#grants) can use this endpoint. An approved device gets 403 `forbidden` with a sentence that says so. The local CLI does the same with [`heimdall-hub settings apply`](configuration.md#commands).

| Request | Result |
| --- | --- |
| `PUT /configuration-document` with a [configuration document](configuration.md#configuration-document) as JSON | Applies all of it, or none. Answers `manager`, `conditions`, `delivery`, `prices`, and `retention`. |

The client’s name is the manager. The document names no version, because its [rules](configuration.md#configuration-document) decide what it changes, whatever is stored. A document larger than 16 KiB can go through the local CLI. Every document waits for alert messages that the Hub is already sending, as a [delivery change](#delivery-settings-endpoint) does.

`conditions`, `delivery`, `prices`, and `retention` each hold `version`, `active`, and `problem`, as for the [Condition limits endpoint](#condition-limits-endpoint). They add two lists. `released` has the `system` and `field` of each setting that the manager held and the document leaves out. `settings` has one entry for each setting the document names, as it is stored afterwards.

| Field | Content |
| --- | --- |
| `system`, `field` | The setting. A null `system` means the fleet default. It is always null for delivery, prices, and retention. |
| `value` | The stored value, or null for a cleared limit or a removed override. An override’s value holds its prices and `contextWindow`. `channel.topic` and `channel.token` are only `set`, `local_file`, or `not_set`. |
| `origin` | `initial`, `set`, or `imported` |
| `manager` | Who holds the lock, or null |
| `changed` | Whether the document set the value or locked it. A lock that the document ended is in `released` instead. |
| `left` | Why the document neither set nor locked it, or null if it did |

| `left` | Meaning |
| --- | --- |
| `equal` | It already had this value, and the lock if the document manages it. |
| `edited` | Its value was set by an edit, or by a managed value whose lock has ended. |
| `cleared` | Somebody cleared it. |
| `imported` | It came from startup configuration. |
| `other_manager` | It is another manager’s initial value. |
| `locked` | Another manager holds it, and this document gives only an initial value. |

A document that manages a setting another manager holds gets 409 `locked`. One that leaves limits in conflict, or delivery that is not valid, gets 400 `invalid_settings` with `problems`. Neither changes anything, in any area.

A document that [shortens a retention window](../architecture.md#shorten-a-retention-window) also needs the `shorten_retention` grant. Without it, the whole document gets 403 `forbidden` with a sentence that says so. Applying the same document again shortens nothing.

### Release endpoint

Only an approved device can use this endpoint. The local CLI does the same with [`heimdall-hub settings release`](configuration.md#commands).

| Request | Result |
| --- | --- |
| `POST /setting-releases` with `area`, `system`, `field`, and `version` | Ends the lock on that one setting. Answers `conditions`, `delivery`, `prices`, or `retention`, by the `area`, with `version`, `active`, and `problem`. |

```json
{ "area": "conditions", "system": null, "field": "disk.alert", "version": 3 }
```

`area` is `conditions`, `delivery`, `prices`, or `retention`. For delivery, `field` is `channel`, `dashboard`, or `on`, and `system` is null. For prices, `field` is `source` or the name of [one override](configuration.md#price-settings), and `system` is null. For retention, `field` is `rawVitalsDays` or `rollupDays`, and `system` is null. `version` is the `storedVersion` you read the lock at. If a newer version is stored, the answer is 409 `stale_version`, so a late repeat never ends a lock taken since. A release is a new version itself. The setting keeps its value and its origin. If nobody holds it, `change` is null.

**A release does not stop the manager.** Its next document that still manages the setting sets its value and locks it again.

### Grants

A client starts with no grants. Each grant allows one kind of change.

| Wire value | Allows |
| --- | --- |
| `silence` | Set and clear silences |
| `delivery_test` | Send a test message |
| `pairing_codes` | Issue and withdraw Pairing codes |
| `unpair` | Unpair a System |
| `condition_limits` | Change Condition limits, for the fleet and for any System |
| `delivery_settings` | Change the delivery channel, the dashboard address in messages, and whether delivery is on |
| `prices` | Change the price source and dated overrides |
| `retention` | Lengthen the retention windows |
| `configuration_document` | Apply a configuration document, for every setting it names. An approved device cannot make this change. |

Three more grants delete history for good, without a confirmation from a person.

| Wire value | Allows |
| --- | --- |
| `shorten_retention` | [Shorten](../architecture.md#shorten-a-retention-window) a retention window, and nothing else. A configuration document that shortens one needs it as well as its own grant. |
| `purge_monitoring` | [Purge](#system-purge-endpoints) the monitoring history of an unpaired System |
| `purge_transcripts` | Purge the transcripts of an unpaired System, with the Sessions derived from them |

No grant includes another, and a client that existed before an upgrade gains none. No grant covers approval codes, devices, clients, grants, or releases. The Hub reads the grants again in the transaction that makes a change, so a grant you remove applies to the client’s next change. A change already in that transaction finishes first, except a [purge](#system-purge-endpoints), which deletes nothing if its caller loses a grant it needs before it has finished.

### Answers and errors

A change answers 200 with `change`, its [change record](#change-records), beside any fields of its own. `change` is null if nothing needed to change. An operation that acts outside the database also answers 200 when it failed or its result is unknown, so read `outcome`. An error holds one sentence and a stable code. The sentence never repeats a submitted value. Three codes add fields that say [which limits conflict, which are locked, or which version is stored](#condition-limits-endpoint).

```json
{ "error": "This caller cannot make that change.", "code": "forbidden" }
```

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The body is malformed, too large, not sent as `application/json`, or has a field this Hub does not know. A silence’s end is out of range. It never counts as a failed code. |
| 400 | `invalid_settings` | The settings that would result do not hold together. `problems` says which. |
| 400 | `invalid_code` | The approval code is unknown, malformed, expired, replaced, withdrawn, or used. The answer does not say which. |
| 400 | `invalid_name` | The name breaks the rule for a device or client name. |
| 401 | `unauthorized` | The credential is missing, unknown, or revoked. |
| 403 | `forbidden` | The caller is known and cannot make this change. |
| 403 | `cross_origin` | The dashboard refused the request’s origin. |
| 404 | `not_found` | The System, device, or client to change does not exist. |
| 404 | `unknown_operation` | This Hub version has no such operation. |
| 409 | `name_taken` | Another approved device already holds the name, or another client does for a client name. |
| 409 | `conflict` | The current state rules the change out. The sentence says how. |
| 409 | `locked` | A manager holds a setting that the change names. `locked` says which and who. |
| 409 | `stale_version` | The settings changed since the caller read them. `storedVersion` is the version stored now. |
| 409 | `review_required` | The change deletes history, and its preview is missing, too old, or later than the Hub’s clock. For a purge, the System holds something new since. |
| 429 | `too_many_failed_codes` | `Retry-After` gives the wait in seconds. |
| 502 | `hub_unreachable` | The dashboard has no Hub address, or got no usable answer. |
| 503 | `unavailable` | The Hub could not complete the request. |

The Hub checks the credential, then the authority, then the body and target. A caller without authority learns nothing about the target. For a purge, the grant depends on the `scope` in the body, and for a change of retention also on the stored windows, so the Hub checks those next. In a redemption, the code takes the place of the credential.

### Repeat a change safely

After 502, 503, or a lost connection, the outcome is unknown. Read the current state, then send the same change again if it is still needed. No idempotency key exists. Every operation follows these rules instead.

- **Setting a state**, such as a device’s name, uses `PUT` with the complete wanted state. An end time is an instant, not a duration. Repeating it changes nothing.
- **Adding and removing a client’s grants** also uses `PUT`, but names only some of them. Repeating it changes nothing if nobody changed those same grants meanwhile. If another device did, a repeat overrides it for the grants it names. Repeating a request with `grants` instead overrides every change that another device made to the list meanwhile.
- **Changing Condition limits** names the version it was read at. If the first request went through, a repeat answers `stale_version`. Read the limits to see whether they are the ones you sent.
- **Changing alert delivery** also names the version it was read at, so a repeat answers `stale_version`. Read the settings to see whether they are the ones you sent. A topic or token reads only as `set`, `local_file`, or `not_set`.
- **Changing prices** also names the version it was read at, so a repeat answers `stale_version`. Read the prices to see whether they are the ones you sent.
- **Changing retention windows** also names the version it was read at, so a repeat answers `stale_version`. Read the windows to see whether they are the ones you sent.
- **Applying a configuration document** uses `PUT` with everything the manager wants. Repeating it changes nothing if nobody changed those settings meanwhile.
- **Releasing a setting** names the version it was read at. If the first request went through, a repeat answers `stale_version`.
- **Removing something** uses `DELETE` and names one instance by `id`, never by a name that can be reused. If it is already gone, the answer is 200 with `change` null. A code that was already used is different: withdrawing it answers 409 `conflict` and says so, because a device or Collector now holds a token. Revoke the device or unpair the System instead. After that, nothing holds the code’s token and withdrawing it answers `change` null. Unpairing also names the pairing it ends, so a late repeat cannot end a newer one.
- **Purging a System** names what was reviewed. While the first purge runs, a repeat answers 409 `conflict`. After it, a repeat answers `change` null, because nothing in its scope is left. If the first one failed, the repeat starts another.
- **Issuing a code** uses `POST`. A repeat issues a new code, and the lost one never works. A new approval code replaces the one its issuer has waiting. A new Pairing code replaces the one its System has waiting, whoever issued it.
- **Redeeming a code** happens once. If the answer is lost, repeating it answers `invalid_code`. If the device then appears in the list as never used, its browser never received the token. Revoke that device, then issue and redeem a new code. Until it is revoked, it holds its name.
- **Creating a client** shows its token once. If the answer is lost, revoke that client and create it again. Until it is revoked, it holds its name.
- **Replacing a client’s token** uses `POST` and shows the new token once. If the answer is lost, replace it again. The client keeps its grants, and the lost token ends. Assume that the old token and the client’s waiting Pairing codes ended with the first request.
- **Sending a test message** can send a second one. If the answer is lost, check the device before you repeat it.

### Change records

| Field | Content |
| --- | --- |
| `id`, `at` | Record identifier, and time by the Hub System’s clock |
| `actor` | `kind` (`cli`, `device`, or `client`), with the `id` and `name` it had then. Both are null for `cli`. |
| `operation` | `issue_approval_code`, `withdraw_approval_code`, `approve_device`, `rename_device`, `revoke_device`, `create_client`, `set_client_grants`, `replace_client_token`, `revoke_client`, `set_silence`, `clear_silence`, `test_delivery`, `issue_pairing_code`, `withdraw_pairing_code`, `unpair_system`, `purge_system`, `change_condition_limits`, `change_delivery_settings`, `change_prices`, `change_retention`, `apply_configuration_document`, or `release_setting`. Later operations add names. |
| `target` | `kind`, `id`, and `name` of what changed. An approval code has no name, so its `name` is null. The `name` of a silence, a Pairing code, or a pairing is its System’s. A purge has the kind `system` and the System’s name, without an `id`. A delivery test has the kind `delivery_channel`, without an `id` or a `name`. A change to Condition limits, delivery, prices, or retention, or a release, has the kind `hub_settings` and the name `Condition limits`, `delivery settings`, `prices`, or `retention windows`, without an `id`. A configuration document has the kind `configuration_document` and its manager’s name, without an `id`. The whole field is null for `refused`. |
| `detail` | The operation’s own settings, such as an expiry. Never a credential. |
| `outcome` | `applied`, `refused`, `failed`, or `unknown` |
| `reason` | One sentence for `refused`, `failed`, or `unknown`. Null for `applied`. |
| `count`, `lastAt` | Number of attempts and time of the latest. `count` is 1 except for `refused`. |

The Hub writes the record in the same transaction as the change. An operation that acts outside the database, such as a test message, first records `unknown`. It then records `applied` if the other side accepted, or `failed` if it refused or was never reached. If the Hub cannot tell, for example after a timeout, the outcome stays `unknown`. A [purge](#system-purge-endpoints) also starts as `unknown`. The transaction that deletes records `applied`, and one that deleted nothing becomes `failed`. The new device is both the actor and the target of `approve_device`, and `detail.issuedBy` names who issued the code. For `rename_device`, `target` has the new name and `detail.previousName` has the old one. For `issue_approval_code`, `detail.expiresAt` has the expiry. For `set_client_grants`, `detail.added` and `detail.removed` list the grants that changed, which can be fewer than the request named. If `detail.removed` has `pairing_codes`, `detail.pairingCodes` lists the withdrawn Pairing codes. Otherwise that field is absent. For `set_silence`, `detail.until` has the end, and `detail.replaced` has the `id` and `until` of the silence it replaced, or null. For `clear_silence`, `detail.until` has the end it would have had. A silence that ends by itself, or with its System’s pairing, leaves no `clear_silence` record. For `issue_pairing_code`, `detail.expiresAt` has the expiry, and `detail.replaced` has the `id` and `expiresAt` of the waiting code it replaced, or null. For `withdraw_pairing_code`, `detail.expiresAt` has the expiry it would have had. For `revoke_device`, `revoke_client`, and `replace_client_token`, `detail.pairingCodes` lists the withdrawn Pairing codes. Wherever this list appears, it has the `id`, `system`, and `expiresAt` of each waiting code that the device or client had issued, and never the code. The list is empty if there was none, and none of them leaves a record of its own. If one of these four operations should have the list and does not, an earlier Hub made the change and withdrew no Pairing code. For `unpair_system`, `detail.pairingCode` has the `id` and `expiresAt` of the waiting code that ended with the pairing, and `detail.silence` has the `id` and `until` of the silence. Each is null if there was none, and neither leaves a record of its own. If `heimdall-hub unpair` finds only a waiting code, it records `withdraw_pairing_code`. For `purge_system`, `detail.scope` has the parts it covers, and `detail.settings` has the `area`, `field`, and `manager` of each setting that goes with the System. For `change_condition_limits`, `detail.edits` has each limit that changed with its `previous` value, where null means that it was not set, and `detail.version` has the version it became. For `change_delivery_settings`, it has the same two fields, and a topic or token reads only `set`, `local_file`, or `not_set`. For `change_prices`, it has the same two fields, and an address with a query shows `?…` in its place. For `change_retention`, it has the same two fields, and `shortened` lists the windows that became shorter. For `apply_configuration_document`, `detail` has the `manager`, and `areas` with each area that changed. Each area has its `edits` and `version`, and the settings that the document `locked` and `released`. For `release_setting`, `detail` has the `system`, the `field`, the `manager` that held it, and the `version`. Redeeming a Pairing code is the Collector’s act and leaves no record.

The Hub records a `forbidden` attempt as `refused`. Its `target` and `detail` are null. The Hub refuses most of these before it checks what the caller sent. For a client with one of several grants for an operation, it reads first which one the request needs: the edits of a change of retention, or the `scope` of a purge. It still records neither. An `invalid_settings` or `locked` attempt is also `refused`, with its `edits` and its `problems` or `locked` in `detail`. `detail.locked` names the locks in the way. For a configuration document, `detail.areas` has what it asked for in each area, and one record covers them all. A device’s or client’s refusals share one record for each operation and UTC day. That record counts them and has the `reason` and `detail` of the latest attempt. Each refusal of the local CLI has its own record. No other [error](#answers-and-errors) leaves a record, and neither does a request that changes nothing. When failed codes pause redemption, the Hub logs one line without the codes.

The Hub keeps change records for 365 days. The local CLI records the same operations. A [System’s purge](../architecture.md#purge-a-system) is recorded too. Its Service purge, transcript commands, and `prices update` are not operator operations and leave no change record. `heimdall-hub delivery test` needs the database, which holds the channel.

### When the Hub is unreachable or a different version

Reads come from the database and continue, except a preview of a deletion, which the Hub works out. The dashboard keeps the cookie, disables its controls, and says it cannot reach the Hub. It does not report the browser as unapproved. After a change with an unknown outcome, it says so and reads the state again.

| Difference | Behavior |
| --- | --- |
| Newer dashboard | It offers only what `operations` lists and says when the Hub needs an upgrade. A 404 without a JSON `code` means the Hub predates this API. |
| Older dashboard | It ignores operations and answer fields it does not know. |

Within `v1`, operations and fields are only added. The Hub refuses an unknown request field rather than ignoring it, so a newer caller never believes an unsupported setting applied.

## MCP server

`POST /mcp` on the dashboard answers Model Context Protocol clients over Streamable HTTP. Reading needs no login. The tools that [change a silence](#change-a-silence), [test alert delivery](#test-alert-delivery), [issue and withdraw Pairing codes](#issue-or-withdraw-a-pairing-code), [unpair a System](#unpair-a-system), [change Condition limits](#change-condition-limits), [change prices](#change-prices), [change retention windows](#change-retention-windows), [change alert delivery](#change-alert-delivery), [apply a configuration document](#apply-a-configuration-document), or [purge a System](#purge-a-system) need a client’s token. Send `Content-Type: application/json` and an `Accept` header that names both `application/json` and `text/event-stream`.

| Request | Response |
| --- | --- |
| A JSON-RPC request | 200 with one JSON body. The server never opens an event stream. |
| A JSON-RPC notification | 202 with no body |
| A request to listen for changes | 200 with a JSON-RPC error, code -32601. The server sends no notifications. |
| An `Accept` header without both types, on a 2025 protocol revision | 406 |
| Any method but POST | 405 |

The server keeps no session. Each read-only tool ignores any `Authorization` header, except the two previews that the Hub answers, `preview_retention` and `preview_system_purge`, which pass it on although they need none. A read-only tool returns the same JSON as `structuredContent` and as text. A refused input or a failed read returns a tool result with `isError` set inside a 200 response.

| Tool | Inputs | Maximum per answer |
| --- | --- | --- |
| [`fleet_health`](../../packages/schema/src/fleet-health-read.ts) | Optional `system` or `unpaired` (default `false`) | 100 Systems, 200 Conditions, 200 evidence gaps |
| [`collectors`](../../packages/schema/src/collectors-read.ts) | Optional `system` | 100 Systems, 100 Pairing codes for new Systems, 100 purged Systems, and 100 purges |
| [`system_vitals`](../../packages/schema/src/system-read.ts) | Required `system`, optional `range` (default `12h`) and `until` (default `now`) | 181 points, 90 gaps, 64 mounts in the latest sample |
| [`collector_usage`](../../packages/schema/src/system-read.ts) | Required `system`, optional `range` (default `12h`) and `until` (default `now`) | 181 points and 90 gaps |
| [`system_services`](../../packages/schema/src/system-read.ts) | Required `system`, optional `service` and `range` (default `24h`) | 200 Services and the 200 newest matching stops |
| [`system_jobs`](../../packages/schema/src/system-read.ts) | Required `system`, optional `job` | 200 jobs, each with its latest 14 runs and missed times from the last 14 cells on **Jobs** |

Names match exactly. A named System can be unpaired. `range` accepts `6h`, `12h`, `24h`, `7d`, `30d`, or `1y`. Give `until` as an ISO 8601 date and time with `Z` or an offset. A future end becomes `now`. A Vitals window that ends in the past is refused if it starts before the [rollups’ retention window](configuration.md#retention-windows). One that ends now is always answered, with the history that is left.

The Service window ends at `now` and includes ongoing stops however old. The Hub keeps completed stops for 90 days.

`collectors` gives each System what **Collectors** shows: its `state`, pairing with the `pairingId` that unpairs it, first and last accepted Report, Last seen, Collector version and platform, clock offset, transcripts waiting, the Hub's Stale System and Reports rejected Conditions, `asleepInferred`, and any replacement code's expiry and `id`. `firstAcceptedReport` is `unknown` for a pairing that sent an accepted Report before the Hub recorded first Reports. A code appears by its System, expiry, and `id` only. Unpaired Systems with history follow the paired ones. A named System can also be one that is only waiting on a code, or one that was purged.

`purged` lists each System whose monitoring history was purged and whose transcripts are kept, with the `files`, stored `bytes`, and `sessions` of its `transcripts`. `purgedAt` and `purgedBy` are null if no change record says. `purges` has the latest purge of each System, the newest first, with its `changeId`, `by`, `startedAt`, `outcome`, and `reason`. Match `changeId` with the `id` of the `change` you started, because a later purge of the same System replaces the entry. An `outcome` of `running` has not ended, and one of `failed` deleted nothing.

`fleet_health` gives each System its `silence`, or null when none holds its alerts. It has `id`, `until`, `setAt`, and `setBy`, as the [silence endpoints](#silence-endpoints) describe. `id` is null while the Hub is too old to give one.

`collector_usage` gives the Collector's own process on one System, not the whole System's Vitals. Each point holds a bucket's `cpuPercent` and `rssBytes`, each with the `average` over its `samples` and the `highest` single sample. CPU is in percent of all the System's `cpuCores`. A bucket with no Report has no point and falls in a gap. `latest` is the newest raw sample, or `null` once the Hub keeps none. Up to `12h`, buckets are 5 minutes wide, as on **Collectors**. Longer ranges widen them to stay within 181 points.

These six tools have no paging. `omitted` counts entries the caps dropped. Narrow by name or shorten the window. Each job’s `omittedRuns` counts distinct older runs, or is `null` for unknown history. Naming a job keeps the 14-run limit.

### Change a silence

The dashboard passes the request’s `Authorization` header to the Hub, and the Hub decides as it does for any [caller](#how-each-caller-reaches-the-hub).

| Tool | Inputs | Answer |
| --- | --- | --- |
| [`set_silence`](../../packages/schema/src/operator.ts) | Required `system`, and `for`, a duration as the CLI takes it, such as `30m`, `2h`, or `1d12h` | `change` and `silence` |
| [`clear_silence`](../../packages/schema/src/operator.ts) | Required `id`, from `fleet_health` or `set_silence` | `change` |

The dashboard turns `for` into the end that it sends to the Hub, by its own clock. Repeating `set_silence` therefore moves the end. The Hub refuses `365d` if the dashboard’s clock is ahead of the Hub’s.

A refusal by the Hub, a missing token, or an unreachable Hub returns a tool result with `isError`. Its text is JSON with the `error` and `code` of the [operator API](#answers-and-errors). After `hub_unreachable` or `unavailable`, read `fleet_health` before you repeat the call. A refused input, such as an invalid duration, returns one sentence and never reaches the Hub.

### Test alert delivery

[`test_delivery`](../../packages/schema/src/operator.ts) takes no input and sends one real message through the Hub’s [delivery test](#delivery-test). It is the only tool that reaches an outside service, and each call sends another message.

It answers `change` when ntfy accepted the message. If the `outcome` is `failed` or `unknown`, the tool result has `isError` and still holds `change`, with the `reason`. Every other error is JSON with `error` and `code`, as for a silence. After `hub_unreachable` or `unavailable`, the message may have been sent.

### Issue or withdraw a Pairing code

The Hub decides who may call these tools and answers refusals as for a [silence](#change-a-silence).

| Tool | Inputs | Answer |
| --- | --- | --- |
| [`issue_pairing_code`](../../packages/schema/src/operator.ts) | Required `system` | `change` and `pairingCode` |
| [`withdraw_pairing_code`](../../packages/schema/src/operator.ts) | Required `id`, from `collectors` or `issue_pairing_code` | `change` |

**The answer of `issue_pairing_code` holds the code, and no other answer does.** The Hub and the dashboard do not log it, but the agent’s Harness can keep it in a transcript. If the answer is lost, issue another code. The lost one then never works. After an unknown outcome, read `collectors`.

### Unpair a System

[`unpair_system`](../../packages/schema/src/operator.ts) takes the required `id` of one pairing, which is `pairingId` in `collectors`, and answers `change`. It calls the [unpairing endpoint](#unpairing-endpoint). The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence).

A null `change` means that the pairing had already ended or was replaced. After `hub_unreachable` or `unavailable`, read `collectors` before you repeat the call. Reads that name the System still answer from its history.

### Change Condition limits

[`change_condition_limits`](../../packages/schema/src/operator.ts) takes the `version` and `edits` of the [Condition limits endpoint](#condition-limits-endpoint) and gives its answer. The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence). The error text also holds `problems`, `locked`, or `storedVersion`. After `hub_unreachable` or `unavailable`, read `hub_settings` before you repeat the call.

### Change prices

[`change_prices`](../../packages/schema/src/prices.ts) takes the body of the [prices endpoint](#prices-endpoint) and gives its answer. The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence). The error text also holds `problems`, `locked`, or `storedVersion`. After `hub_unreachable` or `unavailable`, read `model_prices` before you repeat the call.

### Change retention windows

[`change_retention`](../../packages/schema/src/retention.ts) takes the `version` and `edits` of the [retention endpoint](#retention-endpoints) and gives its answer. **It shortens a window for a client with the `shorten_retention` grant, and the next prune then deletes history.** `reviewedAt` is for an approved device, so the tool does not take it. The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence). The error text also holds `problems`, `locked`, or `storedVersion`. After `hub_unreachable` or `unavailable`, read `hub_settings` before you repeat the call.

[`preview_retention`](../../packages/schema/src/retention.ts) takes an optional `rawVitalsDays` and `rollupDays` and gives the [preview](#retention-endpoints). It only reads and needs no token. The Hub answers it, so it fails while the Hub is stopped.

### Change alert delivery

[`change_delivery_settings`](../../packages/schema/src/delivery-settings.ts) takes the body of the [delivery settings endpoint](#delivery-settings-endpoint) and gives its answer. The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence). No answer or error repeats a topic or a token.

**What the agent sends stays in its Harness’s transcript.** Heimdall can also archive that transcript. To keep a secret out of it, enter the secret on **Hub settings** or with `heimdall-hub delivery set`, or send `{"localFile": true}`. After `hub_unreachable` or `unavailable`, read `hub_settings` before you repeat the call.

### Apply a configuration document

[`apply_configuration_document`](../../packages/schema/src/configuration-document.ts) takes the `initial` and `managed` parts of a [configuration document](configuration.md#configuration-document) and gives the answer of its [endpoint](#configuration-document-endpoint). The client’s name is the manager. The error text also holds `problems` or `locked`. No tool releases a lock, because a client cannot. After `hub_unreachable` or `unavailable`, repeating the call is safe.

### Purge a System

| Tool | Inputs | Answer |
| --- | --- | --- |
| [`preview_system_purge`](../../packages/schema/src/purge.ts) | Required `system` | The [preview](#system-purge-endpoints). It only reads and needs no token. The Hub answers it, so it fails while the Hub is stopped. |
| [`purge_system`](../../packages/schema/src/purge.ts) | Required `system`, `scope`, and `review`, from the preview | `change` |

**`purge_system` deletes history for good.** The Hub decides who may call it and answers refusals as for a [silence](#change-a-silence). The `outcome` in its answer is `unknown`, because the purge has only started, and that is not an error. Read `purges` in `collectors` for how it ended. A null `change` means that the Hub held nothing in the scope. After `hub_unreachable` or `unavailable`, read `collectors` before you repeat the call.

### Hub statistics

| Tool | Inputs | Maximum per answer |
| --- | --- | --- |
| [`hub_statistics`](../../packages/schema/src/statistics-read.ts) | None | All 13 statistics, with `latest` null for a missing reading |
| [`hub_statistics_daily`](../../packages/schema/src/statistics-read.ts) | Optional `statistic`, inclusive UTC dates `from` and `to` (`YYYY-MM-DD`), and `after` | 100 daily readings and 100 gaps |
| [`hub_refresh_passes`](../../packages/schema/src/statistics-read.ts) | Required `from` (inclusive) and `to` (exclusive) as ISO 8601 times with `Z` or an offset. Optional `after` | 200 passes in a window of at most 14 days |

Use the [statistics API](#statistics-api) names and cursors. Repeat the same query with `after` set to `next` until `next` is null. Each page reads a fresh snapshot. `omitted.readings` and `omitted.passes` count entries after this page.

Gaps and pass summaries cover the whole selection. The Hub retains daily readings for 365 days and passes for 14 days. Gaps start no earlier than the first retained reading of any statistic and end by `expectedThrough`. If `omitted.gaps` is positive, narrow the dates or select one statistic. An empty pass window outside retention gives no evidence of an idle Hub.

### Hub settings

[`hub_settings`](../../packages/schema/src/hub-settings-read.ts) takes an optional `system`, which narrows the Condition limits to that System. A name the Hub neither pairs nor gives limits of its own is refused.

The answer holds what **Hub settings** shows. Each applied value carries a `source` of `stored` (a Hub setting), `builtin`, `file` (hub.toml), `flag`, `environment`, or `unknown`. `unknown` comes from a Hub that recorded no sources. The answer also holds timer pass schedules and freshness.

`conditionLimits` holds the `builtin` set, the `fleet` default, and up to 100 `systems` that set their own. `omitted.systems` counts Systems past the cap. Naming a System does not lift it.

| Field of the fleet default or a System | Meaning |
| --- | --- |
| `limits` | Every limit the Hub judges by, with inherited ones filled in |
| `set` | The fields among them that this level sets. Null when an older Hub did not record them. |
| `source` | `stored` for limits from the Hub’s database. `file` for an older Hub that takes them from `hub.toml`. `builtin` for a fleet default that sets nothing. `unknown` when `set` is null. |
| `stored` | What the database holds for this level now, which can be newer than `limits`. Each has its `field`, `value`, `origin` (`imported`, `set`, or `initial`), `setBy`, `setAt`, and `manager`. `manager` names who locked it, or is null. For a value from a configuration document, the name in `setBy` is its manager’s. |

`conditionLimits.version` compares the `storedVersion` with the `activeVersion` that the running Hub recorded. Its `state` is `active` when they match and `pending` when they do not. It is `unknown` before the Hub has stored anything. `problem` says which version the Hub could not load and why. `startupIgnored` is true if `[conditions]` in `hub.toml` [has values with no effect](configuration.md#where-conditions-in-hubtoml-applies).

`delivery` holds what the running Hub uses and what is stored.

| Field | Meaning |
| --- | --- |
| `state` | `not_set_up`, `off` with the channel kept, `current`, `failing`, `cannot_send` if the Hub cannot read a stored secret, or `unknown` |
| `server`, `dashboard`, `on` | The settings in use. A server’s path shows only as `…`. |
| `topic`, `token` | `set`, `local_file`, or `not_set` |
| `unreadable` | Which stored secrets must be entered again |
| `source` | `stored`, or `file` for an older Hub that delivers by `hub.toml` |
| `stored` | Each stored setting with its `field`, `value`, `origin`, `setBy`, `setAt`, and `manager`, as for a limit |
| `version` | As for `conditionLimits` |
| `failingSince`, `lastPushAt`, `notPushed`, `openDeliveries` | How the alerts are doing |

`prices` has the `source` in use, how many models have an override, when a list was last fetched, and its `version`, as for `conditionLimits`. [`model_prices`](#model-prices) has the prices themselves.

`retention` holds the windows and the storage they take.

| Field | Meaning |
| --- | --- |
| `rawVitalsDays`, `rollupDays` | The windows that the running Hub uses. The `source` is `stored` or `builtin`, or `unknown` with a null `value` if it recorded none. |
| `stored` | Each stored window with its `field`, `value`, `origin`, `setBy`, `setAt`, and `manager`, as for a limit. A null `value` was cleared. |
| `version` | As for `conditionLimits` |
| `jobRunDays`, `serviceStopDays` | Fixed windows |
| `oldestSampleAt`, `oldestRollupAt` | The oldest of each that any System still has |
| `databaseBytes`, `transcriptBytes` | The size of the database, and of the transcripts in it |

The answer never holds a database URL, an ntfy topic or token, or a file path. A failed read answers with the same refusal as every tool and names nothing it could not reach.

### Model prices

[`model_prices`](../../packages/schema/src/prices-read.ts) takes an optional `model`, by its exact id without a date suffix. Prices are in dollars per million tokens.

| Field | Meaning |
| --- | --- |
| `source` | `active` is what the running Hub fetches from, and `stored` the setting with who set it, or null for the built-in list. `origin` says where `active` came from. While a change of the source is pending, that is not who set `stored`. `lastFetchAt` is when a fetched list was last applied. |
| `overrides` | Every stored override with its `field`, prices, `origin`, `setBy`, `setAt`, and `manager`. Up to 200. |
| `models` | The models that Sessions used, most requests first, and then those with only an override. Up to 50. |
| `version` | As for `conditionLimits` in [`hub_settings`](#hub-settings). While its `state` is `pending`, `overrides` can be newer than the prices in `models`. |
| `recalculation` | How many of the `sessions` are still `waiting` for their stored totals to follow the latest price, and how many `failed`. It says nothing of whether the change is active. |
| `latest` | The settings that the newest change stored or removed, with who made it |
| `unattributedRequests` | Requests that name no model, so nothing can price them |

Each model has `current`, its price today in each prompt tier. `source` in it is `override`, `fetched`, or `bundled`. **An empty `current` means unpriced, not free.** `history` is null unless you name the model. It then holds up to 200 dated prices, newest first. Within a tier, the price in use on a day comes from the first of `override`, `fetched`, and `bundled` that has an entry by then, and from its latest entry.

`omitted` counts the models, overrides, and history entries left out. An address with a query shows `?…` in its place.

### Session costs

All [`session_costs`](../../packages/schema/src/session-costs-read.ts) inputs are optional.

| Input | Values | Default |
| --- | --- | --- |
| `range` | `today` from local midnight, `7d` for 168 hours, or `30d` for 720 hours | `today` |
| `timeZone` | IANA time zone for midnight and chart buckets | `UTC` |
| `project`, `system` | Exact names. Both filters apply to every figure, including Sessions retained after a System purge. | All |
| `by` | `project`, `system`, `model`, or `harness` | `project` |
| `sort` | `cost`, `started`, `duration`, or `requests`, descending with running Sessions first | `cost` |
| `page` | Integer starting at 1 | 1 |

Each page holds up to 25 Sessions with up to 10 models each. A page past `pages` has no Sessions. `omitted.sessions` counts all matching Sessions outside the page. `omitted.models` counts models dropped on this page. The breakdown holds up to 50 rows in descending order of priced cost. Narrow the selection if `omitted.rows` is positive.

The totals and chart cover all matching requests, including subagents. The last bucket extends five minutes past `now` for clock differences. If a price is missing, `costUsd` is null and `pricedCostUsd` gives the lower bound in US dollars. Chart prices can change before stored totals catch up. See [Session time and list-price cost](dashboard-sessions.md).

[Read a record back](../integrations/records.md) · [Connect an agent](../integrations/agents.md) · [Reference](README.md)
