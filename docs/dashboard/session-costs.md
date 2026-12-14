# Trace a list-price estimate to a Session

Use **Agents** to find which projects, models, and Sessions account for an estimate. You need [transcript capture](../sessions/capture.md) for this view. The estimate uses model API list prices. Your subscription bill can differ.

## Find the project

1. Open **Agents**. Choose **Today**, **7 days**, or **30 days**.
2. Select **Project** above the chart. Look for a project with a large share of the priced requests.
3. Select that project in the legend. Check that the Sessions list now shows the project you chose.
4. Select **Open** beside the project name. Use the System lanes to find when work overlapped.
5. Open a Session to inspect its requests. To return to the filtered list, use the browser’s Back button.

If you see **At least**, the amount includes only the requests Heimdall could price. If a model has **No list price**, [check the price sources](../sessions/prices.md) before comparing its share.

## Check one model

1. On **Agents**, select **Model**. Changing the breakdown clears the project filter.
2. Select a model in the legend. Read the amount beside its name.
3. Open a Session in the filtered list. Select **Cost** to see how the total accumulated.
4. Open **Trace**. To isolate requests that used tools, select **Requests with tool calls**.

For example, one Session used two models today and started yesterday. Each view answers a different question.

| View | What it counts | List-price estimate |
| --- | --- | --- |
| First model in the legend | Today’s requests to that model | $3 |
| Filtered Session row | Both models today | $3 + $2 = $5 |
| Session page | Both models today and yesterday’s requests | $5 + $1 = $6 |

## Check the split by role

Compare **Cost by role** with the selected period’s total. The review column lists the seats that contributed to the estimate.

On the Session page, check the launching Session and the tree total when available. Adding the parent’s tree total to the child’s total counts the child twice.

For missing roles or launchers, [check the session tags](../sessions/roles.md). For differences between pages, see [time windows and price calculations](../reference/dashboard-sessions.md).

[Dashboard guide](README.md)
