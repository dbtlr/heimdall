// A command that cannot run: no fill, muted ink, and an edge that keeps its
// size. `aria-disabled` looks the same and keeps focus, for a command waiting
// for its own answer.
const DISABLED =
  'disabled:cursor-default disabled:border-border disabled:bg-transparent disabled:font-normal disabled:text-muted-foreground aria-disabled:cursor-default aria-disabled:border-border aria-disabled:bg-transparent aria-disabled:font-normal aria-disabled:text-muted-foreground';

const FILLED = `min-h-11 rounded-lg border border-transparent px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 ${DISABLED}`;

// How a command looks: `primary` for the one that finishes a task, `quiet` for
// a secondary command such as Cancel, `danger` for the button that confirms a
// destructive one and never for its trigger, and `text` for a command set in a
// line. It lives apart from the UI SDK primitives, so a native button can share
// it without loading them.
export const BUTTON_LOOKS = {
  danger: `${FILLED} bg-destructive text-on-fill`,
  primary: `${FILLED} bg-primary text-primary-foreground`,
  quiet: `min-h-11 rounded-lg border bg-secondary px-4 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 ${DISABLED}`,
  text: `min-h-11 px-2 text-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-2 disabled:no-underline ${DISABLED}`,
} as const;

export type ButtonLook = keyof typeof BUTTON_LOOKS;
