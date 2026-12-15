# Dashboard agent guide

These instructions apply to `packages/dashboard`. The [design contract](DESIGN.md) sets how the dashboard looks and behaves. The [pattern catalog](src/components/patterns/README.md) lists the shared controls and one working example of each.

## Using UI SDK

Before using UI SDK, follow the repository's ui-sdk skill at
`../../skills/ui-sdk/SKILL.md`. Read the installed React guide
`node_modules/@ui-sdk/react/docs/llms.txt` first, then the pages for
the components you use. Use the repository copy even if a global skill exists.

For an interface, follow `references/build-interface.md` in the skill.
To build a new component or extend a behavior, also follow
`references/create-component.md`, search `node_modules/@ui-sdk/react/docs/core.md`
by heading and read `node_modules/@ui-sdk/react/docs/rendering.md` beside it.
Use the docs and .d.ts types. Resolve gaps with a focused test. Skip compiled JS.
Finish both paths with `references/agent-ready.md` and `references/testing.md`.

Read DESIGN.md and use the dashboard pattern catalog before adding a control.
Only src/components/ui may import public UI SDK component or behavior entries.
Keep agent interaction tests in the test suite. Do not expose a runtime bridge.

## Upgrade UI SDK

Follow the [upgrade steps](src/components/patterns/README.md#upgrade-ui-sdk) in the pattern catalog. Change both exact pins, the lockfile, the skill copy and these instructions in one change.
