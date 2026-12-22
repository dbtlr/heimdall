import type { HubSettingsPass, HubSettingsRead, SettingSourceRead } from '@heimdall/schema';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import {
  limitChains,
  limitsNotices,
  sectionMarks,
  SETTINGS_SECTIONS,
  settingsSectionLabel,
  SOURCE_WORDS,
} from '../lib/hub-settings.ts';
import type { LimitChain, SettingsSection, ValueSource } from '../lib/hub-settings.ts';
import { sizeText } from '../lib/size.ts';
import { formatClock, formatDate, formatSpan, formatSpanShort } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import type { HubSettingsPage } from '../server/hub-settings-fn.ts';
import { DateTime, InZone } from './date-time.tsx';
import { DeliveryTest } from './delivery-test.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

const NUMBER = new Intl.NumberFormat('en-US');
const count = (n: number, one: string, many = `${one}s`) =>
  `${NUMBER.format(n)} ${n === 1 ? one : many}`;
const ms = (at: string | null) => (at === null ? undefined : Date.parse(at));

// Where a value came from, as a quiet label beside it. A value set by the
// operator takes foreground ink; a built-in or unknown one stays muted.
export function SourceLabel({ source }: { source: ValueSource }) {
  const quiet = source === 'builtin' || source === 'unknown';
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 text-xs leading-5 whitespace-nowrap',
        quiet ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      <span className="sr-only">Source: </span>
      {SOURCE_WORDS[source]}
    </span>
  );
}

function Literal({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[13px] break-all">{children}</span>;
}

const Unknown = () => <span className="text-muted-foreground">Unknown</span>;

// One labelled value with its source.
function Fact({
  children,
  label,
  source,
}: {
  children: ReactNode;
  label: string;
  source?: SettingSourceRead | undefined;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="min-w-0">{children}</span>
        {source !== undefined && <SourceLabel source={source} />}
      </dd>
    </div>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 px-4 pb-4 sm:grid-cols-2 xl:grid-cols-3">{children}</dl>
  );
}

// One section as a card. On desktop it carries its own heading and the anchor
// the navigation scrolls to; on a phone the page's title names it instead.
function SettingsCard({
  aside,
  children,
  phone,
  section,
}: {
  aside?: ReactNode;
  children: ReactNode;
  phone: boolean;
  section: SettingsSection;
}) {
  const heading = `settings-${section}-heading`;
  return (
    <section
      aria-label={phone ? settingsSectionLabel(section) : undefined}
      aria-labelledby={phone ? undefined : heading}
      className="scroll-mt-4 overflow-hidden rounded-xl border card-surface"
      id={phone ? undefined : `settings-${section}`}
    >
      {(!phone || aside !== undefined) && (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3">
          {!phone && (
            <h2 className="text-base font-semibold" id={heading}>
              {settingsSectionLabel(section)}
            </h2>
          )}
          {aside !== undefined && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">{aside}</div>
          )}
        </header>
      )}
      {children}
    </section>
  );
}

