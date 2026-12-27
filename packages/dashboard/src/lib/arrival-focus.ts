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

// Gives focus to the page's title, or its main region, as opening the page
// would leave it for a keyboard.
export const focusPage = () => {
  const target = shownTitle() ?? document.querySelector('main');
  if (target !== null && !target.hasAttribute('tabindex')) {
    target.tabIndex = -1;
  }
  target?.focus({ preventScroll: true });
};

const TEXT_FIELD = 'input:not([type="checkbox"], [type="radio"]), textarea';

// Whether `element` keeps the focus on the page that has just arrived at `path`. `before`
// is what had it when the page was asked for.
const keepsFocus = (
  element: Element,
  { before, page, path }: { before: Element | null; page: Element; path: string },
) => {
  if (element.matches(TEXT_FIELD) || element.closest('[aria-modal="true"]') !== null) {
    return true;
  }
  if (!page.contains(element) || !isShown(element)) {
    return false;
  }
  // The page put it there itself, as it does on the row a way back names. Otherwise only
  // the link that led here keeps it.
  return element !== before || (element instanceof HTMLAnchorElement && element.pathname === path);
};

// Moves focus to the title of each page that opens at another path, as DESIGN.md's
// "Arriving on a page" says. Returns the ref of the element that holds the page, which
// leaves out the bars around it.
export const useArrivalFocus = () => {
  const router = useRouter();
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let asked: { before: Element | null; path: string } | undefined;
    const unsubscribe = [
      // A page can correct its own address as it opens, which asks for the same path again.
      router.subscribe('onBeforeNavigate', ({ toLocation: { pathname } }) => {
        if (asked?.path !== pathname) {
          asked = { before: document.activeElement, path: pathname };
        }
      }),
      router.subscribe('onRendered', ({ fromLocation, pathChanged, toLocation }) => {
        const { before = null } = asked ?? {};
        asked = undefined;
        const { activeElement } = document;
        // The first page opens as the browser leaves it.
        if (fromLocation === undefined || !pathChanged || page.current === null) {
          return;
        }
        const arrival = { before, page: page.current, path: toLocation.pathname };
        if (activeElement === null || !keepsFocus(activeElement, arrival)) {
          focusPage();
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
