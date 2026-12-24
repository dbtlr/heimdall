import {
  ChangeConditionLimitsInputSchema,
  ChangeDeliverySettingsInputSchema,
  ChangePricesInputSchema,
  ChangeRetentionInputSchema,
  ClearSilenceInputSchema,
  CollectorUsageQuerySchema,
  CollectorUsageReadSchema,
  CollectorsQuerySchema,
  CollectorsReadSchema,
  ConditionLimitsChangedSchema,
  ConfigurationDocumentSchema,
  DeliverySettingsChangedSchema,
  DeliveryTestedSchema,
  DocumentAppliedSchema,
  FleetHealthQuerySchema,
  FleetHealthReadSchema,
  HubRefreshPassesQuerySchema,
  HubSettingsQuerySchema,
  HubSettingsReadSchema,
  HubRefreshPassesReadSchema,
  HubStatisticsDailyQuerySchema,
  HubStatisticsDailyReadSchema,
  HubStatisticsQuerySchema,
  HubStatisticsReadSchema,
  IssuePairingCodeInputSchema,
  PairingCodeIssuedSchema,
  PairingCodeWithdrawnSchema,
  PurgeSystemToolInputSchema,
  PricesChangedSchema,
  PricesQuerySchema,
  PricesReadSchema,
  RetentionChangedSchema,
  RetentionPreviewQuerySchema,
  RetentionPreviewSchema,
  SessionCostsQuerySchema,
  SessionCostsReadSchema,
  SetSilenceInputSchema,
  SilenceClearedSchema,
  SilenceSetSchema,
  SystemJobsQuerySchema,
  SystemJobsReadSchema,
  SystemPurgePreviewQuerySchema,
  SystemPurgePreviewSchema,
  SystemPurgeStartedSchema,
  SystemServicesQuerySchema,
  SystemServicesReadSchema,
  SystemUnpairedSchema,
  SystemVitalsQuerySchema,
  SystemVitalsReadSchema,
  TestDeliveryInputSchema,
  UnpairSystemInputSchema,
  WithdrawPairingCodeInputSchema,
} from '@heimdall/schema';
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { SQL } from 'bun';
import type { z } from 'zod';

import { DASHBOARD_VERSION } from '../version.ts';
import { readCollectorsAnswer } from './collectors-answer.ts';
import { readFleetHealth } from './fleet-health.ts';
import { NO_ANSWER } from './hub-call.ts';
import type { Body, CallHub, HubRequest } from './hub-call.ts';
import { field } from './hub-rows.ts';
import { readHubSettings } from './hub-settings.ts';
import { readPrices } from './prices.ts';
import { UNAVAILABLE } from './read-answer.ts';
import { readSessionCosts } from './session-costs.ts';
import { readHubRefreshPasses, readHubStatistics, readHubStatisticsDaily } from './statistics.ts';
import {
  readCollectorUsage,
  readSystemJobs,
  readSystemServices,
  readSystemVitals,
} from './system-read.ts';

// The dashboard's MCP server over stateless Streamable HTTP. Each read tool
// answers from the read a page uses. Each change tool passes the caller's own
// token to the Hub, which alone decides, and the dashboard writes nothing.

const FLEET_HEALTH_DESCRIPTION = [
  'Which Systems of the fleet need attention, and when the Hub last heard from each.',
  'For every System: its status, Last seen, the time of its newest Vitals, a count of its open',
  'Conditions at each level, and each open Condition with the level and reason the Hub set and how',
  'fresh the evidence behind it is, and any silence holding its alerts, with its id, end and setter.',
  'A System the Hub has never heard from reads never_seen, not up.',
  'Read-only. An answer holds at most 100 Systems and 200 Conditions and counts what it omitted;',
  'pass system to narrow the answer to one System, where the same caps apply.',
].join(' ');

const COLLECTORS_DESCRIPTION = [
  "Each System's pairing and Collector, and the Pairing codes waiting.",
  'Per System: its state, when it paired and the pairingId that unpairs it, its first accepted Report',
  '(unknown for a pairing older than the recording), its last accepted Report and Last seen, which a',
  'rejected Report or a transcript upload also moves, Collector version and platform, clock offset,',
  'transcripts waiting, the Hub’s Stale System and Reports rejected Conditions, and whether sleep is',
  'inferred. A code is named by its System, expiry and id, never its value. purged lists the Systems whose',
  'monitoring history was purged and whose transcripts are kept, and purges how the latest purge of each',
  'System ended: running, applied, or failed with the reason. Read-only. At most 100 of each,',
  'counting what was omitted; pass system to narrow, where the same caps apply.',
].join(' ');

