const named = (value: unknown): value is string => typeof value === 'string' && value !== '';

// The Hub settings page's address: `item` is the row of the section's list that the
// inspector shows, and `system` the one the limits are narrowed to.
export const settingsSearch = ({
  item,
  system,
}: {
  item?: unknown;
  system?: unknown;
}): { item?: string; system?: string } => ({
  ...(named(item) && { item }),
  ...(named(system) && { system }),
});
