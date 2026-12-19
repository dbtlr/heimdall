import { NotFoundPage, RouteError } from './components/page-states.tsx';

// The options every dashboard router takes. A failed read shows inside the
// route that read it, so the layout, its navigation and refresh, and the
// update watcher in the shell stay up, and the next refresh can replace the
// error. Without a default, a read that fails on a refresh in the browser
// rises to the router's own boundary outside the shell and replaces the whole
// page. An address no route matches gets the keeper's not-found page.
export const ROUTER_OPTIONS = {
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: () => <NotFoundPage />,
  scrollRestoration: true,
};