const SET_SILENCE_DESCRIPTION = [
  'Hold alert delivery for one paired System for a time from now, such as 2h. Replaces any silence',
  'the System has, and repeating the call moves the end. Its Conditions stay visible and still count',
  'toward health; nothing on the System changes. Needs a client token with the silence grant in the',
  "MCP connection's Authorization header. An error is JSON with error and code. After",
  'hub_unreachable or unavailable the outcome is unknown: read fleet_health before trying again.',
].join(' ');

const CLEAR_SILENCE_DESCRIPTION = [
  "End one silence by its id, from fleet_health's silence or from set_silence, so alert delivery",
  'resumes and a Condition still at alert can send at once. A null change means that silence had',
  'already ended, or was replaced by one with another id. Needs a client token with the silence',
  "grant in the MCP connection's Authorization header. An error is JSON with error and code.",
].join(' ');

const TEST_DELIVERY_DESCRIPTION = [
  'Send one real, low-priority test message through the channel the running Hub delivers alerts to,',
  'so it arrives on the devices that receive them. Each call sends another. Success means that ntfy',
  'accepted it, not that a device showed it. An error with a change means the test ran: outcome',
  'failed did not arrive, and unknown may have, so check the device; reason says what else to check.',
  "Needs a client token with the delivery_test grant in the MCP connection's Authorization header.",
  'Any other error is JSON with error and code. After hub_unreachable or unavailable the message may',
  'have been sent.',
].join(' ');

const ISSUE_PAIRING_CODE_DESCRIPTION = [
  'Issue a Pairing code that connects one System’s Collector to the Hub. The answer is a credential,',
  'shown this once: hand pairingCode.code to the operator of that System only, or run',
  'heimdall-collector pair <code> there yourself, and store it nowhere. It works once, for 10 minutes.',
  'It replaces any code the System has waiting, whoever issued it. If paired is true, the existing',
  'Collector keeps reporting until the code is redeemed, and then its token stops working. Needs a',
  "client token with the pairing_codes grant in the MCP connection's Authorization header. An error is",
  'JSON with error and code. If the answer is lost, issue another; the lost code then never works.',
].join(' ');

const WITHDRAW_PAIRING_CODE_DESCRIPTION = [
  'Withdraw one waiting Pairing code by its id, from collectors or from issue_pairing_code. The',
  "System's current token keeps working, and no newer code is touched. A null change means that the",
  'code had expired, or was withdrawn or replaced. The error conflict means that it was already used,',
  'so only unpairing the System ends the token it gave. Needs a client token with the pairing_codes',
  "grant in the MCP connection's Authorization header. An error is JSON with error and code.",
].join(' ');

const UNPAIR_SYSTEM_DESCRIPTION = [
  'Unpair one System by its pairingId from collectors. At once its token stops working, its waiting',
  'Pairing code is withdrawn, its silence ends, and its open alert deliveries close without a message. Its',
  'history stays: Vitals, records, Conditions and Sessions, still readable by its name. This does not',
  'uninstall the Collector, which keeps running on the System and is refused until someone stops it',
  'there. To report again the System needs a new Pairing code. A null change means that the pairing',
  'had already ended or was replaced. Needs a client token with the unpair grant in the MCP',
  "connection's Authorization header. An error is JSON with error and code. After hub_unreachable or",
  'unavailable the outcome is unknown: read collectors before trying again.',
].join(' ');

const CHANGE_CONDITION_LIMITS_DESCRIPTION = [
  'Change the limits the Hub judges Conditions by, for the fleet or for one System, all of the edits or',
  'none. First read hub_settings: pass its conditionLimits.version.storedVersion as version. A null',
  'value clears a limit, so a System inherits the fleet default, and the fleet default goes back to the',
  'built-in limit. The running Hub uses the new limits for later judgments, without a restart, once',
  'conditionLimits.active is true. The error invalid_settings changed nothing: problems names each',
  'System and the limits that conflict. The error stale_version means that somebody changed them since:',
  'read them again before you decide. The error locked changed nothing: locked names each limit a manager',
  'holds, which stays as it is until the manager or an operator releases it. Needs a client token with',
  "the condition_limits grant in the MCP connection's Authorization header. An error is JSON with error",
  'and code. After hub_unreachable or unavailable the outcome is unknown: read hub_settings before',
  'trying again.',
].join(' ');

