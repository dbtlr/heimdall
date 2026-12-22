import { OPERATOR_ID } from '@heimdall/schema';
import { createFileRoute, notFound } from '@tanstack/react-router';

// One client: its own page on a phone, and Access with it selected from 1024 px.
// The layout route renders both.
export const Route = createFileRoute('/access/clients/$clientId')({
  beforeLoad: ({ params }) => {
    if (!OPERATOR_ID.test(params.clientId)) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
  },
  component: () => null,
});
