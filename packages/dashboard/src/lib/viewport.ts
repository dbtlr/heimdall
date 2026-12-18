// Where the dashboard switches between the phone layout, with Home and the
// bottom bar, and the desktop one, with Fleet and the top bar's sections:
// Tailwind's `lg`, 64rem: 1024 px at the default font size. It stays in rem so
// the reads switch where the CSS does when the browser's font size is larger.
export const DESKTOP_MEDIA = '(width >= 64rem)';

// Whether the browser's window is desktop-wide; undefined on the server,
// which cannot tell, so it renders both layouts and CSS shows one.
export const isDesktopWide = (): boolean | undefined =>
  typeof globalThis.matchMedia === 'function'
    ? globalThis.matchMedia(DESKTOP_MEDIA).matches
    : undefined;

// Which of the landing page's reads a load needs: both while the width is
// unknown, else only the one its layout shows.
export const landingReads = (desktop: boolean | undefined) => ({
  board: desktop !== false,
  home: desktop !== true,
});