const CHANGE_DELIVERY_SETTINGS_DESCRIPTION = [
  'Change how the Hub delivers alerts: the ntfy server, topic and access token, the dashboard address in',
  'each message, and whether delivery is on. All of it applies, or none. First read hub_settings: pass its',
  'delivery.version.storedVersion as version. What you leave out stays. The topic and token are never',
  'read back: hub_settings says only whether each is set. What you type here stays in your own transcript,',
  'so ask the operator to enter a secret on Hub settings or with heimdall-hub delivery set instead, or give',
  '{"localFile": true} to take it from the file that the Hub’s startup configuration names. A new server',
  'needs the topic again, and the token if one is set, in the same call. Turning delivery off keeps the',
  'channel. The running Hub uses the change, without a restart, once delivery.active is true. Alerts that',
  'are open can then send at once. The error invalid_settings changed nothing: problems names each field.',
  'The error stale_version means that somebody changed them since. The error locked means that a manager',
  'holds the channel. Needs a client token with the delivery_settings grant in the MCP connection’s',
  'Authorization header. An error is JSON with error and code. After hub_unreachable or unavailable the',
  'outcome is unknown: read hub_settings before trying again.',
].join(' ');

const MODEL_PRICES_DESCRIPTION = [
  'The list prices the Hub costs requests at, in dollars per million tokens: the price source, every',
  'dated override with who set or manages it, and for each model that Sessions used the price in use',
  'today in each prompt tier, with where it came from: override, fetched or bundled. A model without a',
  'current price is unpriced, never free. Pass model for all its dated prices. version says whether the',
  'stored change is active; recalculation says, apart from that, how many Sessions still have totals at',
  'earlier prices. Read-only. At most 50 models and 200 overrides, counting what was omitted.',
].join(' ');
const CHANGE_PRICES_DESCRIPTION = [
  'Change where the Hub fetches list prices from, or its dated price overrides, in one change that is',
  'made whole or not at all. An override applies to one model from a UTC day on, for every prompt or for',
  'prompts over promptOver tokens, and wins over fetched and bundled prices in that tier. Give version',
  'from model_prices; stale_version means somebody changed prices since. invalid_settings names each',
  'setting and part at fault, and locked who manages one. The answer is active once the Hub uses the',
  'prices; stored Session totals follow later. A change is at most 16 KiB, so split a long list. Needs a',
  'client token with the prices grant in the MCP connection’s Authorization header. An error is JSON with',
  'error and code. After hub_unreachable or unavailable the outcome is unknown: read model_prices first.',
].join(' ');
const PREVIEW_RETENTION_DESCRIPTION = [
  'What the next prune would delete if raw Vitals or five-minute rollups were kept for these many days,',
  'exact at reviewedAt: the rows of each kind older than the cutoff, from how many Systems, and how many',
  'Sessions would lose the link to the process that ran them. A window you leave out keeps its stored',
  'length. shortens says whether the change would delete history that is kept now, and problems why the Hub',
  'would refuse it, such as a Condition limit that needs raw Vitals for longer. Read-only: it changes',
  'nothing, and needs no token. hub_settings has the windows in use.',
].join(' ');
const CHANGE_RETENTION_DESCRIPTION = [
  'Change how long the Hub keeps raw Vitals, five-minute rollups or both, all of the edits or none.',
  'Shortening a window deletes history for good: the next prune, within about an hour, deletes what is',
  'older, for every System, and nobody is asked first. Setting the longer window back before then keeps',
  'it. Sessions keep their requests, costs and project. Call preview_retention first, which counts what',
  'would go, and pass its version. A null value clears a window, so the built-in default applies again,',
  'which can be a shortening too. A longer window never brings back what was pruned. The running Hub uses',
  'the change, without a restart, once retention.active is true. The error invalid_settings changed',
  'nothing: problems names each value or limit at fault. The error stale_version means that somebody',
  'changed the windows since, and locked that a manager holds one. Needs a client token in the MCP',
  "connection's Authorization header: with the shorten_retention grant to shorten a window, with the",
  'retention grant for any other edit, and with both for a call that does both. An error is JSON with',
  'error and code. After hub_unreachable or unavailable the outcome is unknown: read hub_settings before',
  'trying again.',
].join(' ');
const PREVIEW_SYSTEM_PURGE_DESCRIPTION = [
  'What a purge of one unpaired System would delete, exact at the time in at. monitoring counts what its',
  'Reports left and names the Hub settings it has for itself, with any manager whose lock goes too.',
  'transcripts counts its transcript files, the Sessions derived from them and their list-price cost, a',
  'lower bound if unpricedRequests is above 0. A part that holds nothing is null. refusal says why the Hub',
  'would refuse now: the System is paired, a Pairing code waits for it, or another purge runs. Pass review,',
  'unchanged, to purge_system. Read-only: it changes nothing, and needs no token.',
].join(' ');
const PURGE_SYSTEM_DESCRIPTION = [
  'Delete the history of one unpaired System for good. Nothing brings it back, and nobody is asked first.',
  'scope names what goes. monitoring is everything its Reports left: Vitals, Conditions, job runs, Service',
  'stops, records and Harness processes, with the Hub settings it has for itself and any locks on them.',
  'transcripts is its transcripts, with every Session and cost derived from them. A part you do not name',
  'stays, and so do Hub capacity history and change records. First call preview_system_purge, and pass its',
  'review unchanged. The error review_required deleted nothing: the System holds something new since, so',
  'preview it again before you decide. The error conflict means that it is paired, that a Pairing code waits',
  'for it, or that another purge runs. The answer says that the purge started, with outcome unknown: read',
  'purges in collectors for how it ended, in the entry whose changeId is the id of change. A null change',
  'means that nothing in the scope was left. Needs a',
  "client token in the MCP connection's Authorization header with the purge_monitoring grant for monitoring,",
  'the purge_transcripts grant for transcripts, and both for both. An error is JSON with error and code.',
  'After hub_unreachable or unavailable the outcome is unknown: read collectors before trying again.',
].join(' ');
const APPLY_DOCUMENT_DESCRIPTION = [
  'Apply a configuration document of Hub settings under your own client name, its manager: all of it',
  'or none. An initial value applies where nothing was ever stored, or over your own earlier initial',
  'value, and never replaces an edit. A managed value replaces what is stored and locks it, so nobody',
  'else can change it. The document states everything you manage: a setting you managed before and leave',
  'out is released and keeps its value, so leaving out managed releases all of yours. A delivery channel',
  'is given whole and has one lock; give a secret as {"localFile": true} to keep it out of your transcript.',
  'To change one limit without locking it, use change_condition_limits. A document that shortens a retention',
  'window deletes history for good, as change_retention does. It also needs the shorten_retention grant, and',
  'without it the whole document is refused. The answer gives each setting as it is now, with left',
  'saying why the document did not change it. The error locked means that another manager holds a setting',
  'you manage, and invalid_settings that settings do not hold together; both changed nothing. Needs a client token with',
  "the configuration_document grant in the MCP connection's Authorization header. An error is JSON with",
  'error and code. After hub_unreachable or unavailable, applying the same document again is safe.',
].join(' ');

