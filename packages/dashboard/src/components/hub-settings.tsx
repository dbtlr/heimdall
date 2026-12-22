import type { HubSettingsPass, HubSettingsRead, SettingSourceRead } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { sectionMarks, SETTINGS_SECTIONS, settingsSectionLabel } from '../lib/hub-settings.ts';
import type { SettingsSection } from '../lib/hub-settings.ts';
import { limitKindOf } from '../lib/limit-kinds.ts';
import { sizeText } from '../lib/size.ts';
import { formatClock, formatDate, formatSpan, formatSpanShort } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { DateTime, InZone } from './date-time.tsx';
import { DeliveryTest } from './delivery-test.tsx';
import { LimitsSection } from './limits-section.tsx';
import { SourceLabel } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

const NUMBER = new Intl.NumberFormat('en-US');
const count = (n: number, one: string, many = `${one}s`) =>
  `${NUMBER.format(n)} ${n === 1 ? one : many}`;
const ms = (at: string | null) => (at === null ? undefined : Date.parse(at));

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

// One section as a card. On desktop it carries its own heading; below 1024 px the
// page's title names it instead.
function SettingsCard({
  aside,
  children,
  section,
}: {
  aside?: ReactNode;
  children: ReactNode;
  section: SettingsSection;
}) {
  const label = settingsSectionLabel(section);
  return (
    <section aria-label={label} className="overflow-hidden rounded-xl border card-surface">
      <header
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3',
          aside === undefined && 'max-lg:hidden',
        )}
      >
        <h2 className="text-base font-semibold max-lg:hidden">{label}</h2>
        {aside !== undefined && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">{aside}</div>
        )}
      </header>
      {children}
    </section>
  );
}

function DeliveryCard({ read }: { read: HubSettingsRead }) {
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

function PricesCard({ read }: { read: HubSettingsRead }) {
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
    <SettingsCard aside={status} section="prices">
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

function RetentionCard({ read }: { read: HubSettingsRead }) {
  const r = read.retention;
  const now = Date.parse(read.now);
  const age = (at: string | null) => {
    const t = ms(at);
    return t === undefined ? 'None kept' : `${formatSpanShort(Math.max(0, now - t))} old`;
  };
  return (
    <SettingsCard
      aside={<span className="text-muted-foreground">Measured now</span>}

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

function PassesCard({ read }: { read: HubSettingsRead }) {
  const now = Date.parse(read.now);
  return (
    <SettingsCard
      aside={<span className="text-muted-foreground">Built-in schedules</span>}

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

function StartupCard({ read }: { read: HubSettingsRead }) {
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
    <SettingsCard section="startup">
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

function Section({
  item,
  page,
  section,
}: {
  item: string | undefined;
  page: HubSettingsPage;
  section: SettingsSection;
}) {
  const { read } = page;
  switch (section) {
    case 'delivery': {
      return <DeliveryCard read={read} />;
    }
    case 'limits': {
      return <LimitsSection item={item} page={page} />;
    }
    case 'prices': {
      return <PricesCard read={read} />;
    }
    case 'retention': {
      return <RetentionCard read={read} />;
    }
    case 'passes': {
      return <PassesCard read={read} />;
    }
    case 'startup': {
      return <StartupCard read={read} />;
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
// last settings a silent Hub applied, or that nothing was recorded. A section whose
// settings change while the Hub runs says that instead of when it started.
export function SettingsLede({
  read,
  section,
}: {
  read: HubSettingsRead;
  section: SettingsSection | undefined;
}) {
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
  if (section === 'limits' && read.conditionLimits.version.storedVersion !== null) {
    return (
      <>What the running Hub, {version}, judges by. A change here applies without a restart.</>
    );
  }
  return (
    <>
      What Hub {version} applied when it started <StartedOn at={started} />.
      {section === undefined &&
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

// Another section shows its own first row, for the same System.
const toSection = ({ system }: { item?: string; system?: string }) =>
  system === undefined ? {} : { system };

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
                search={toSection}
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
                search={toSection}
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
const TITLE = 'text-2xl font-semibold';

// The Hub settings page. From 1024 px: the section navigation beside one section,
// the first until the address names one. Below: the list of sections, or one
// section on its own page with a way back. `item` is the row of the section's list
// that its inspector shows, which is a page of its own there.
export function HubSettingsContent({
  item,
  page,
  section,
}: {
  item?: string | undefined;
  page: HubSettingsPage;
  section: SettingsSection | undefined;
}) {
  const { read } = page;
  const shown = section ?? SETTINGS_SECTIONS[0].key;
  // The inspector has the page's title and its way back below 1024 px.
  const isItem = section === 'limits' && limitKindOf(item) !== undefined;
  return (
    <>
      <div className={cn('lg:hidden', isItem && 'sr-only')}>
        {section === undefined ? (
          <Link className={BACK} to="/more">
            ‹ More
          </Link>
        ) : (
          !isItem && (
            <Link className={BACK} search={toSection} to="/hub/settings">
              ‹ Hub settings
            </Link>
          )
        )}
        <h1 className={cn(TITLE, 'pt-1')}>
          {section === undefined ? 'Hub settings' : settingsSectionLabel(section)}
        </h1>
      </div>
      <h1 className={cn(TITLE, 'pt-6 max-lg:hidden')}>Hub settings</h1>
      <p
        className={cn('mt-1 mb-4 text-sm text-muted-foreground lg:mb-5', isItem && 'max-lg:hidden')}
      >
        <SettingsLede read={read} section={section} />
      </p>
      {section === undefined && (
        <div className="lg:hidden">
          <SectionList read={read} />
        </div>
      )}
      <div
        className={cn(
          'lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-5',
          section === undefined && 'max-lg:hidden',
        )}
      >
        <div className="max-lg:hidden">
          <SectionNavigation current={shown} read={read} />
        </div>
        <div className="min-w-0">
          <Section item={item} page={page} section={shown} />
        </div>
      </div>
    </>
  );
}
