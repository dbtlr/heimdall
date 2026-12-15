// How a command looks: `primary` for the one that finishes a task, `quiet` for
// a secondary command such as Cancel, and `text` for a command set in a line.
// It lives apart from the UI SDK primitives, so a native button can share it
// without loading them.
export const BUTTON_LOOKS = {
  primary:
    'min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2',
  quiet:
    'min-h-11 rounded-lg border bg-secondary px-4 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2',
  text: 'min-h-11 px-2 text-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-2',
} as const;

export type ButtonLook = keyof typeof BUTTON_LOOKS;
