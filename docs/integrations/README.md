---
description: "Choose an integration for recording installations, reading dashboard data, connecting an agent, querying Session insight, or receiving alerts."
---

# Integrate Heimdall

A provisioner can be a deployment tool, an installation script, or a person. You can monitor Vitals and capture Sessions without a provisioner. Add records when you want Heimdall to check what you installed.

## Provision a System or the Hub

| Goal | Guide |
| --- | --- |
| Show an installed version and check whether its Service runs | [Record an Application and a Service](provision.md) |
| Detect changed or missing files | [Record files for Drift checks](provision.md#check-files-for-drift) |
| See whether a backup finished or missed its schedule | [Report job runs](jobs.md) |
| Set starting values or lock limits on the Hub | [Apply Hub settings](provision.md#apply-hub-settings) |
| Use Fleet to install and operate Heimdall | [Running Heimdall with Fleet](../fleet.md) |

Heimdall compares a record with what the Collector observes on that System. Your provisioner can compare its own declarations with the records in the dashboard API. Heimdall never stores those declarations.

## Read data or receive alerts

Keep the dashboard and its API on a private network that only you can access. Reading them requires no login.

| Goal | Guide |
| --- | --- |
| Compare installations across Systems | [Read records from the dashboard](records.md) |
| Find out when a Service stopped | [Read Service stops](records.md#find-service-stops) |
| Track the Hub’s capacity and refresh times | [Read scale statistics](records.md#check-hub-capacity) |
| Let a coding agent ask which Systems need attention, silence alerts, test their delivery, issue Pairing codes, or unpair a System | [Connect an agent over MCP](agents.md) |
| Give an agent or provisioner its own identity and grants | [Set up a client](clients.md) |
| Query Sessions, requests, and Vitals with SQL | [Query the insight views](../insight-reader.md) |
| Receive a push when a Condition reaches alert | [Configure ntfy](../hub/alerts.md) |

See the [user guide](../README.md) for setup and the [reference](../reference/README.md) for field names, limits and response formats.
