# Trace a list-price estimate to a Session

Use **Agents** to find which projects, models, and Sessions account for an estimate. You need [transcript capture](../sessions/capture.md) for this view. The estimate uses model API list prices. Your subscription bill can differ.

## Find the project

1. Open **Agents**. Choose **Today**, **7 days**, or **30 days**.
2. In **List-price cost**, keep **Spend over time** and select **Project**. Look for a project with a large share of the priced requests.
3. Select that project's row beside the chart. Check that the Sessions list now shows the project you chose.
4. Select **Open** under the rows. The project page keeps the period. Use the System lanes to find when work overlapped.
5. Open a Session to inspect its requests. The totals show its lifetime cost and, below it, its share of the period, which matches the Session's amount in the Agents list.
6. To return to the filtered list, go Back to the project page and use its **Agents** link, or press the browser’s Back button twice.

If you see **At least**, the amount includes only the requests Heimdall could price. If a model has **No list price**, [check the price sources](../sessions/prices.md) before comparing its share.

## Check one model

1. On **Agents**, select **Compare models**. Each model's bars share one scale, so you can compare models bar by bar. Switching views clears a project filter.
2. Select a model's row. Read the amount beside its name.
3. Open a Session in the filtered list. Select **Cost** to see how the total accumulated.
4. Open **Trace**. To isolate requests that used tools, select **Requests with tool calls**. Select a request row to keep that request selected in **Timeline** and **Cost**.

For example, one Session used two models today and started yesterday. Each view answers a different question.

| View | What it counts | List-price estimate |
| --- | --- | --- |
| First model row | Today’s requests to that model | $3 |
| Filtered Session row | Both models today | $3 + $2 = $5 |
| Session page, lifetime | Both models today and yesterday’s requests | $5 + $1 = $6 |
| Session page, **Today** | Both models today | $5 |

## Check running work

While a Session runs, a strip above **List-price cost** shows it with its lifetime cost and its requests per five minutes over the last hour. Select its project to open the Session.

Keep the Session page visible to follow its cost and requests. The page refreshes every 15 seconds while the Session is running. After five minutes without a request, the figures stay fixed. If work resumes, reload the page or open the Session again.

## Check the split by role

Compare **Cost by role** with the selected period’s total. Select **Review by seat** to list the seats that contributed to the estimate.

On the Session page, check the launching Session and the tree total when available. Adding the parent’s tree total to the child’s total counts the child twice.

For missing roles or launchers, [check the session tags](../sessions/roles.md). For differences between pages, see [time windows and price calculations](../reference/dashboard-sessions.md).

[Dashboard guide](README.md)
