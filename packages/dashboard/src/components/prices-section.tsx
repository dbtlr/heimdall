import type { PricedModel, PricesRead } from '@heimdall/schema';
import { Link, Navigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { pricesNotices } from '../lib/hub-settings.ts';
import { controlState } from '../lib/operator.ts';
import { sourceDraftingOf, useModelTask, useSourceTask } from '../lib/price-draft.ts';
import {
  modelItem,
  OTHER_ITEM,
  priceAnchor,
  priceItemOf,
  SOURCE_ITEM,
  unlistedItem,
  unlistedModel,
} from '../lib/price-items.ts';
import { inOut, isOverrideInUse, isStoredSourceInUse, originOf } from '../lib/price-words.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { cn } from '../lib/utils.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { DateTime } from './date-time.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { InspectorRow, ListInspector } from './patterns/list-inspector.tsx';
import { notApplied, SourceLabel } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';
import { draftWords, PriceInspector } from './price-inspector.tsx';
import { PriceOtherInspector } from './price-other-inspector.tsx';
import {
  backToPrices,
  CHANGE_PRICES,
  count,
  distinctOrigins,
  isAwaited,
  Pending,
  PriceProgress,
  SourceOrigin,
  SourceText,
} from './price-parts.tsx';
import { PriceSourceInspector } from './price-source-inspector.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// How the fetch of the price list is doing, by its own name: a price change has a
// state of its own.
function ListStatus({ source: { active, pass } }: PricesRead) {
  if (active?.kind === 'off') {
    return <span className="text-muted-foreground">Fetching off</span>;
  }
  if (pass === 'warning') {
    return <StatusLabel mark="warning">Price list needs a look</StatusLabel>;
  }
  return pass === 'ok' ? (
    <StatusLabel mark="up">Price list current</StatusLabel>
  ) : (
    <StatusLabel mark="unknown">Price list unknown</StatusLabel>
  );
}

function Row({
  children,
  draft,
  isShowing,
  item,
  title,
}: {
  children: ReactNode;
  draft: string | undefined;
  isShowing: boolean;
  item: string;
  title: string;
}) {
  const wide = useDesktopWide();
  return (
    <InspectorRow
      draft={draft}
      isShowing={isShowing}
      link={(props) => (
        <Link
          {...props}
          aria-current={isShowing ? 'true' : undefined}
          id={priceAnchor(item)}
          params={{ section: 'prices' }}
          // A phone opens the item as a page, from the top; desktop keeps the list
          // where it was beside the inspector.
          resetScroll={wide !== true}
          search={{ item }}
          to="/hub/settings/$section"
        >
          {title}
        </Link>
      )}
    >
      {children}
    </InspectorRow>
  );
}

const useCanChange = () => controlState(useOperator().access, CHANGE_PRICES) !== 'hidden';

function SourceRow({
  isShowing,
  now,
  read,
}: {
  isShowing: boolean;
  now: number;
  read: PricesRead;
}) {
  const canChange = useCanChange();
  const { isDrafted } = sourceDraftingOf(read, useSourceTask());
  const { active, fetchedModels, lastFetchAt, stored } = read.source;
  return (
    <Row
      draft={isDrafted && canChange ? notApplied(1) : undefined}
      isShowing={isShowing}
      item={SOURCE_ITEM}
      title="Price source"
    >
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <SourceText value={active} />
        <SourceOrigin read={read} />
      </p>
      <p className="text-muted-foreground">
        {count(fetchedModels, 'model')}
        {active?.kind === 'off' && fetchedModels > 0 && ' kept from earlier fetches'}.{' '}
        {lastFetchAt === null ? (
          'No fetch is recorded.'
        ) : (
          <>
            Last fetch <DateTime at={Date.parse(lastFetchAt)} format="when" now={now} />.
          </>
        )}
      </p>
      {isAwaited(read) && stored !== null && !isStoredSourceInUse(read) && <Pending />}
    </Row>
  );
}

const SOURCE_NAMES = { bundled: 'Bundled', fetched: 'Fetched', override: 'Override' };

function ModelRow({
  isShowing,
  item,
  model,
  read,
}: {
  isShowing: boolean;
  item: string;
  model: PricedModel;
  read: PricesRead;
}) {
  const canChange = useCanChange();
  const task = useModelTask(model.model);
  const overrides = read.overrides.filter((each) => each.model === model.model);
  const words = draftWords(model.model, task, overrides);
  const { current, requests, unpricedRequests } = model;
  const sources = [...new Set(current.map(({ source }) => SOURCE_NAMES[source]))];
  // The overrides that the running Hub has. One that is not as stored any more says
  // only that it was, not who stored the next one.
  const used = (model.history ?? []).filter(({ source }) => source === 'override');
  const origins = used.map((price) => {
    const stored = overrides.find((each) => isOverrideInUse(each, [price]));
    return stored === undefined ? { source: 'stored' as const } : originOf(stored);
  });
  const isPending =
    isAwaited(read) &&
    (used.length !== overrides.length || overrides.some((each) => !isOverrideInUse(each, used)));
  return (
    <Row
      draft={canChange ? words : undefined}
      isShowing={isShowing}
      item={item}
      title={model.model}
    >
      {current.length === 0 ? (
        <p>
          <StatusLabel mark="unknown">Unpriced</StatusLabel>
        </p>
      ) : (
        current.map((price) => (
          <p key={String(price.promptOver)}>
            {price.promptOver !== null &&
              `Over ${price.promptOver.toLocaleString('en-US')} tokens: `}
            {inOut(price)}
          </p>
        ))
      )}
      {used.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="text-muted-foreground">{count(used.length, 'override')}</span>
          {distinctOrigins(origins).map((origin) => (
            <SourceLabel
              key={`${origin.manager ?? ''} ${origin.source} ${String(origin.at)}`}
              {...origin}
            />
          ))}
        </p>
      ) : (
        current.length > 0 && <p className="text-muted-foreground">{sources.join(' and ')}</p>
      )}
      {unpricedRequests > 0 && (
        <p className="text-muted-foreground">
          {count(unpricedRequests, 'request')} {unpricedRequests === 1 ? 'has' : 'have'} no price
          {current.length === 0 && ' from any source'}.
        </p>
      )}
      {requests === 0 && <p className="text-muted-foreground">No Session has used it.</p>}
      {isPending && <Pending />}
    </Row>
  );
}

