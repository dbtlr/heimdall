# Heimdall dashboard

The dashboard reads the Hub’s PostgreSQL database through TanStack Start server functions. It uses Bun’s SQL client and never writes to the database. It forwards a browser’s changes to the Hub’s [operator API](../../docs/reference/http.md#operator-api). See [architecture boundaries](../../docs/architecture.md).

- To use the dashboard, start with the [dashboard guide](../../docs/dashboard/README.md).
- To run a release, follow the [hosting guide](../../docs/hosting/README.md).
- Before changing or reviewing the interface, read the [design contract](DESIGN.md).

## Database URL

**Set `HEIMDALL_DATABASE_URL` to a disposable database before development.** Without that variable, the dashboard reads `[database] url` from `~/.config/heimdall/hub.toml`. That file can point to a live Hub. With the variable set, the dashboard forwards no change unless `HEIMDALL_HUB_URL` also names a disposable Hub.

The first database request opens the connection pool. The app can build and start without a database.

## Seed a scratch database

The seed script replaces data and resets history. Use a dedicated, empty PostgreSQL database. Never point the script at a real Hub.

1. Follow the [workspace setup](../../CONTRIBUTING.md).
2. From the repository root, set the URL for your scratch database. This example assumes you already created `heimdall_scratch` on a local test cluster.

   ```sh
   export HEIMDALL_DATABASE_URL=postgres://localhost/heimdall_scratch
   ```

3. In the same shell, load the sample fleet.

   ```sh
   bun run --cwd packages/dashboard seed
   ```

   The script prints each System’s status and a count of confirmed and unconfirmed items. This excerpt shows a healthy System, a System that needs attention, and a System with retained history.

   ```text
   gateway-1: up
   workstation-1: needs_you
   build-2: unpaired
   ```

4. Start the development server in the same shell.

   ```sh
   bun run --cwd packages/dashboard dev
   ```

5. Open the local URL that Vite prints. On **Activity**, set **24 h** and pin a Session on `workstation-1`. Follow the [load investigation](../../docs/dashboard/investigate-load.md) to check the selected sample.

The [seed script](scripts/seed.ts) also creates Service stops, failed jobs, pending updates, stale checks, and disk Conditions. It refuses a database with unrelated tables and no Hub schema, or a System outside the sample fleet.

## Run

Run these commands from the repository root. Keep the scratch URL set when you serve the app.

| Task | Command |
| --- | --- |
| Develop on a specific port | `bun run --cwd packages/dashboard dev --port 3100` |
| Build the app into `packages/dashboard/.output/` | `bun run --cwd packages/dashboard build` |
| Serve that build from source | `bun run --cwd packages/dashboard start` |
| Build and compile the standalone binary | `bun run build:dashboard` |
| Measure Agents queries against a disposable test database | `bun packages/dashboard/scripts/benchmark-agents.ts` |

Vite runs under Bun. Nitro’s `standard` preset inlines the static assets. The compiled binary in `dist/heimdall-dashboard` needs no adjacent asset directory.

The [Agents benchmark](scripts/benchmark-agents.ts) uses the test PostgreSQL harness. It verifies request counts and reports the first read, warm median, and worst duration for each period.

## Settings

See the [configuration reference](../../docs/reference/configuration.md) for listener settings. The [dashboard reference](../../docs/reference/dashboard.md#http-behavior) covers routes, caching, and timeouts.

## Run as a Service

Only a compiled binary can install or uninstall a Service. The [Service reference](../../docs/reference/services.md) covers commands and logs.

## Pages

The [dashboard guide](../../docs/dashboard/README.md) links to tasks and the [page reference](../../docs/reference/dashboard.md). The reference describes the current release. The design contract sets the direction for changes.

## Choose the browser checks to run

CI runs none of the `scripts/check-*.ts` browser checks. Before you open a pull request for an interface change, run each check that covers what you changed.

| Change | Check |
| --- | --- |
| Fonts or text layout | [check-inter.ts](#check-layout-while-inter-loads) |
| Themes or colors | [check-appearance.ts](#check-the-theme-on-first-paint) |
| Filters, navigation, page titles, or focus | [check-controls.ts](#check-the-shared-controls) |
| Dialogs, sheets, or changes to the Hub | [check-dialogs.ts](#check-the-dialogs) |
| Page loading, refresh, or errors | [check-recovery.ts](#check-recovery-from-a-failed-read) |

## Check both themes

Choose **System**, **Light**, or **Dark** under **Appearance** in **More**: from 1024 px the button with three dots at the end of the top bar, below it the last tab. Each browser keeps the choice under the `heimdall:appearance` key in local storage: `system`, `light`, or `dark`. The [resolver](src/lib/appearance.ts) runs from an inline script in `<head>` before the body paints. After hydration it applies changes from other tabs and, under `system` only, device changes. A missing, unknown, or unreadable value follows the device. Without JavaScript the server's Dusk stays.

To return to the default, choose **System**, or run `localStorage.removeItem('heimdall:appearance')` and reload. The header keeps its plum colors in both themes. The phone tab bar is plum in Dusk and warm white in Daylight. Use a test origin, such as a different port, so a choice does not reach the dashboard you use every day.

Use **Services** to check status words and marks together. Tab through the rows and check the focus indicator. On a Session’s **Cost** tab, check the process labels against the solid Harness fills. Use the [contrast thresholds](DESIGN.md#use-slate-consistently) on the rendered backgrounds.

## Doctor

[Check Hub capacity](../../docs/dashboard/check-the-hub.md#check-capacity-in-doctor) explains the chart dates, limits, and gaps.

## Check layout while Inter loads

Use the [sample fleet](#seed-a-scratch-database) and [serve a production build](#run). Keep the scratch database URL set in the server shell. From the repository root in another shell, install Chromium for the first run and pass the local dashboard URL to the check.

```sh
bun run --cwd packages/dashboard playwright-core install --only-shell chromium
bun packages/dashboard/scripts/check-inter.ts http://127.0.0.1:3000
```

The [check](scripts/check-inter.ts) delays the font at 390 px in Dusk and Daylight with JavaScript, and in Dusk without it. It fails if the Activity time axis or Home’s Systems section moves when Inter loads. A failure lists each text block above the section whose line count or height changed, with its text. Check which local fallback the browser used, then keep that text off a line break that the two faces place differently.

## Check the theme on first paint

Use the same seeded production build. From the repository root, pass the local dashboard URL to the check.

```sh
bun packages/dashboard/scripts/check-appearance.ts http://127.0.0.1:3000
```

The [check](scripts/check-appearance.ts) opens **Services** in a new browser context for each case. It prints one line for each case and fails if any of these is untrue:

- With no stored choice, the dashboard follows the device, on a light and a dark device and through a device change. A stored `light`, `dark`, or `system` applies before the body is parsed and stays in effect through hydration. The check also reloads the page to confirm that `light` persists.
- Under `system`, the page follows a device change. Under `light` or `dark`, it does not.
- An unknown value, or storage that throws, follows the device without a page error.
- A choice made in **More** at 1440 px and on the phone's **More** page applies at once, and **Reload** keeps it from the first frame.
- A choice another tab stores applies without a reload.
- Without JavaScript, the page shows Dusk.
- The header and status area stay plum at 390, 768, 1024, and 1440 px in both themes.
- At 320, 390, 430, 640, and 768 px, the phone tab bar is warm white in Daylight and plum in Dusk. The check compares each surface, the tab ink, weights, and icon strokes, the Services badge and its ring, the focus ring, and the 56 px targets. It also checks that a three-digit badge clears the next icon and that the bar stays at the bottom after scrolling. From 1024 px the bar is hidden.

Against `bun run dev`, the check also fails on React hydration warnings. Production builds do not log them.

## Check the shared controls

The [pattern catalog](src/components/patterns/README.md) lists the shared controls. On the development server, open `/dev/patterns` to try one example of each. Use the same seeded production build to check them in a browser.

```sh
bun packages/dashboard/scripts/check-controls.ts http://127.0.0.1:3000
```

The [check](scripts/check-controls.ts) opens **Services** and a Session's **Trace** in new browser contexts. It fails if the server omits **Filter** or the checked **Show** choice, if Escape, **Cancel** or a press outside changes the URL, or if focus does not return to **Filter**. It checks where focus goes after you remove filters on Services and Activity, and whether the phone tabs cover a focused control on Maintenance. It also checks **Show** in the Services dialog, Back, a touch sheet, right to left, 44 px targets and 4.5:1 text in Dusk and Daylight at 390, 768, 1024 and 1440 px. At each width it opens pages from the keyboard, and fails if a page has the wrong browser title, or if its title does not take the focus with an outline. It also fails if a slow page takes the focus from the jump box. At 1024 and 1440 px it opens the top bar's **More** from the keyboard, and fails if focus stays outside the panel, if Escape leaves focus off **More**, if a press outside leaves it open, or if the panel has an **Administration** entry.

To compare what a change costs, run the [route measurement](scripts/measure-routes.ts) before and after it. It prints the scripts, styles and fonts each pilot route loads, and any console warning.

```sh
bun packages/dashboard/scripts/measure-routes.ts http://127.0.0.1:3000
```

## Check the dialogs

This check changes what the Hub holds: it adds and revokes clients and devices, issues and withdraws codes, sets and clears silences, and changes Hub settings. Run it only against a disposable Hub with the sample fleet, never a live one. Set `HEIMDALL_DATABASE_URL` and `HEIMDALL_HUB_URL` to the disposable database and Hub, serve the production build, and issue a code with `heimdall-hub access approve` against the same database.

```sh
bun packages/dashboard/scripts/check-dialogs.ts http://127.0.0.1:3000 <approval code>
```

The [check](scripts/check-dialogs.ts) has two parts:

- It opens each dialog from the keyboard at 390, 768, 1024 and 1440 px in Dusk and Daylight, types in it, and presses Escape. It fails if anything on the page moves when a dialog opens or closes, or once the typing in an editor is undone, if the dialog is not a sheet or a side panel where the width calls for one, or is one where it does not, if it passes the edge of the screen, if a button in it is under 44 px tall, or if focus does not return to the button that opened it.
- It makes each change at 390 and 1440 px and prints where focus lands. It fails if focus is lost, if the notice is cut off, or if a swipe on a phone closes a token that shows once. It also opens a row of each settings list and of **Collectors** and goes back, and fails if focus does not follow.

To keep a picture of each dialog and each result, pass a directory after the code. To run only some parts, pass part of their name after the directory, such as `purge` or `workOnSettings`.

## Check recovery from a failed read

Use the same seeded production build. From the repository root, pass the local dashboard URL to the check.

```sh
bun packages/dashboard/scripts/check-recovery.ts http://127.0.0.1:3000
```

The [check](scripts/check-recovery.ts) makes the server's reads fail in the browser, as a database outage does, then lets them through again. It prints one line for each case and fails if any of these is untrue:

- On **Fleet** or **Home**, **Jobs**, **Services**, **Activity**, a System, and a Condition, at 390 and 1440 px, a refresh during the outage keeps the page mounted with the same readings, header counts, and navigation, and adds **Couldn’t refresh this page** with **Last updated at** and **Retry**. **Retry** during the outage keeps the line. **Retry** from the keyboard after it removes the line and leaves focus on the page’s title.
- Agents opens a picked project, and the project opens a Session. During the outage, opening another Session, which the browser has not read, shows **Couldn’t load this page** inside the navigation. **Try again** from the keyboard during the outage keeps that page and leaves focus on its title. After the outage, it opens the Session and leaves focus on the Session’s title.
- At 390 and 1440 px, **Activity**, opened again during the outage after the browser has read it, shows **Couldn’t load this page**, and focus moves to that title.
- On **Jobs** at 1440 px, a refresh whose header reads alone fail keeps the header's counts and adds **Couldn’t refresh this page** with **Last updated at**.
- At 390 and 1440 px, opening another System from a System's page, or another range on **Activity**, during the outage shows **Couldn’t load this page**, never the previous address's readings.
- On **Jobs** at 1440 px, after a failed refresh, opening **Services** during the outage and going back once the server answers removes the line without waiting for the next refresh.
- On **Activity** at 1440 px, going back to a range whose readings the browser still holds during the outage keeps them, and **Last updated at** gives their time, not the header's newer one.
- On the landing page, crossing 1024 px in either direction during the outage shows **Couldn’t load this page** for the layout the page has not read, and **Try again** after it opens **Fleet** or **Home**.
- An unknown address shows **Page not found**, and **Go to overview** opens `/`.

To see the empty fleet pages, serve the dashboard from a migrated database with no paired System, with only unpaired history, or with one paired System that has not reported. The [reference](../../docs/reference/dashboard.md#empty-fleet-and-error-pages) lists each page.

## Mobile status area

The viewport uses `viewport-fit=cover`. Keep the fixed surface above the mobile header opaque and free of filters. Safari samples that surface while the page scrolls. A pseudo-element or a `theme-color` tag alone cannot provide the same target.

Narrow screens and coarse pointers get at least six pixels of coverage. Wide screens with a fine pointer use the reported top inset. Respect the side and bottom safe areas too.

The surface uses the plum `--bar` in both themes. The [manifest](public/manifest.webmanifest) uses the same color for `theme_color`, so installed-app chrome matches the header. Its `background_color` is the Dusk page, the default theme. A test in [styles.test.ts](src/styles.test.ts) keeps both colors in step with the stylesheet.

After layout changes, check the status area in an installed web app on a real iPhone. Desktop emulation can check spacing and scrolling alone.

## Updating an open page

See [page refresh and build updates](../../docs/reference/dashboard.md#page-refresh-and-build-updates) for the two update schedules and failure handling.

## Layout

| Path | Responsibility |
| --- | --- |
| [src/main.ts](src/main.ts), [src/application.ts](src/application.ts), [src/cli/](src/cli/) | Entry point, shared Service commands, and HTTP listener |
| [src/routes/](src/routes/) | Pages and API routes. Commit the generated [route tree](src/routeTree.gen.ts) without editing it by hand. |
| [src/server/](src/server/) | Server functions and queries. Pass a SQL client to each query for testing with the Hub harness. |
| [src/components/](src/components/), [src/lib/](src/lib/) | React components and shared helpers. [Chart scales](src/lib/chart-scale.ts) supply values for [plot labels and limits](src/components/plot-scale.tsx). |
| [src/components/ui/](src/components/ui/) | Card and the Recharts adapter. Follow [the design contract](DESIGN.md#choose-the-interaction) for interactive primitives. |
| [src/styles.css](src/styles.css) | Inter, Tailwind, and Slate tokens |
| [public/](public/) | Icons and the standalone [manifest](public/manifest.webmanifest) |

Keep the public favicon files identical to the repository [SVG](../../favicon.svg) and [ICO](../../favicon.ico). The ICO uses 16 and 32 px renders. The installed app uses `app.svg` with 192 and 512 px PNGs. Render the Apple touch icon at 180 px with a square background. iOS rounds the corners.
