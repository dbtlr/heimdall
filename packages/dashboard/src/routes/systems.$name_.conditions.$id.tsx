import { createFileRoute } from '@tanstack/react-router';
import { useMemo } from 'react';

import { ConditionDetailPanel } from '../components/condition-detail.tsx';
import { EvidenceBack } from '../components/evidence-back.tsx';
import { activityReturn, withActivityReturn } from '../lib/activity-return.ts';
import { conditionDetailView } from '../lib/condition-detail.ts';
import { contentFrame } from '../lib/layout.ts';
import { getConditionDetail } from '../server/condition-detail-fn.ts';

export const Route = createFileRoute('/systems/$name_/conditions/$id')({
  component: ConditionPage,
  loader: async ({ params }: { params: { id: string; name: string } }) => ({
    detail: await getConditionDetail({ data: { id: params.id, name: params.name } }),
    now: Date.now(),
  }),
  notFoundComponent: () => (
    <>
      <main className={`${contentFrame('wide')} py-6`}>
        <p>The Hub holds no such Condition.</p>
      </main>
    </>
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
