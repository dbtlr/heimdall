import { createFileRoute } from '@tanstack/react-router';

import { ApproveDevice } from '../components/approve-device.tsx';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';

export const Route = createFileRoute('/access_/approve')({
  component: Approve,
  head: titled('Approve this device'),
});

function Approve() {
  return (
    <main className={`${contentFrame('narrow')} pb-8`}>
      <ApproveDevice />
    </main>
  );
}
