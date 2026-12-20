// The Hub settings page's address: the System the limits are narrowed to.
export const settingsSearch = ({ system }: { system?: unknown }): { system?: string } =>
  typeof system === 'string' && system !== '' ? { system } : {};
