# Heimdall reference

| Look up | Reference |
| --- | --- |
| Flags, environment variables, file keys, and defaults | [Configuration](configuration.md) |
| Service commands, log paths, and restart behavior | [Services](services.md) |
| Pairing, health, and Report responses | [HTTP endpoints](http.md) |
| MCP tool inputs and limits | [MCP server](http.md#mcp-server) |
| Dashboard pages and behavior | [Dashboard](dashboard.md) |
| Provisioner input and limits | [Record fields](../spec.md#fields) |
| Alert levels, recovery, and history | [Condition levels](../spec.md#condition-levels-and-history) and [System Conditions](../spec.md#system-conditions) |
| Record, run, and Service stop responses | [Reading records](../spec.md#reading-the-records-back) |
| Doctor measurements and thresholds | [Scale history](../spec.md#hub-scale-history) and [statistics API](../spec.md#statistics-api) |
| Transcript payloads and retries | [Upload protocol](../spec.md#upload-protocol) |
| Parsed requests, prices, and roles | [Session insight](../spec.md#session-insight) |
| Domain terms | [Glossary](../glossary.md) |

For the commands in your installed version, run the binary with `--help`. Add the command name before `--help` for its options. For example, `heimdall-collector record --help` lists the kinds of records a provisioner can supply.

[User guide](../README.md) · [Full specification](../spec.md) · [Architecture decisions](../decisions/README.md)
