import { expect, test } from 'bun:test';

import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { settle, show, useDocument } from '../components/ui/test-dom.ts';
import { useOpenedPage } from './use-opened-page.ts';

useDocument();

// This document lays nothing out, so what is `hidden` stands for what the width hides.
function checkVisibility(this: Element) {
  return this.closest('[hidden]') === null;
}

let go: (isOpen: boolean) => void = () => {};
let move: (group: string) => void = () => {};
let look: (range: string) => void = () => {};

// A phone's list, whose one row stands in the part named `group`.
function Phone() {
  const [isOpen, setOpen] = useState(false);
  const [group, setGroup] = useState('paired');
  const [range, setRange] = useState('6h');
  go = setOpen;
  move = setGroup;
  look = setRange;
  const { list, page } = useOpenedPage(isOpen);
  return (
    <>
      <div {...list} hidden={isOpen}>
        <section key={group}>
          <a href={`?range=${range}`} id="server-1" onClick={(event) => event.preventDefault()}>
            server-1
          </a>
        </section>
      </div>
      <div {...page} hidden={!isOpen}>
        <h2 tabIndex={-1}>server-1, opened</h2>
      </div>
    </>
  );
}

test('opening a row focuses its page, and going back its link, also once the row has moved', async () => {
  Element.prototype.checkVisibility = checkVisibility;
  show(<Phone />);
  await userEvent.setup({ document }).click(document.querySelector('a')!);
  go(true);
  await settle();
  expect(document.activeElement?.textContent).toBe('server-1, opened');
  move('unpaired');
  look('24h');
  await settle();
  go(false);
  await settle();
  expect(document.activeElement?.textContent).toBe('server-1');
  // The list that was held shows first, and the one read again moves the row.
  move('gone quiet');
  await settle();
  expect(document.activeElement?.textContent).toBe('server-1');
  document.querySelector('a')?.blur();
  move('paired');
  await settle();
  expect(document.activeElement).toBe(document.body);
});
