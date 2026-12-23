import { expect, test } from 'bun:test';

import { keyboardInset } from './keyboard-inset.ts';

const phone = { height: 844, isTyping: true, offsetTop: 0, pageHeight: 844, scale: 1 };

test('the keyboard covers what the visual viewport lost, less what the page moved up', () => {
  expect(keyboardInset(phone)).toBeUndefined();
  expect(keyboardInset({ ...phone, height: 508 })).toBe(336);
  expect(keyboardInset({ ...phone, height: 508, offsetTop: 100 })).toBe(236);
});

test('a browser toolbar, a page zoomed by hand, or one that is still wide without a field in use is no keyboard', () => {
  expect(keyboardInset({ ...phone, isTyping: false, pageHeight: 2336 })).toBeUndefined();
  expect(keyboardInset({ ...phone, height: 770 })).toBeUndefined();
  expect(keyboardInset({ ...phone, height: 422, scale: 2 })).toBeUndefined();
});