function DeliveryCard({ phone, read }: { phone: boolean; read: HubSettingsRead }) {
  const { channel, failingSince, lastPushAt, notPushed, state, tokenSet, topicSet } = read.delivery;
  const now = Date.parse(read.now);
  const failing = ms(failingSince);
  let status: ReactNode = <StatusLabel mark="unknown">Unknown</StatusLabel>;
  if (state === 'failing' && failing !== undefined) {
    status = (
      <StatusLabel mark="warning">
        Failing since <DateTime at={failing} format="when" now={now} />
      </StatusLabel>
    );
  } else if (state === 'current') {
    status = <StatusLabel mark="up">Current</StatusLabel>;
  } else if (state === 'off') {
    status = <span className="text-muted-foreground">Not configured</span>;
  }
  let channelText: ReactNode = <Unknown />;
  if (channel.kind === 'off') {
    channelText = 'Off';
  } else if (channel.kind === 'ntfy') {
    channelText =
      channel.server === null ? (
        'ntfy'
      ) : (
        <>
          ntfy at <Literal>{channel.server}</Literal>
        </>
      );
  }
  let secrets: ReactNode = <Unknown />;
  if (topicSet === false) {
    secrets = 'Not set';
  } else if (topicSet === true) {
    secrets = tokenSet === true ? 'Set, hidden' : 'Topic set, hidden; no token';
  }
  const lastPush = ms(lastPushAt);
  return (
    <SettingsCard
      aside={
        <>
          {status}
          {channel.kind === 'ntfy' && (
            <Link
              activeOptions={{ exact: true }}
              className="inline-flex min-h-11 items-center text-link"
              to="/hub"
            >
              View delivery
            </Link>
          )}
        </>
      }
      phone={phone}
      section="delivery"
    >
      <Facts>
        <Fact label="Channel" source={channel.source}>
          {channelText}
        </Fact>
        <Fact label="Topic and token" source={channel.source}>
          <span className="text-muted-foreground">{secrets}</span>
        </Fact>
        {channel.kind !== 'off' && (
          <>
            <Fact label="Not pushed">{notPushed === 0 ? 'None' : count(notPushed, 'alert')}</Fact>
            <Fact label="Last push">
              {lastPush === undefined ? (
                'None yet'
              ) : (
                <DateTime at={lastPush} format="when" now={now} />
              )}
            </Fact>
          </>
        )}
      </Facts>
      <DeliveryTest channel={channel} />
    </SettingsCard>
  );
}

// The Systems the limits can be narrowed to, as a native select whose choice
// lives in the address, so Back restores it.
function LimitsPicker({ current, systems }: { current: string | undefined; systems: string[] }) {
  const navigate = useNavigate();
  return (
    <label className="flex items-center gap-2 text-[13px] text-foreground">
      Show limits for
      <select
        className="min-h-11 max-w-full rounded-md border bg-secondary px-2 text-sm text-foreground"
        onChange={(event) => {
          const system = event.target.value === '' ? undefined : event.target.value;
          void navigate({ resetScroll: false, search: { system }, to: '.' });
        }}
        value={current ?? ''}
      >
        <option value="">All Systems</option>
        {systems.map((system) => (
          <option key={system} value={system}>
            {system}
          </option>
        ))}
      </select>
    </label>
  );
}

// One limit from built-in to each System that sets its own.
function Chain({ chain }: { chain: LimitChain }) {
  const { builtin, clause, fleet, systems } = chain;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted-foreground">
        {builtin !== undefined && (
          <>
            <span>Built-in</span>
            {builtin.struck ? (
              <>
                <s>{builtin.value}</s>
                <span className="sr-only">, replaced by</span>
              </>
            ) : (
              <span className="text-foreground">{builtin.value}</span>
            )}
            {fleet === undefined && <SourceLabel source="builtin" />}
          </>
        )}
        {fleet !== undefined && (
          <>
            {builtin !== undefined && <span aria-hidden="true">›</span>}
            <span>Fleet default</span>
            <span className="font-semibold text-foreground">{fleet.value}</span>
            {fleet.sources.map((source) => (
              <SourceLabel key={source} source={source} />
            ))}
          </>
        )}
        {builtin === undefined && fleet === undefined && <span>Unknown</span>}
        {clause !== undefined && <span>· {clause}</span>}
      </div>
      {systems.map((s) => (
        <div
          className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]"
          key={s.system}
        >
          <span>{s.system}</span>
          <span className="font-semibold">{s.value}</span>
          {s.sources.map((source) => (
            <SourceLabel key={source} source={source} />
          ))}
        </div>
      ))}
    </>
  );
}

