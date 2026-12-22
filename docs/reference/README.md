# Heimdall reference

| Look up | Reference |
| --- | --- |
| Flags, environment variables, file keys, and defaults | [Configuration](configuration.md) |
| Service commands, log paths, and restart behavior | [Services](services.md) |
| Pairing, health, and Report responses | [HTTP endpoints](http.md) |
| Who may change Hub state, and approval responses | [Operator API](http.md#operator-api) |
| MCP tool inputs and limits | [MCP server](http.md#mcp-server) |
| Dashboard pages and behavior | [Dashboard](dashboard.md) |
| Provisioner input and limits | [Record fields](records.md#fields) |
| Condition levels, recovery and history | [Conditions](conditions.md) |
| Record, run, and Service stop responses | [Reading records](records.md#read-records-back) and [Service stops](http.md#service-stops) |
| Doctor measurements and thresholds | [Scale history](../dashboard/check-the-hub.md#check-capacity-in-doctor) and [statistics API](http.md#statistics-api) |
| Transcript payloads and retries | [Upload protocol](http.md#transcript-uploads) |
| Parsed requests, prices, and roles | [SQL views](../insight-reader.md#what-the-views-hold), [prices](../sessions/prices.md) and [roles](../sessions/roles.md) |
| Domain terms | [Glossary](../glossary.md) |

For the commands in your installed version, run the binary with `--help`. Add the command name before `--help` for its options. For example, `heimdall-collector record --help` lists the kinds of records a provisioner can supply.

[User guide](../README.md) · [Architecture](../architecture.md)
