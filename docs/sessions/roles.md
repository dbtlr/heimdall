---
description: Tag opening messages so the dashboard can split list-price cost by role and trace separately launched Sessions.
---

# Track the cost of delegated work

If an agent delegates work, include a session tag in the opening message it sends. Heimdall uses the tag to group requests by role. A tag can also link a new Session to the Session that launched it.

## Label a review

1. [Enable transcript capture](capture.md) for both the launcher and the reviewer if they run on different Systems or use different sources.
2. In the reviewer’s first prompt, put the tag on its own line. Replace the example `parent` value with the launching Session’s Harness ID.

   ```text
   session-tag: role=review seat=architect parent=12345678-1234-4234-8234-123456789abc
   Check how the Collector handles an unavailable Hub.
   ```

3. After the Hub processes the transcript, open **Agents** in the dashboard. Select the review period and check **Cost by role**.
4. Open the new Session. Check **Launched by** for the expected launcher.

If you do not know the launcher’s ID, omit `parent`. An ID must stand alone without a System name or Harness prefix. An unresolved ID can resolve later when the Hub receives the launcher’s transcript.

## Tag syntax

Give each key once on a single line. Separate `key=value` pairs with spaces or tabs. Keys are case-sensitive. The parser skips malformed lines and ignores unknown keys.

- `role` is required. Both `role` and optional `seat` start with a lowercase ASCII letter. Use up to 63 lowercase letters, digits and hyphens in total.
- `parent` is optional. Use a Harness ID of at most 255 characters. Start with an ASCII letter or digit. The remaining characters can also include `_`, `.`, `:` and `-`.

## Label other work

Use a lowercase role such as `implementation` or `research`. Only `review` uses a seat. For example, an implementation subagent can start with this line.

```text
session-tag: role=implementation
```

The Hub uses the first valid tag before the model’s first response. It ignores a tag added later in the conversation. A T3 Code subagent preamble can supply a role when no valid tag exists. It supplies no seat or launcher.

A subagent with no readable role inherits the nearest role above it in the Session. Codex encrypts native subagent briefs, so those subagents always rely on inheritance. A reviewer’s untagged subagent therefore counts toward the same review seat.

## Compare a Session with its tree

A Session’s own total already includes its subagents. A separate Session launched by that agent has its own total. A `parent` tag links separate Sessions. It does not move a subagent out of its Session.

For example, suppose every request has a price.

```text
Main Session                       $4
├── Main conversation              $3
└── Implementation subagent        $1

Separately launched review         $2
```

The launcher’s **Tree total** is $6. Adding the subagent’s $1 again would count it twice. If the review has no matching launcher, its $2 still counts in the period’s review cost but stays outside this tree.

See [cost groups](../reference/dashboard-sessions.md#session-detail) and [price rules](prices.md).

[Sessions and transcripts](README.md)
