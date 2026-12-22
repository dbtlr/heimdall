import { expect, test } from 'bun:test';

import { keyboardInset } from './keyboard-inset.ts';

const phone = { height: 844, offsetTop: 0, pageHeight: 844, scale: 1 };

test('the keyboard covers what the visual viewport lost, less what the page moved up', () => {
  expect(keyboardInset(phone)).toBeUndefined();
  expect(keyboardInset({ ...phone, height: 508 })).toBe(336);
  expect(keyboardInset({ ...phone, height: 508, offsetTop: 100 })).toBe(236);
});

test('a browser toolbar or a page zoomed by hand is no keyboard', () => {
  expect(keyboardInset({ ...phone, height: 770 })).toBeUndefined();
  expect(keyboardInset({ ...phone, height: 422, scale: 2 })).toBeUndefined();
});
