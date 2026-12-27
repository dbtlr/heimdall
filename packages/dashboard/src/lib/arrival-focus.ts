import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

const isShown = (element: Element) => element.checkVisibility();

// A title kept for screen readers alone is clipped to a pixel.
const isClipped = (element: Element) => {
  const { width } = element.getBoundingClientRect();
  return width > 0 && width <= 1;
};

// The title the page shows at this width: its h1, or the heading of the item it has
// opened in place of its list, whose h1 is then clipped, as on a phone. A page that shows
// neither has a clipped h1, as Home on a phone does.
const shownTitle = () => {
  const titles = [...document.querySelectorAll<HTMLElement>('h1')].filter(isShown);
  const items = [...document.querySelectorAll<HTMLElement>('main h2[tabindex="-1"]')];
  return titles.find((title) => !isClipped(title)) ?? items.find(isShown) ?? titles[0];
};

// The title that focusPage gave the focus to, until a person moves on from it.
let held: HTMLElement | undefined;

const releaseHeld = () => {
  // A title that is taken out of the page can lose the focus with an event too. It is
  // out by the time this runs, and stays held for what replaces it.
  queueMicrotask(() => {
    if (held?.isConnected === true && document.activeElement !== held) {
      held = undefined;
    }
  });
};

// Gives focus to the page's title, or its main region, as opening the page
// would leave it for a keyboard.
export const focusPage = () => {
  const target = shownTitle() ?? document.querySelector('main');
  if (target === null) {
    return;
  }
  if (!target.hasAttribute('tabindex')) {
    target.tabIndex = -1;
  }
  target.focus({ preventScroll: true });
  held = target;
  target.addEventListener('focusout', releaseHeld);
};

// Moves the focus on from a title that has just been replaced while it held it, as when
// a page shown from an earlier read turns out not to load.
export const focusReplacement = () => {
  if (held?.isConnected === false && document.activeElement === document.body) {
    focusPage();
  }
};

const TEXT_FIELD = 'input:not([type="checkbox"], [type="radio"]), textarea';

// What had the focus when a page was asked for, and the name of the navigation inside the
// page that it was in, if any.
type Asked = { before: Element | null; navigation: string | undefined };

// `isFollowed` is whether a link or a command opened the page, rather than Back or Forward.
type Arrival = Asked & { isFollowed: boolean; page: Element; path: string };

const leadsTo = (element: Element | null, path: string): element is HTMLAnchorElement =>
  element instanceof HTMLAnchorElement && element.pathname === path;

const NAMED = 'nav[aria-label]';

const navigationOf = (element: Element | null, page: Element | null) =>
  page?.contains(element) === true
    ? (element?.closest(NAMED)?.getAttribute('aria-label') ?? undefined)
    : undefined;

// The followed link as the page that arrived draws it again, in the navigation of the same
// name: opening a section of Hub settings from the page without one replaces both.
const redrawnLink = ({ before, isFollowed, navigation, page, path }: Arrival) => {
  if (!isFollowed || navigation === undefined || !leadsTo(before, path)) {
    return undefined;
  }
  return [...page.querySelectorAll<HTMLAnchorElement>(`${NAMED} a`)].find(
    (link) =>
      leadsTo(link, path) &&
      link.closest(NAMED)?.getAttribute('aria-label') === navigation &&
      isShown(link),
  );
};

// Whether `element` keeps the focus on the page that has just arrived.
const keepsFocus = (element: Element, { before, isFollowed, page, path }: Arrival) => {
  // The top bar's More panel is a dialog too, though not a modal one.
  if (element.matches(TEXT_FIELD) || element.closest('[role="dialog"]') !== null) {
    return true;
  }
  if (!page.contains(element) || !isShown(element)) {
    return false;
  }
  // The page put it there itself, as it does on the row a way back names. Otherwise only
  // the link that led here keeps it.
  return element !== before || (isFollowed && leadsTo(element, path));
};

// Moves focus to the title of each page that opens at another path, as DESIGN.md's
// "Arriving on a page" says. Returns the ref of the element that holds the page, which
// leaves out the bars around it.
export const useArrivalFocus = () => {
  const router = useRouter();
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let asked: (Asked & { path: string }) | undefined;
    let isFollowed = true;
    const unsubscribe = [
      // The router's own events do not tell Back from a link. A page that corrects its
      // address replaces it, which says nothing about how the page was opened.
      router.history.subscribe(({ action: { type } }) => {
        if (type !== 'REPLACE') {
          isFollowed = type === 'PUSH';
        }
      }),
      // A page can correct its own address as it opens, which asks for the same path again.
      router.subscribe('onBeforeNavigate', ({ toLocation: { pathname } }) => {
        if (asked?.path !== pathname) {
          const before = document.activeElement;
          asked = { before, navigation: navigationOf(before, page.current), path: pathname };
        }
      }),
      router.subscribe('onRendered', ({ fromLocation, pathChanged, toLocation }) => {
        const { before, navigation } = asked ?? { before: null, navigation: undefined };
        asked = undefined;
        const { activeElement } = document;
        // The first page opens as the browser leaves it.
        if (fromLocation === undefined || !pathChanged || page.current === null) {
          return;
        }
        const arrival = {
          before,
          isFollowed,
          navigation,
          page: page.current,
          path: toLocation.pathname,
        };
        if (activeElement !== null && keepsFocus(activeElement, arrival)) {
          return;
        }
        const link = redrawnLink(arrival);
        if (link === undefined) {
          focusPage();
        } else {
          link.focus({ preventScroll: true });
        }
      }),
    ];
    return () => {
      for (const stop of unsubscribe) {
        stop();
      }
    };
  }, [router]);
  return page;
};
