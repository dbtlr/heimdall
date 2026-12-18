import { createFileRoute, redirect } from '@tanstack/react-router';

import { unpairedFromSearch } from '../lib/unpaired.ts';

// Where /systems leads: the landing page, which holds every paired System, as
// Fleet's rows from 1024 px and Home's tiles below, keeping a request for the
// unpaired Systems' history.
export const toFleet = ({ search }: { search: Record<string, unknown> }): never => {
  throw redirect({ search: unpairedFromSearch(search) ? { unpaired: true } : {}, to: '/' });
};

export const Route = createFileRoute('/systems/')({
  beforeLoad: toFleet,
  validateSearch: (search: Record<string, unknown>) => search,
});