// A tool result that refuses or fails, in one sentence.
const refusal = (text: string): CallToolResult => ({
  content: [{ text, type: 'text' }],
  isError: true,
});

// A read's or a change's answer, as structured content and as the same JSON.
const answered = (result: Record<string, unknown>): CallToolResult => ({
  content: [{ text: JSON.stringify(result), type: 'text' }],
  structuredContent: result,
});

// The Hub's refusal of a change, or its failure, as the operator API words it,
// with what it says of the settings in the way.
const changeRefusal = ({ code, error, locked, problems, storedVersion }: Body) =>
  refusal(JSON.stringify({ code, error, locked, problems, storedVersion }));

type McpInput = {
  callHub: CallHub;
  database: () => Promise<SQL>;
  now: () => number;
  // Told of a read that failed, before the tool answers that it cannot, and of
  // a request the transport of the 2026-07-28 revision rejected.
  onError: (error: unknown) => void;
};

// The tools for one request, whose `Authorization` header only the tools that the Hub
// answers use, every change and the two previews, and only to pass it on.
const server = (
  { callHub, database, now, onError }: McpInput,
  authorization: string | undefined,
) => {
  const mcp = new McpServer(
    { name: 'heimdall', version: DASHBOARD_VERSION },
    { capabilities: { tools: { listChanged: false } } },
  );
  const annotations = {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  };
  const answer = async <Query extends object>(
    query: Query,
    read: (
      sql: SQL,
      input: { query: Query; now: number },
    ) => Promise<Record<string, unknown> | string | undefined>,
  ): Promise<CallToolResult> => {
    try {
      const result = await read(await database(), { now: now(), query });
      if (result === undefined) {
        return refusal(`The Hub holds no System named ${JSON.stringify(field(query, 'system'))}.`);
      }
      if (typeof result === 'string') {
        return refusal(result);
      }
      return answered(result);
    } catch (error) {
      onError(error);
      return refusal(UNAVAILABLE);
    }
  };
  // Asks the Hub for a change and answers what it says, in the fields `schema`
  // names: a newer Hub can add others. A change the Hub attempted outside its
  // database, and that did not succeed as far as it knows, is an error too, unless
  // the change `outlasts` its answer, which then only says that it started.
  const change = async (
    request: Omit<HubRequest, 'authorization'>,
    schema: z.ZodType<Record<string, unknown>>,
    { outlasts = false }: { outlasts?: boolean } = {},
  ): Promise<CallToolResult> => {
    const { body, status } = await callHub({ ...request, authorization });
    if (status !== 200) {
      return changeRefusal(body);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      onError(new Error('The Hub’s answer to a change is not one this version knows.'));
      return changeRefusal(NO_ANSWER.body);
    }
    const outcome = field(parsed.data.change, 'outcome');
    return outcome === 'failed' || (outcome === 'unknown' && !outlasts)
      ? { ...answered(parsed.data), isError: true }
      : answered(parsed.data);
  };
  mcp.registerTool(
    'fleet_health',
    {
      annotations,
      description: FLEET_HEALTH_DESCRIPTION,
      inputSchema: FleetHealthQuerySchema,
      outputSchema: FleetHealthReadSchema,
      title: 'Fleet health',
    },
    (query) => answer(query, readFleetHealth),
  );
  mcp.registerTool(
    'collectors',
    {
      annotations,
      description: COLLECTORS_DESCRIPTION,
      inputSchema: CollectorsQuerySchema,
      outputSchema: CollectorsReadSchema,
      title: 'Collectors',
    },
    (query) => answer(query, readCollectorsAnswer),
  );
  mcp.registerTool(
    'collector_usage',
    {
      annotations,
      description:
        "The Collector's own process on one System, not the whole System: CPU in percent of all its cores and resident memory in bytes, each bucket's average over its samples and highest sample, with gaps where the Hub has no Report, and the latest sample. Up to 181 points and 90 gaps. Shorten range to see narrower buckets.",
      inputSchema: CollectorUsageQuerySchema,
      outputSchema: CollectorUsageReadSchema,
      title: 'Collector usage',
    },
    (query) => answer(query, readCollectorUsage),
  );
  mcp.registerTool(
    'system_vitals',
    {
      annotations,
      description:
        'CPU, memory and load averages, sample counts and gaps for one System. Up to 181 points. Shorten range to see peaks. The latest sample is independent of the window and lists up to 64 disks.',
      inputSchema: SystemVitalsQuerySchema,
      outputSchema: SystemVitalsReadSchema,
      title: 'System Vitals',
    },
    (query) => answer(query, readSystemVitals),
  );
  mcp.registerTool(
    'system_services',
    {
      annotations,
      description:
        'Current Service status, latest checks and open down and restart Conditions on one System. A restart alone does not mean down. Up to 200 Services and 200 newest stops. Narrow by service or range.',
      inputSchema: SystemServicesQuerySchema,
      outputSchema: SystemServicesReadSchema,
      title: 'System Services',
    },
    (query) => answer(query, readSystemServices),
  );
  mcp.registerTool(
    'system_jobs',
    {
      annotations,
      description:
        'Recorded jobs on one System, their state, next scheduled time, latest runs and missed times. Up to 200 jobs and 14 runs per job. Narrow by job. A null history means earlier runs are unknown.',
      inputSchema: SystemJobsQuerySchema,
      outputSchema: SystemJobsReadSchema,
      title: 'System jobs',
    },
    (query) => answer(query, readSystemJobs),
  );
  mcp.registerTool(
    'hub_statistics',
    {
      annotations,
      description:
        "Doctor's latest readings for all 13 Hub statistics, including quality, levels and pending collection. A missing reading is null. These levels describe capacity, separate from System health.",
      inputSchema: HubStatisticsQuerySchema,
      outputSchema: HubStatisticsReadSchema,
      title: 'Hub statistics',
    },
    (query) => answer(query, readHubStatistics),
  );
  mcp.registerTool(
    'hub_statistics_daily',
    {
      annotations,
      description:
        'Up to 100 daily Doctor readings and 100 gaps. Use inclusive UTC days (YYYY-MM-DD) and statistic to narrow gaps. Pass next as after to continue readings. Every page covers the same gap range.',
      inputSchema: HubStatisticsDailyQuerySchema,
      outputSchema: HubStatisticsDailyReadSchema,
      title: 'Daily Hub statistics',
    },
    (query) => answer(query, readHubStatisticsDaily),
  );
  mcp.registerTool(
    'hub_refresh_passes',
    {
      annotations,
      description:
        'Read up to 200 Hub refresh passes in execution order. Pass next as after to continue. Outcomes, Hub runs and skipped ordinals cover the whole window; a skipped ordinal has no stored pass. Only the last 14 days are retained.',
      inputSchema: HubRefreshPassesQuerySchema,
      outputSchema: HubRefreshPassesReadSchema,
      title: 'Hub refresh passes',
    },
    (query) => answer(query, readHubRefreshPasses),
  );
  mcp.registerTool(
    'hub_settings',
    {
      annotations,
      description:
        'What the running Hub applied when it started and where each value came from: stored (a Hub setting), builtin, file (hub.toml), flag, environment or unknown. Alert delivery as the Hub uses it and as it is stored, with who set or manages each part and each secret only as set, local_file or not_set. Timer passes and storage. Retention windows as the Hub uses them and as they are stored, with who set or manages each. Condition limits from built-in to fleet default to each System that sets its own (up to 100, omitted counted): limits holds what the Hub judges by, stored what its database holds with each origin, and version whether the stored version is active or pending. Never database URLs, topics, tokens or paths.',
      inputSchema: HubSettingsQuerySchema,
      outputSchema: HubSettingsReadSchema,
      title: 'Hub settings',
    },
    (query) => answer(query, readHubSettings),
  );
  mcp.registerTool(
    'model_prices',
    {
      annotations,
      description: MODEL_PRICES_DESCRIPTION,
      inputSchema: PricesQuerySchema,
      outputSchema: PricesReadSchema,
      title: 'Model prices',
    },
    (query) => answer(query, readPrices),
  );
  mcp.registerTool(
    'preview_retention',
    {
      annotations,
      description: PREVIEW_RETENTION_DESCRIPTION,
      inputSchema: RetentionPreviewQuerySchema,
      outputSchema: RetentionPreviewSchema,
      title: 'Preview retention windows',
    },
    (query) => {
      const search = new URLSearchParams(
        Object.entries(query).map(([name, days]) => [name, String(days)]),
      ).toString();
      return change(
        { method: 'GET', path: `/retention-preview${search === '' ? '' : `?${search}`}` },
        RetentionPreviewSchema,
      );
    },
  );
  mcp.registerTool(
    'preview_system_purge',
    {
      annotations,
      description: PREVIEW_SYSTEM_PURGE_DESCRIPTION,
      inputSchema: SystemPurgePreviewQuerySchema,
      outputSchema: SystemPurgePreviewSchema,
      title: 'Preview a System purge',
    },
    ({ system }) =>
      change(
        {
          method: 'GET',
          path: `/system-purge-preview?${new URLSearchParams({ system }).toString()}`,
        },
        SystemPurgePreviewSchema,
      ),
  );
  mcp.registerTool(
    'session_costs',
    {
      annotations,
      description:
        'Agents list-price estimates in USD, including subagents. A null costUsd means pricedCostUsd is a lower bound. Period totals and chart cover every matching Session. Up to 50 breakdown rows and 25 Sessions per page, each with up to 10 models.',
      inputSchema: SessionCostsQuerySchema,
      outputSchema: SessionCostsReadSchema,
      title: 'Session list-price costs',
    },
    (query) => answer(query, readSessionCosts),
  );
  mcp.registerTool(
    'set_silence',
    {
      // It replaces a silence, and a repeat counts its time from later.
      annotations: {
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: SET_SILENCE_DESCRIPTION,
      inputSchema: SetSilenceInputSchema,
      outputSchema: SilenceSetSchema,
      title: 'Set a silence',
    },
    ({ for: forMs, system }) => {
      const until = new Date(now() + forMs).toISOString();
      const body = { bytes: JSON.stringify({ until }), type: 'application/json' };
      return change({ body, method: 'PUT', path: `/systems/${system}/silence` }, SilenceSetSchema);
    },
  );
  mcp.registerTool(
    'clear_silence',
    {
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: CLEAR_SILENCE_DESCRIPTION,
      inputSchema: ClearSilenceInputSchema,
      outputSchema: SilenceClearedSchema,
      title: 'Clear a silence',
    },
    ({ id }) => change({ method: 'DELETE', path: `/silences/${id}` }, SilenceClearedSchema),
  );
  mcp.registerTool(
    'test_delivery',
    {
      // It takes nothing away, but each call sends a message through ntfy.
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description: TEST_DELIVERY_DESCRIPTION,
      inputSchema: TestDeliveryInputSchema,
      outputSchema: DeliveryTestedSchema,
      title: 'Send a test message',
    },
    () => {
      const body = { bytes: '{}', type: 'application/json' };
      return change({ body, method: 'POST', path: '/delivery-tests' }, DeliveryTestedSchema);
    },
  );
  mcp.registerTool(
    'issue_pairing_code',
    {
      // It replaces a waiting code, and a repeat issues another.
      annotations: {
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: ISSUE_PAIRING_CODE_DESCRIPTION,
      inputSchema: IssuePairingCodeInputSchema,
      outputSchema: PairingCodeIssuedSchema,
      title: 'Issue a Pairing code',
    },
    ({ system }) => {
      const body = { bytes: JSON.stringify({ system }), type: 'application/json' };
      return change({ body, method: 'POST', path: '/pairing-codes' }, PairingCodeIssuedSchema);
    },
  );
  mcp.registerTool(
    'withdraw_pairing_code',
    {
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: WITHDRAW_PAIRING_CODE_DESCRIPTION,
      inputSchema: WithdrawPairingCodeInputSchema,
      outputSchema: PairingCodeWithdrawnSchema,
      title: 'Withdraw a Pairing code',
    },
    ({ id }) =>
      change({ method: 'DELETE', path: `/pairing-codes/${id}` }, PairingCodeWithdrawnSchema),
  );
  mcp.registerTool(
    'unpair_system',
    {
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: UNPAIR_SYSTEM_DESCRIPTION,
      inputSchema: UnpairSystemInputSchema,
      outputSchema: SystemUnpairedSchema,
      title: 'Unpair a System',
    },
    ({ id }) => change({ method: 'DELETE', path: `/pairings/${id}` }, SystemUnpairedSchema),
  );
  mcp.registerTool(
    'change_condition_limits',
    {
      // It replaces limits. A repeat is refused, since the version has moved on.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: CHANGE_CONDITION_LIMITS_DESCRIPTION,
      inputSchema: ChangeConditionLimitsInputSchema,
      outputSchema: ConditionLimitsChangedSchema,
      title: 'Change Condition limits',
    },
    (input) => {
      const body = { bytes: JSON.stringify(input), type: 'application/json' };
      return change(
        { body, method: 'PUT', path: '/condition-limits' },
        ConditionLimitsChangedSchema,
      );
    },
  );
  mcp.registerTool(
    'change_delivery_settings',
    {
      // It replaces settings. A repeat is refused, since the version has moved on.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: CHANGE_DELIVERY_SETTINGS_DESCRIPTION,
      inputSchema: ChangeDeliverySettingsInputSchema,
      outputSchema: DeliverySettingsChangedSchema,
      title: 'Change alert delivery',
    },
    (input) => {
      const body = { bytes: JSON.stringify(input), type: 'application/json' };
      return change(
        { body, method: 'PUT', path: '/delivery-settings' },
        DeliverySettingsChangedSchema,
      );
    },
  );
  mcp.registerTool(
    'change_prices',
    {
      // It replaces or removes an override. A repeat is refused as stale.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: CHANGE_PRICES_DESCRIPTION,
      inputSchema: ChangePricesInputSchema,
      outputSchema: PricesChangedSchema,
      title: 'Change prices',
    },
    (input) => {
      const body = { bytes: JSON.stringify(input), type: 'application/json' };
      return change({ body, method: 'PUT', path: '/prices' }, PricesChangedSchema);
    },
  );
  mcp.registerTool(
    'change_retention',
    {
      // It replaces windows, and a shorter one deletes history. A repeat is refused, since
      // the version has moved on.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: CHANGE_RETENTION_DESCRIPTION,
      inputSchema: ChangeRetentionInputSchema.omit({ reviewedAt: true }),
      outputSchema: RetentionChangedSchema,
      title: 'Change retention windows',
    },
    (input) => {
      const body = { bytes: JSON.stringify(input), type: 'application/json' };
      return change({ body, method: 'PUT', path: '/retention' }, RetentionChangedSchema);
    },
  );
  mcp.registerTool(
    'apply_configuration_document',
    {
      // It replaces and locks settings. A repeat changes nothing.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: APPLY_DOCUMENT_DESCRIPTION,
      inputSchema: ConfigurationDocumentSchema,
      outputSchema: DocumentAppliedSchema,
      title: 'Apply a configuration document',
    },
    (document) => {
      const body = { bytes: JSON.stringify(document), type: 'application/json' };
      return change(
        { body, method: 'PUT', path: '/configuration-document' },
        DocumentAppliedSchema,
      );
    },
  );
  mcp.registerTool(
    'purge_system',
    {
      // It deletes history. A repeat finds nothing left in the scope.
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
      },
      description: PURGE_SYSTEM_DESCRIPTION,
      inputSchema: PurgeSystemToolInputSchema,
      outputSchema: SystemPurgeStartedSchema,
      title: 'Purge a System',
    },
    (input) => {
      const body = { bytes: JSON.stringify(input), type: 'application/json' };
      return change({ body, method: 'POST', path: '/system-purges' }, SystemPurgeStartedSchema, {
        outlasts: true,
      });
    },
  );
  return mcp;
};

const authorizationOf = (request: Request | undefined) =>
  request?.headers.get('authorization') ?? undefined;

// One request of a client on a protocol revision from 2025, answered with one
// JSON body by a server and transport of its own. The SDK's own stateless
// serving of those revisions answers over an event stream instead.
const answerLegacy = async (input: McpInput, request: Request): Promise<Response> => {
  const mcp = server(input, authorizationOf(request));
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  await mcp.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await mcp.close();
  }
};

// The answer to a request to listen for changes. The server sends no
// notification, and the SDK would answer the request with an event stream.
const refuseListening = (id: unknown): Response =>
  Response.json({
    error: { code: -32_601, message: 'This server sends no notifications to listen for.' },
    id: typeof id === 'string' || typeof id === 'number' ? id : null,
    jsonrpc: '2.0',
  });

// The handler `/mcp` answers with. Each request gets a server of its own, so
// nothing is kept between requests, and only POST carries a message.
export const mcpHandler = (input: McpInput): { fetch: (request: Request) => Promise<Response> } => {
  const current = createMcpHandler(
    ({ requestInfo }) => server(input, authorizationOf(requestInfo)),
    {
      legacy: 'reject',
      onerror: input.onError,
    },
  );
  return {
    fetch: async (request) => {
      if (request.method !== 'POST') {
        return new Response('Only POST is answered here.', {
          headers: { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' },
          status: 405,
        });
      }
      const message: unknown = await request
        .clone()
        .json()
        .catch(() => undefined);
      if (field(message, 'method') === 'subscriptions/listen') {
        return refuseListening(field(message, 'id'));
      }
      return (await isLegacyRequest(request))
        ? answerLegacy(input, request)
        : current.fetch(request);
    },
  };
};
