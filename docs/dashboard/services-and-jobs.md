# Check Services, jobs, and maintenance

The dashboard shows what each System’s provisioner recorded. If a Service or job is missing, [check its record](../integrations/README.md) before you interpret the fleet totals.

## Check a Service

1. Open **Services**. If several Systems run the same Service, use **Filter** to select the System.
2. Read the status beside the Service name, then open the row. Check the supervisor state and the health check, if the record specifies one.
3. Under **Stops**, select a stop. Compare the result and restart count with the Vitals in **Around the stop**.
4. In the history, look for a version change or a **Service down** Condition around that time. Open the Condition to see the Hub’s reason and when it cleared.
5. Return to the Service page, then select **‹ Services** to return to the list with the same filters. To remove a filter with the keyboard, focus its remove button and press Enter.

**Restarted** beside the status cannot tell you whether the operator planned the stop. For example, a release can cause a restart while every subsequent check passes. The status beside it says whether the Service recovered.

If the status is **Unknown**, open the System. Check when the Collector last sent Vitals and Service checks. An old passing check cannot confirm that a Service is running now. **Last known up** means the System is asleep and its last checks passed.

See [Service status and availability](../reference/dashboard.md#service-status-and-availability) for how a restart affects the fleet count and the availability percentage.

## Check a scheduled job

1. Open **Jobs**. Below 1024 px, open **More** and select **Jobs**.
2. Locate the job by name and System. Check the System’s schedule and time zone.
3. Compare **Latest run** with **Next due**. On a phone, these labels read **Latest** and **Next**. A backup that succeeded yesterday can be overdue today.
4. Read the run history from left to right. The newest entry is on the right.
5. Select the job name to view its runs. The job opens at the top of **Jobs**, and the other jobs stay below it. A job under Fleet’s **Latest runs** or on Home’s **Jobs** card opens the same view, as does **View runs** on a failing or overdue job’s line on Fleet. So does **View runs** on the System’s **Records** tab or on a Job failing or Job overdue Condition.
6. Read the runs from the newest. Select **Show N earlier runs**, where N is the count of hidden runs, to see the rest of the last 14. A solid square beside **Failed** marks the open failure: the latest run of a failing job. A striped mark beside **Failed** marks any other failure. The job’s status reads **Recovered** when its latest run passed right after a failed one.
7. Select **System records** to compare the recorded schedule with the scheduler on that System. Select **Show all jobs** to return to the complete list.

| What you see | What to check next |
| --- | --- |
| **Failing** | Check the job’s exit status and its own log. |
| **Overdue** | Check whether the System was awake long enough after the scheduled time. Look for a missing success report. |
| **Unavailable** | The Hub cannot say how the latest run went. Check the job’s own log, and see [a dropped result](../reference/dashboard.md#a-dropped-result). |
| **Failed**, without the alert mark | A run in the history failed, and it is not the open failure. Check the newer runs. If there are none, the Hub lacks the latest result, so check the job’s own log. |
| **no run history** | Check whether the Collector sent run history. The Hub can know the latest result without a full history. |
| **no runs yet** | Check when the job should first run. |
| **records no job named** | Check whether the provisioner removed or renamed the job, or whether the System is still paired. Use the links to the same job name on other Systems, if any. |
| A dashed entry | Check the scheduler and the code that reports each run. A missing record alone cannot show why the run is missing. |

A successful exit tells you what the job reported. For a backup, also verify that you can restore the output.

See [job schedules](../reference/records.md#jobs-and-runs) for grace periods and [job Conditions and history](../reference/conditions.md#jobs) for retention.

## Plan maintenance

1. Open **Maintenance**. Below 1024 px, look under **More**.
2. Check when each System last checked its packages. If the page warns that the list may be old, investigate that check first.
3. Review security updates, pending reboots, and available Service updates. For a Service, compare its installed version with the release on its upstream. Select the Service to open its checks and version history.
4. Apply the change through your provisioner or on the System. The dashboard reads the results.
5. After the next successful check, confirm the new version or the cleared reboot requirement.

The Hub keeps the last known pending packages when a check fails. A missing update list and **Up to date** mean different things. See [maintenance evidence](../reference/dashboard.md#maintenance-evidence).

[Dashboard guide](README.md)
