import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';

import { ConditionDetailPanel } from '../components/condition-detail.tsx';
import { EvidenceBack } from '../components/evidence-back.tsx';
import { NotFoundPage } from '../components/page-states.tsx';
import { activityReturn, withActivityReturn } from '../lib/activity-return.ts';
import { conditionDetailView, conditionTitle } from '../lib/condition-detail.ts';
import { keepReadings } from '../lib/kept-readings.ts';
import { contentFrame } from '../lib/layout.ts';
import { pageHead } from '../lib/page-title.ts';
import type { TitledMatch } from '../lib/page-title.ts';
import { getConditionDetail } from '../server/condition-detail-fn.ts';
import type { ConditionDetail } from '../server/condition-detail-types.ts';

export const Route = createFileRoute('/systems/$name_/conditions/$id')({
  component: ConditionPage,
  head: ({
    loaderData,
    match,
  }: {
    loaderData?: { detail: ConditionDetail } | undefined;
    match: TitledMatch;
  }) =>
    pageHead(
      match,
      loaderData && `${conditionTitle(loaderData.detail)} on ${loaderData.detail.system}`,
      'Condition not found',
    ),
  loader: keepReadings(async ({ params }: { params: { id: string; name: string } }) => ({
    detail: await getConditionDetail({ data: { id: params.id, name: params.name } }),
    now: Date.now(),
  })),
  notFoundComponent: () => (
    <NotFoundPage title="Condition not found">
      <p>The Hub holds no such Condition. Check the address or go back to your overview.</p>
    </NotFoundPage>
  ),
  // The Activity view the page was opened from, for the way back.
  validateSearch: (search: Record<string, unknown>) => withActivityReturn(search),
});

function ConditionPage() {
  const { detail, now } = Route.useLoaderData();
  const back = activityReturn(Route.useSearch());
  const view = useMemo(() => conditionDetailView(detail, now), [detail, now]);
  return (
    <>
      <main className={`${contentFrame('narrow')} pb-8`}>
        <EvidenceBack
          fallback={{ label: detail.system, to: '/systems/$name' }}
          system={detail.system}
          view={back}
        />
        <ConditionDetailPanel delivery={detail.delivery} now={now} view={view} />
      </main>
    </>
  );
}
