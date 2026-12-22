import { OPERATOR_ID } from '@heimdall/schema';
import { createFileRoute, notFound } from '@tanstack/react-router';

// One device: its own page on a phone, and Access with every section from
// 1024 px. The layout route renders both.
export const Route = createFileRoute('/access/devices/$deviceId')({
  beforeLoad: ({ params }) => {
    if (!OPERATOR_ID.test(params.deviceId)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
  },
  component: () => null,
});
