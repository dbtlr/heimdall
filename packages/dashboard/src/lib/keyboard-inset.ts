// A keyboard is never this short, and browser toolbars that come and go are.
const LEAST_KEYBOARD_PX = 120;

// How much of the page's height the on-screen keyboard covers at its foot, or
// undefined without one. The visual viewport shrinks for the keyboard and the
// page's own height does not. A page zoomed in by hand also has a smaller one,
// which is no keyboard, and nor is one still laid out wider than the screen while it
// loads. A keyboard is up only while a person is in a field.
export const keyboardInset = ({
  height,
  isTyping,
  offsetTop,
  pageHeight,
  scale,
}: {
  height: number;
  isTyping: boolean;
  offsetTop: number;
  pageHeight: number;
  scale: number;
}): number | undefined =>
  !isTyping || scale > 1.01 || pageHeight - height < LEAST_KEYBOARD_PX
    ? undefined
    : Math.max(0, Math.round(pageHeight - height - offsetTop));
