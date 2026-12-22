import { z } from 'zod';

// How a stored Hub setting got its value: copied from startup configuration
// once, set by a named caller or the local CLI, or an initial value of a
// manager that nobody has edited. A value nothing stores is built in.
export const SettingOriginSchema = z.enum(['imported', 'initial', 'set']);
export type SettingOrigin = z.infer<typeof SettingOriginSchema>;

// What `hub_status.settings` holds for one area of Hub settings: the version
// the running Hub uses, and since when. Times are epoch milliseconds. A reader
// trusts it only when `startedAt` is the row's `started_at`: an older Hub's
// start leaves a newer Hub's entry in place. A reader drops keys it does not
// know, so a newer Hub may record more.
export const RunningSettingsSchema = z.object({
  // The newest version it could not load, with the reason.
  failure: z.object({ at: z.number(), reason: z.string(), version: z.int() }).nullable(),
  // What it uses, for an area with no other copy that a reader can take it from.
  inUse: z.unknown().optional(),
  loadedAt: z.number(),
  startedAt: z.number(),
  // Startup configuration has values for the area that differ from the ones
  // imported, and so have no effect.
  startupIgnored: z.boolean(),
  // Null while it uses the last values applied, having loaded no version.
  version: z.int().nullable(),
});
export type RunningSettings = z.infer<typeof RunningSettingsSchema>;
