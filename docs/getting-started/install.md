# Install the binaries

Use the release binaries on Linux (x64 or ARM64) or macOS (Apple silicon). You need `curl` and either `sha256sum` or `shasum`.

Run the installers as the account that will run each Service. Each script downloads one binary from the latest GitHub release. It verifies the checksum against `SHA256SUMS` and runs `--version` before replacing an existing binary.

## Install the Hub and dashboard

On the System that will host the dashboard, run both installers.

```sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/heimdall/main/install-hub.sh | sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/heimdall/main/install-dashboard.sh | sh
```

## Install the Collector

Run this installer on each System you want to monitor. Include the Hub’s System if you want its readings too.

```sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/heimdall/main/install-collector.sh | sh
```

## Check the installation

The default directory is `~/.local/bin`. If your shell cannot find the binaries, add that directory to your search path.

```sh
export PATH="$HOME/.local/bin:$PATH"
```

On a single System with all three binaries, check their versions.

```sh
heimdall-hub --version
heimdall-dashboard --version
heimdall-collector --version
```

Each command prints its version. If a download, checksum, or compatibility check fails, the existing binary stays in place. Resolve the error before you start a Service.

## Pin a release

To use a specific [release](https://github.com/dbtlr/heimdall/releases), use the same tag for the script and `HEIMDALL_VERSION`. This example uses a past release to illustrate the syntax.

```sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/heimdall/v0.11.0/install-collector.sh \
  | HEIMDALL_VERSION=v0.11.0 sh
```

Set `HEIMDALL_INSTALL_DIR` on the `sh` command to choose another directory. The installers place files on disk. [Start the Services](README.md) separately.