function LimitsCard({
  phone,
  read,
  systems,
}: {
  phone: boolean;
  read: HubSettingsRead;
  systems: string[];
}) {
  const limits = read.conditionLimits;
  const chains = limitChains(limits, read.system ?? undefined);
  const own =
    limits.systemsSettingOwn === 0
      ? 'No System sets its own'
      : `${count(limits.systemsSettingOwn, 'System')} set${limits.systemsSettingOwn === 1 ? 's' : ''} their own`;
  const picker = <LimitsPicker current={read.system ?? undefined} systems={systems} />;
  return (
    <>
      {phone && <div className="mb-3">{picker}</div>}
      <SettingsCard
        aside={
          <>
            <span className="text-muted-foreground">{own}</span>
            {!phone && picker}
          </>
        }
        phone={phone}
        section="limits"
      >
        {limitsNotices(limits.version).map(({ key, text }) => (
          <p className="border-t px-4 py-3 text-sm" key={key}>
            <StatusLabel mark="warning">{text}</StatusLabel>
          </p>
        ))}
        <table className="w-full border-t text-left text-sm">
          <thead className="hidden text-xs text-muted-foreground lg:table-header-group">
            <tr className="border-b">
              <th className="px-4 py-2 font-medium" scope="col">
                Limit
              </th>
              <th className="px-4 py-2 font-medium" scope="col">
                From built-in to each System
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {chains.map((chain) => (
              <tr className="block px-4 py-3 lg:table-row lg:p-0" key={chain.key}>
                <th
                  className="block pb-1 text-left font-semibold lg:table-cell lg:w-[15rem] lg:px-4 lg:py-2.5 lg:align-top lg:font-normal"
                  scope="row"
                >
                  {chain.label}
                </th>
                <td className="block lg:table-cell lg:px-4 lg:py-2.5">
                  <Chain chain={chain} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {limits.omitted.systems > 0 && (
          <p className="border-t px-4 py-3 text-xs text-muted-foreground">
            {count(limits.omitted.systems, 'more System', 'more Systems')} set their own; pick one
            to see its limits.
          </p>
        )}
      </SettingsCard>
    </>
  );
}

function PricesCard({ phone, read }: { phone: boolean; read: HubSettingsRead }) {
  const { lastFetchAt, models, overrides, pass, source } = read.prices;
  const now = Date.parse(read.now);
  const off = source.value?.kind === 'off';
  let status: ReactNode = <StatusLabel mark="unknown">Unknown</StatusLabel>;
  if (off) {
    status = <span className="text-muted-foreground">Fetching off</span>;
  } else if (pass === 'ok') {
    status = <StatusLabel mark="up">Current</StatusLabel>;
  } else if (pass === 'warning') {
    status = <StatusLabel mark="warning">Needs a look</StatusLabel>;
  }
  let sourceText: ReactNode = <Unknown />;
  if (source.value?.kind === 'off') {
    sourceText = 'Off, no list fetched';
  } else if (source.value?.kind === 'list') {
    sourceText = <Literal>{source.value.url}</Literal>;
  }
  let overridesText: ReactNode = <Unknown />;
  if (overrides.source !== 'unknown') {
    overridesText = overrides.models === null ? 'None' : count(overrides.models, 'model');
  }
  const fetched = ms(lastFetchAt);
  let lastFetch: ReactNode = off ? 'Never, fetching is off' : 'None yet';
  if (fetched !== undefined) {
    lastFetch = <DateTime at={fetched} format="when" now={now} />;
  }
  return (
    <SettingsCard aside={status} phone={phone} section="prices">
      <Facts>
        <Fact label="Price source" source={source.source}>
          {sourceText}
        </Fact>
        <Fact label="Overrides" source={overrides.source}>
          {overridesText}
        </Fact>
        <Fact label="Last fetch">{lastFetch}</Fact>
        <Fact label="Price table">
          {count(models.total, 'model')}, {NUMBER.format(models.configured)} configured,{' '}
          {NUMBER.format(models.fetched)} fetched
        </Fact>
      </Facts>
    </SettingsCard>
  );
}

const days = (setting: { value: number | null }) =>
  setting.value === null ? <Unknown /> : count(setting.value, 'day');

function RetentionCard({ phone, read }: { phone: boolean; read: HubSettingsRead }) {
  const r = read.retention;
  const now = Date.parse(read.now);
  const age = (at: string | null) => {
    const t = ms(at);
    return t === undefined ? 'None kept' : `${formatSpanShort(Math.max(0, now - t))} old`;
  };
  return (
    <SettingsCard
      aside={<span className="text-muted-foreground">Measured now</span>}
      phone={phone}
      section="retention"
    >
      <Facts>
        <Fact label="Raw Vitals kept" source={r.rawVitalsDays.source}>
          {days(r.rawVitalsDays)}
        </Fact>
        <Fact label="Rollups kept" source={r.rollupDays.source}>
          {days(r.rollupDays)}
        </Fact>
        <Fact label="Job runs kept" source={r.jobRunDays.source}>
          {days(r.jobRunDays)}
        </Fact>
        <Fact label="Ended Service stops kept" source={r.serviceStopDays.source}>
          {days(r.serviceStopDays)}
        </Fact>
        <Fact label="Oldest raw sample">{age(r.oldestSampleAt)}</Fact>
        <Fact label="Oldest rollup">{age(r.oldestRollupAt)}</Fact>
        <Fact label="Database size">
          {sizeText(r.databaseBytes)}, of which the transcript archive {sizeText(r.transcriptBytes)}
        </Fact>
      </Facts>
    </SettingsCard>
  );
}

const PASS_NAMES: Record<string, string> = {
  conditions: 'Condition evaluation',
  delivery: 'Alert delivery',
  listening: 'Listening',
  parse: 'Transcript parsing',
  prices: 'Price fetch',
  prune: 'Pruning',
  refresh: 'Session totals refresh',
  scale: 'Scale history',
  upstreams: 'Upstream checks',
};

function PassState({ now, pass }: { now: number; pass: HubSettingsPass }) {
  const failing = ms(pass.failingSince);
  if (pass.off) {
    return <span className="text-muted-foreground">Off</span>;
  }
  if (failing !== undefined && pass.state === 'warning') {
    return (
      <StatusLabel mark="warning">
        Failing since <DateTime at={failing} format="when" now={now} />
      </StatusLabel>
    );
  }
  if (pass.state === 'warning') {
    return <StatusLabel mark="warning">Needs a look</StatusLabel>;
  }
  if (pass.state === 'unknown') {
    return <StatusLabel mark="unknown">Unknown</StatusLabel>;
  }
  return <StatusLabel mark="up">{pass.running ? 'Running' : 'Current'}</StatusLabel>;
}

const span = (value: number | null) => (value === null ? 'unknown' : formatSpan(value));

function PassesCard({ phone, read }: { phone: boolean; read: HubSettingsRead }) {
  const now = Date.parse(read.now);
  return (
    <SettingsCard
      aside={<span className="text-muted-foreground">Built-in schedules</span>}
      phone={phone}
      section="passes"
    >
      {read.passes.length === 0 ? (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          The Hub has recorded no timer passes.
        </p>
      ) : (
        <div className="overflow-x-auto border-t">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b">
                {['Pass', 'Every', 'Budget', 'Last finished', 'State'].map((column) => (
                  <th className="px-4 py-2 font-medium whitespace-nowrap" key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {read.passes.map((pass) => {
                const finished = ms(pass.lastFinishedAt);
                return (
                  <tr key={pass.pass}>
                    <th className="px-4 py-2 font-normal whitespace-nowrap" scope="row">
                      {PASS_NAMES[pass.pass] ?? pass.pass}
                    </th>
                    <td className="px-4 py-2 whitespace-nowrap tabular-nums">
                      {pass.off ? (
                        <span className="inline-flex items-center gap-2">
                          Off <SourceLabel source={read.prices.source.source} />
                        </span>
                      ) : (
                        span(pass.intervalMs)
                      )}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap tabular-nums">
                      {span(pass.budgetMs)}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap tabular-nums">
                      {finished === undefined ? (
                        '—'
                      ) : (
                        <DateTime at={finished} format="when" now={now} />
                      )}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      <PassState now={now} pass={pass} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SettingsCard>
  );
}

function StartupCard({ phone, read }: { phone: boolean; read: HubSettingsRead }) {
  const s = read.startup;
  let reader: ReactNode = <Unknown />;
  if (s.insightReader.value !== null) {
    reader = <Literal>{s.insightReader.value}</Literal>;
  } else if (s.insightReader.source !== 'unknown') {
    reader = 'Not set';
  }
  let file: ReactNode = <Unknown />;
  if (s.configFile.valuesRead !== null) {
    file = s.configFile.valuesRead ? 'Values read, path not shown' : 'No values read from a file';
  }
  return (
    <SettingsCard phone={phone} section="startup">
      <Facts>
        <Fact label="Listening address">
          {s.listening === null ? <Unknown /> : <Literal>{s.listening}</Literal>}
        </Fact>
        <Fact label="Host" source={s.host.source}>
          {s.host.value === null ? <Unknown /> : <Literal>{s.host.value}</Literal>}
        </Fact>
        <Fact label="Port" source={s.port.source}>
          {s.port.value === null ? <Unknown /> : <Literal>{s.port.value}</Literal>}
        </Fact>
        <Fact label="Database" source={s.database.source}>
          {read.hub.silent ? 'Address hidden' : 'Connected, address hidden'}
        </Fact>
        <Fact label="Insight reader role" source={s.insightReader.source}>
          {reader}
        </Fact>
        <Fact label="Configuration file">{file}</Fact>
      </Facts>
    </SettingsCard>
  );
}

function SectionCard({
  page,
  phone,
  section,
}: {
  page: HubSettingsPage;
  phone: boolean;
  section: SettingsSection;
}) {
  const { read } = page;
  switch (section) {
    case 'delivery': {
      return <DeliveryCard phone={phone} read={read} />;
    }
    case 'limits': {
      return <LimitsCard phone={phone} read={read} systems={page.systems} />;
    }
    case 'prices': {
      return <PricesCard phone={phone} read={read} />;
    }
    case 'retention': {
      return <RetentionCard phone={phone} read={read} />;
    }
    case 'passes': {
      return <PassesCard phone={phone} read={read} />;
    }
    case 'startup': {
      return <StartupCard phone={phone} read={read} />;
    }
    default: {
      const _exhaustive: never = section;
      return _exhaustive;
    }
  }
}

// "on 18 Dec at 09:12", once the viewer's zone is known.
function StartedOn({ at }: { at: number }) {
  return (
    <InZone>
      {(timeZone) => `on ${formatDate(at, timeZone)} at ${formatClock(at, timeZone)}`}
    </InZone>
  );
}

// The sentence under the title: what the running Hub applied and when, the
// last settings a silent Hub applied, or that nothing was recorded.
export function SettingsLede({ full, read }: { full: boolean; read: HubSettingsRead }) {
  const { hub } = read;
  const started = ms(hub.startedAt);
  const version = hub.version ?? 'of an unknown version';
  if (hub.status === 'missing') {
    return <>The Hub is older than its status table. Upgrade it to record what it applies.</>;
  }
  if (hub.status === 'empty' || started === undefined) {
    return <>No Hub has recorded its settings yet. A Hub records them once it is listening.</>;
  }
  if (!hub.settingsRecorded) {
    return (
      <>
        Hub {version} started <StartedOn at={started} /> but recorded nothing about what it applied,
        so each source reads Unknown. Upgrade the Hub to record them.
      </>
    );
  }
  const heard = ms(hub.lastHeardAt);
  if (hub.silent && heard !== undefined) {
    return (
      <>
        The last settings Hub {version} applied, when it started <StartedOn at={started} />. The Hub
        has recorded nothing for {formatSpanShort(Date.parse(read.now) - heard)}: it may be stopped
        or stuck.
      </>
    );
  }
  return (
    <>
      What Hub {version} applied when it started <StartedOn at={started} />.
      {full &&
        ' Values come from hub.toml, startup flags, the environment, or built-in defaults. The Hub stores its Condition limits, which can change while it runs.'}
    </>
  );
}

const marksOf = (read: HubSettingsRead) =>
  sectionMarks({
    deliveryState: read.delivery.state,
    limits: read.conditionLimits.version,
    passes: read.passes,
    pricesPass: read.prices.pass,
  });

// The desktop navigation: every section, the current one in link ink with a
// bar, and a failing section's status word after its name.
function SectionNavigation({
  current,
  read,
}: {
  current: SettingsSection | undefined;
  read: HubSettingsRead;
}) {
  const marks = marksOf(read);
  return (
    <nav aria-label="Hub settings sections" className="sticky top-4 self-start">
      <ul className="space-y-0.5">
        {SETTINGS_SECTIONS.map(({ key, label }) => {
          const mark = marks[key];
          return (
            <li key={key}>
              <Link
                className={cn(
                  'flex min-h-11 items-center justify-between gap-2 rounded-md border-l-2 border-transparent px-3 text-sm hover:text-link',
                  key === current && 'border-link bg-secondary font-semibold text-link',
                )}
                params={{ section: key }}
                resetScroll={false}
                search={(previous) => previous}
                to="/hub/settings/$section"
              >
                <span>{label}</span>
                {mark !== undefined && (
                  <span className="text-[13px] font-normal">
                    <StatusLabel mark={mark.mark}>{mark.word}</StatusLabel>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

// The phone's list of sections, each opening its own page.
function SectionList({ read }: { read: HubSettingsRead }) {
  const marks = marksOf(read);
  return (
    <nav aria-label="Hub settings sections">
      <ul className="divide-y rounded-xl border card-surface">
        {SETTINGS_SECTIONS.map(({ key, label }) => {
          const mark = marks[key];
          return (
            <li key={key}>
              <Link
                className="flex min-h-13 items-center justify-between gap-3 px-4 py-2 hover:text-link"
                params={{ section: key }}
                search={(previous) => previous}
                to="/hub/settings/$section"
              >
                <span className="font-semibold">{label}</span>
                <span className="flex items-center gap-1 text-sm">
                  {mark !== undefined && <StatusLabel mark={mark.mark}>{mark.word}</StatusLabel>}
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 flex-none text-muted-foreground"
                  />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const BACK = 'mt-1 flex min-h-11 w-fit items-center text-sm text-link';

// The Hub settings page. From 1024 px: the section navigation beside every
// section in its order, scrolled to `section`. Below: the list of sections,
// or `section` alone on its own page with a way back.
export function HubSettingsContent({
  page,
  section,
}: {
  page: HubSettingsPage;
  section: SettingsSection | undefined;
}) {
  const { read } = page;
  useEffect(() => {
    if (section !== undefined && globalThis.matchMedia?.('(min-width: 1024px)').matches) {
      document.getElementById(`settings-${section}`)?.scrollIntoView({ block: 'start' });
    }
  }, [section]);
  return (
    <>
      <div className="hidden lg:block">
        <h1 className="pt-6 text-2xl font-semibold">Hub settings</h1>
        <p className="mt-1 mb-5 text-sm text-muted-foreground">
          <SettingsLede full read={read} />
        </p>
        <div className="grid grid-cols-[13rem_1fr] gap-5">
          <SectionNavigation current={section} read={read} />
          <div className="min-w-0 space-y-5">
            {SETTINGS_SECTIONS.map(({ key }) => (
              <SectionCard key={key} page={page} phone={false} section={key} />
            ))}
          </div>
        </div>
      </div>
      <div className="lg:hidden">
        {section === undefined ? (
          <>
            <Link className={BACK} to="/more">
              ‹ More
            </Link>
            <h1 className="pt-1 text-2xl font-semibold">Hub settings</h1>
            <p className="mt-1 mb-5 text-sm text-muted-foreground">
              <SettingsLede full read={read} />
            </p>
            <SectionList read={read} />
          </>
        ) : (
          <>
            <Link className={BACK} search={(previous) => previous} to="/hub/settings">
              ‹ Hub settings
            </Link>
            <h1 className="pt-1 text-2xl font-semibold">{settingsSectionLabel(section)}</h1>
            <p className="mt-1 mb-4 text-sm text-muted-foreground">
              <SettingsLede full={false} read={read} />
            </p>
            <SectionCard page={page} phone section={section} />
          </>
        )}
      </div>
    </>
  );
}
