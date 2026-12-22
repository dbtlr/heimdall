// A keyboard is never this short, and browser toolbars that come and go are.
const LEAST_KEYBOARD_PX = 120;

// How much of the page's height the on-screen keyboard covers at its foot, or
// undefined without one. The visual viewport shrinks for the keyboard and the
// page's own height does not. A page zoomed in by hand also has a smaller one,
// which is no keyboard.
export const keyboardInset = ({
  height,
  offsetTop,
  pageHeight,
  scale,
}: {
  height: number;
  offsetTop: number;
  pageHeight: number;
  scale: number;
}): number | undefined =>
  scale > 1.01 || pageHeight - height < LEAST_KEYBOARD_PX
    ? undefined
    : Math.max(0, Math.round(pageHeight - height - offsetTop));
