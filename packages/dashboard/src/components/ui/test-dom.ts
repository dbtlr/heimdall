// A browser document for the primitive tests, registered for one test file at
// a time so the server-rendering tests elsewhere keep running without one.
// React schedules updates as it does in a browser, without act(): an agent's
// step must see its change land before the step returns. The stubs fill gaps a
// non-browser DOM leaves, as UI SDK's testing guide lists.
import { afterAll, afterEach, beforeAll } from 'bun:test';

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';

declare global {
  // Makes UI SDK's development warnings throw, so a test fails on one.
  var __UI_SDK_STRICT__: boolean | undefined;
}

const nothing = () => {};

const stub = () => {
  HTMLElement.prototype.showPopover = nothing;
  HTMLElement.prototype.hidePopover = nothing;
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = nothing;
  Element.prototype.checkVisibility = () => true;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
};

const roots: Root[] = [];

// Renders `node` into a fresh container and returns the container.
export const show = (node: ReactNode) => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  roots.push(root);
  // oxlint-disable-next-line node/no-sync -- React's flushSync, not a blocking file call.
  flushSync(() => root.render(node));
  return container;
};

// Lets React and the SDK finish the work a change scheduled.
export const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop, promise/avoid-new -- each turn waits for a frame and a task.
    await new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }
};

// Registers the document before the file's first test and removes it after
// the last, unmounting whatever each test rendered.
export const useDocument = () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: 'http://localhost/', width: 1024 });
    globalThis.__UI_SDK_STRICT__ = true;
    stub();
  });
  afterEach(async () => {
    for (const root of roots.splice(0)) {
      // oxlint-disable-next-line node/no-sync -- React's flushSync, not a blocking file call.
      flushSync(() => root.unmount());
    }
    document.body.replaceChildren();
    // React's passive effects still need the window after an unmount.
    await settle();
  });
  afterAll(async () => {
    globalThis.__UI_SDK_STRICT__ = undefined;
    await GlobalRegistrator.unregister();
  });
};