function AnotherModel({ isShowing }: { isShowing: boolean }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-3 border-t px-4 py-1.5 text-xs text-muted-foreground">
      <span>Prices per million tokens</span>
      <OperatorControl operation={CHANGE_PRICES}>
        {(blocked) =>
          blocked === undefined ? (
            <Link
              aria-current={isShowing ? 'true' : undefined}
              className={cn(BUTTON_LOOKS.quiet, 'inline-flex items-center text-foreground')}
              id={priceAnchor(OTHER_ITEM)}
              params={{ section: 'prices' }}
              search={{ item: OTHER_ITEM }}
              to="/hub/settings/$section"
            >
              Price another model
            </Link>
          ) : (
            <button className={BUTTON_LOOKS.quiet} disabled type="button">
              Price another model
            </button>
          )
        }
      </OperatorControl>
    </div>
  );
}

// Prices: the price source and each model that Sessions used, and an inspector for
// the one that the address names in `item`.
export function PricesSection({
  item,
  page: { prices: read },
}: {
  item: string | undefined;
  page: HubSettingsPage;
}) {
  const now = Date.parse(read.now);
  const chosen = priceItemOf(item);
  const named = chosen?.kind === 'model' ? chosen.model : undefined;
  const unlisted = unlistedModel(item);
  const listed = read.models.find((each) => each.model === named);
  // One that the page has not read, such as a model whose only override was removed.
  const isUnread = named !== undefined && listed === undefined;
  const model: PricedModel | undefined = isUnread
    ? { current: [], history: null, model: named, requests: 0, unpricedRequests: 0 }
    : listed;
  const shownItem = item === undefined || chosen === undefined ? SOURCE_ITEM : item;
  const ways = backToPrices(shownItem);
  let inspector: ReactNode;
  if (model !== undefined) {
    inspector = (
      <>
        {isUnread && unlisted === undefined && (
          // The address that has the page read that model too.
          <Navigate
            params={{ section: 'prices' }}
            replace
            resetScroll={false}
            search={{ item: unlistedItem(named) }}
            to="/hub/settings/$section"
          />
        )}
        <PriceInspector {...ways} key={model.model} model={model} now={now} read={read} />
      </>
    );
  } else if (chosen?.kind === 'other') {
    inspector = <PriceOtherInspector back={ways.back} read={read} />;
  } else {
    inspector = <PriceSourceInspector {...ways} now={now} read={read} />;
  }
  return (
    <ListInspector
      inspector={inspector}
      isOpen={chosen !== undefined}
      list={
        <section aria-label="Prices" className="overflow-hidden rounded-xl border card-surface">
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 text-[13px] lg:min-h-16">
            <h2 className="text-base font-semibold max-lg:hidden">Prices</h2>
            <ListStatus {...read} />
          </header>
          {pricesNotices(read.version).map(({ key, text }) => (
            <p className="border-t px-4 py-3 text-[13px]" key={key}>
              <StatusLabel mark="warning">{text}</StatusLabel>
            </p>
          ))}
          <PriceProgress now={now} read={read} />
          <ul>
            <SourceRow isShowing={shownItem === SOURCE_ITEM} now={now} read={read} />
          </ul>
          <AnotherModel isShowing={chosen?.kind === 'other'} />
          {read.models.length === 0 ? (
            <p className="border-t px-4 py-3 text-[13px] text-muted-foreground">
              No Session has used a model yet, and no price is overridden.
            </p>
          ) : (
            <ul>
              {read.models.map((each) => (
                <ModelRow
                  isShowing={each.model === named}
                  item={each.model === unlisted ? unlistedItem(each.model) : modelItem(each.model)}
                  key={each.model}
                  model={each}
                  read={read}
                />
              ))}
            </ul>
          )}
          {read.unattributedRequests > 0 && (
            <p className="border-t px-4 py-3 text-[13px] text-muted-foreground">
              {count(read.unattributedRequests, 'request')}{' '}
              {read.unattributedRequests === 1 ? 'names' : 'name'} no model, so nothing can price{' '}
              {read.unattributedRequests === 1 ? 'it' : 'them'}.
            </p>
          )}
        </section>
      }
    />
  );
}
