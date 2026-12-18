---
description: "Use the dashboard API to verify records, investigate Service stops, and check the Hub’s capacity."
---

# Read records from the dashboard

The Collector sends Reports to the Hub. Your integration reads the stored records from the **dashboard**. The Hub writes to PostgreSQL. The dashboard reads from the same database.

```mermaid
flowchart TD
    C[Collector] -->|POST /api/v1/reports| H[Hub]
    R[Integration] -->|GET /api/v1/records| D[Dashboard]
    H -->|Writes records| P[(PostgreSQL)]
    D -->|Reads records| P
```

Each arrow shows who starts an operation. The dashboard can return the last stored records even when the Collector is offline.

Keep the API private. The dashboard has no login. These examples run on the dashboard’s System with the default address and port.

## Verify an installed version

1. After you [record an Application](provision.md), request the records for the fleet.

   ```sh
   curl -fsS http://127.0.0.1:3000/api/v1/records
   ```

2. In `systems`, find the entry with your System’s name.
3. In its `records` array, find the matching `kind` and `name`. An Application and a Service can have the same name.
4. Compare `record.version` with the version your provisioner installed.

This excerpt from an HTTP 200 response shows the Application on `laptop-1`. It omits timestamps and unrelated fields.

```json
{
  "systems": [
    {
      "system": "laptop-1",
      "records": [
        {
          "kind": "application",
          "name": "webapp",
          "record": { "name": "webapp", "version": "1.4.2" }
        }
      ]
    }
  ]
}
```

The version here comes from the Application record. For the state of the running Service, look in `checks.services`. Match `service` to the Service name. Check both `supervisor` and `health` entries when the Service has both checks.

## Check for missing records

If a System is absent, confirm that it is paired and has sent a Report. To include unpaired Systems and their last records, append `?unpaired=include` to the URL.

| In the System entry | Meaning | Next check |
| --- | --- | --- |
| `"records": null` | The Hub has no record set yet. | Check that the Collector has sent a Report with records. |
| `"records": []` | The set has no readable records. | Check `unreadable` before concluding that the set is empty. |
| `overBudget` in place of `records` | The record set exceeded 8 MiB. | Check `overBudget.bytes` and reduce the set on the System. |
| An older version | The last set still contains that version. | Compare `receivedAt` with the time of the update. |

The System entry’s `receivedAt` shows when the Hub received the **record set**. The Collector sends the set at startup, after changes, and about once per hour. A Report with only Vitals leaves the previous set in place.

The `checks` and `runs` sections have their own timestamps. For each job, `runs.jobs` shows the latest run and latest success. If `runs.unreadable` names the job, those results can be from an earlier Report.

See [record response fields](../reference/records.md#read-records-back) and the [dashboard endpoints](../reference/http.md#dashboard-reads).

## Find Service stops

To investigate a restart, filter the stops by System and Service.

```sh
curl -fsS 'http://127.0.0.1:3000/api/v1/service-stops?system=laptop-1&service=webapp'
```

For this Service, `stops` lists the newest stop first. Compare `stoppedAt` with `startedAt`. If `startedAt` is null, check `ongoing` and the latest supervisor state before assuming the Service is still down. A failed HTTP health check alone does not count as a [Service stop](../reference/conditions.md#services).

## Check Hub capacity

Use the same readings as [**Doctor**](../dashboard/check-the-hub.md) to track growth and delays in Session insight.

```sh
curl -fsS http://127.0.0.1:3000/api/v1/statistics
```

Find `max_requests` in `statistics`. Its `latest.value` measures the largest request count for one Session. Check `latest.quality` before interpreting the number. A null `latest` means the Hub has no reading yet.

To chart changes, use `/api/v1/statistics/daily`. To investigate individual refresh passes, use `/api/v1/statistics/passes` with a time range of up to 14 days. See the [Statistics API](../reference/http.md#statistics-api) for date filters and pagination.

[Integrations](README.md) · [User guide](../README.md)
