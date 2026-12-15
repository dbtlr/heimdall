---
type: adr
title: ADR-0028 - Dashboard interactions use UI SDK behind shared components
description: "Heimdall owns the dashboard's appearance and reusable interactions. UI SDK supplies behavior for complex controls. Navigation stays with the router."
status: accepted
created: 2026-12-15
modified: 2026-12-15
---

# Dashboard interactions use UI SDK behind shared components

## Context

A range link changes the address. A choice inside a dialog can change a draft that the operator later cancels. Both can look like the same segmented control. Sharing their appearance must preserve Back, keyboard navigation and focus after dismissal.

The dashboard already has local controls, a shadcn/ui Card and a chart adapter for Recharts. Copying a new control into each feature makes the feature responsible for focus, keyboard handling and accessible names.

## Decision

This decision supersedes the shadcn/ui choice in [ADR-0015](0015-dashboard-is-its-own-app-reading-the-hubs-database.md) for interactive primitives only. Keep Card, the Recharts adapter, TanStack Start, Tailwind and the existing deployment and read boundaries.

- Prefer a native element when it provides the required behavior. Use router links for destinations and shareable views.
- Use [Vercel Labs UI SDK](https://github.com/vercel-labs/ui) for complex interactions. Only dashboard primitives in `src/components/ui` import public entries from `@ui-sdk/react` and `@ui-sdk/core`. They apply Heimdall's tokens and own focus, keyboard and dismissal behavior.
- Compose primitives into named interactions in `src/components/patterns`. Features supply data, URL state and domain rules. Follow the [dashboard design contract](../../packages/dashboard/DESIGN.md) when extending a pattern.

## Adoption

Start with a local exclusive choice and the Services filter dialog. Before production use, pin both SDK packages to the same exact version. Commit the `ui-sdk` skill bundled with `@ui-sdk/core`, dashboard agent instructions, working examples and checks for drift and import boundaries. Refresh them together on upgrades. Keep agent interaction tests in the test suite. This decision adds no runtime agent access and leaves [read-only MCP](0027-the-dashboard-serves-read-only-mcp-over-stateless-http.md) unchanged.

## Consequences

A feature can reuse the same interaction in either theme. A library upgrade can change focus timing, server rendering and the amount of JavaScript a route loads. Check those effects on the pilot routes before wider use. Keep an existing implementation until the replacement preserves its behavior.
