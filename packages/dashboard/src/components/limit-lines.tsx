import type { ReactNode } from 'react';

import { limitChains } from '../lib/hub-settings.ts';
import type { ChainOrigin, ChainValue, LimitChain } from '../lib/hub-settings.ts';
import type { LimitsView } from '../lib/limit-config.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { cn } from '../lib/utils.ts';
import { ConditionGlyph } from './condition-glyph.tsx';
import { SourceLabel } from './patterns/source-label.tsx';

const LINE = 'flex flex-wrap items-center gap-x-1.5 gap-y-1';

// The values of one line at one level, with the mark of each level.
export function LimitValues({
  isReplaced = false,
  values,
}: {
  isReplaced?: boolean;
  values: readonly ChainValue[];
}) {
  return values.map(({ isOwn, level, text }) => (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap text-foreground',
        level !== undefined && 'mr-1',
        isOwn && 'font-semibold',
        isReplaced && 'text-muted-foreground',
      )}
      key={text}
    >
      {level !== undefined && (
        <>
          <ConditionGlyph
            className={cn('size-[10px]', isReplaced && 'fill-muted-foreground')}
            kind={level}
          />
          <span className="sr-only">{level} </span>
        </>
      )}
      {isReplaced ? <s>{text}</s> : text}
    </span>
  ));
}

const Origins = ({ origins }: { origins: readonly ChainOrigin[] }) =>
  origins.map((origin) => <SourceLabel {...origin} key={JSON.stringify(origin)} />);

// One line from the built-in value to the fleet default, then a line for each of
// `systems` that sets its own.
function ChainLines({
  chain: { builtin, fleet, label, systems },
  clause,
  shown,
}: {
  chain: LimitChain;
  clause: ReactNode;
  shown: readonly string[];
}) {
  return (
    <>
      <div className={cn(LINE, 'text-muted-foreground')}>
        {label !== undefined && <span className="text-foreground">{label}</span>}
        {builtin !== undefined && (
          <>
            <span>Built-in</span>
            <LimitValues isReplaced={builtin.isReplaced} values={builtin.values} />
            {builtin.isReplaced && <span className="sr-only">, replaced by</span>}
            {fleet === undefined && <SourceLabel source="builtin" />}
          </>
        )}
        {fleet !== undefined && (
          <>
            {builtin !== undefined && <span aria-hidden="true">›</span>}
            <span>Fleet default</span>
            <LimitValues values={fleet.values} />
            <Origins origins={fleet.origins} />
          </>
        )}
        {builtin === undefined && fleet === undefined && <span>Unknown</span>}
        {clause !== undefined && <span>{clause}</span>}
      </div>
      {systems
        .filter(({ system }) => shown.includes(system))
        .map(({ origins, paired, system, values }) => (
          <div className={LINE} key={system}>
            <span className="wrap-anywhere">{system}</span>
            <LimitValues values={values} />
            <Origins origins={origins} />
            {!paired && <span className="text-muted-foreground">not paired</span>}
          </div>
        ))}
    </>
  );
}

// Every line of one kind. `shown` are the Systems given a line of their own, and
// `system` the one the page is narrowed to. `inFull` says how far the fleet default
// reaches in every line.
export function LimitLines({
  children,
  inFull = false,
  kind,
  shown,
  system,
  view,
}: {
  children?: ReactNode;
  inFull?: boolean;
  kind: LimitKindSpec;
  shown: readonly string[];
  system: string | undefined;
  view: LimitsView;
}) {
  return limitChains(view.limits, kind).map((chain, i) => {
    const { inheriting, key, systems } = chain;
    let clause: string | undefined;
    if (system !== undefined) {
      clause = systems.some((each) => each.system === system) ? undefined : `${system} inherits`;
    } else if (systems.length > 0) {
      const others = inFull ? 'other Systems' : 'others';
      const one = inFull ? 'other System' : 'other';
      clause = `${String(inheriting)} ${inheriting === 1 ? `${one} inherits` : `${others} inherit`}`;
    } else if (inFull) {
      clause = 'every System';
    }
    const more = systems.filter((each) => !shown.includes(each.system)).length;
    return (
      <div className="space-y-1" key={key}>
        <ChainLines chain={chain} clause={clause} shown={shown} />
        {system === undefined && more > 0 && !inFull && (
          <p className="text-muted-foreground">
            {more} more {more === 1 ? 'System' : 'Systems'}
          </p>
        )}
        {i === 0 && children}
      </div>
    );
  });
}
