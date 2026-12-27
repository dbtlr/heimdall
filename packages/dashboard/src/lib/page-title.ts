// A page's name in the browser's title, as DESIGN.md's "Arriving on a page" says.

const APP = 'Heimdall';

// What of a route's match its title depends on. The router marks a match whose child
// address nothing matches with `_notFound`, and leaves its status a success.
export type TitledMatch = { _notFound?: boolean; status: string };

// The title of a page, subject first, or the app's name alone. A page that shows that
// nothing is there, or that it could not load, is titled by that: `missing` is the title
// its not-found page shows.
const pageTitle = (match: TitledMatch, subject?: string, missing = 'Page not found') => {
  if (match.status === 'notFound' || match._notFound === true) {
    return `${missing} · ${APP}`;
  }
  if (match.status === 'error') {
    return `Couldn’t load this page · ${APP}`;
  }
  return subject === undefined ? APP : `${subject} · ${APP}`;
};

// What a route's `head` returns to title its page. A route that has a loader annotates
// its `head`'s argument: Router reads the loader's data type only past a function whose
// arguments need no inference, and key order puts `head` first.
export const pageHead = (...page: Parameters<typeof pageTitle>) => ({
  meta: [{ title: pageTitle(...page) }],
});

// The `head` of a page that always has the same subject, or none, as the landing page.
export const titled =
  (subject?: string) =>
  ({ match }: { match: TitledMatch }) =>
    pageHead(match, subject);
