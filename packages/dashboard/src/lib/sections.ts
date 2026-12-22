// The dashboard's sections, in the desktop top bar's order. Fleet is the
// landing page from 1024 px, the overview of the monitored fleet with a row
// per System; Activity lists what changed across the fleet.
export const SECTIONS = [
  { key: 'fleet', label: 'Fleet' },
  { key: 'services', label: 'Services' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'agents', label: 'Agents' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'activity', label: 'Activity' },
] as const;

export type Section = (typeof SECTIONS)[number]['key'];

// The phone's bottom bar below 1024 px: Jobs and Maintenance live under More.
export const PHONE_TABS = [
  { key: 'home', label: 'Home' },
  { key: 'services', label: 'Services' },
  { key: 'agents', label: 'Agents' },
  { key: 'activity', label: 'Activity' },
  { key: 'more', label: 'More' },
] as const;

export type PhoneTab = (typeof PHONE_TABS)[number]['key'];

// The Services filter for Services with an update, which a System's page opens.
export const MAINTENANCE_STATUS = ['updates'] as const;

// The section a page belongs to: the landing page and a System or Condition
// page to Fleet, a Service page to Services, a Session or project page to
// Agents, and Jobs and Maintenance to their own. The More page and unknown
// paths belong to none.
export const sectionOf = (path: string): Section | undefined => {
  const parts = path.split('/').filter((part) => part !== '');
  const [first, , kind] = parts;
  if (first === undefined) {
    return 'fleet';
  }
  if (first === 'systems') {
    if (kind === 'services') {
      return 'services';
    }
    return kind === 'sessions' ? 'agents' : 'fleet';
  }
  if (first === 'agents' || first === 'projects') {
    return 'agents';
  }
  return SECTIONS.find(({ key }) => key !== 'fleet' && key === first)?.key;
};

// The pages desktop More holds, Hub status, Hub settings with its sections,
// Access with its devices and clients, Collectors and Doctor, and the phone's More page, so both widths mark More
// while one is open.
export const isMorePage = (path: string): boolean =>
  /^\/(?:hub(?:\/settings(?:\/[a-z]+)?)?|access(?:\/[a-z]+(?:\/\d+)?)?|collectors|doctor|more)\/?$/u.test(
    path,
  );

// The bottom-bar tab a page belongs to: Home for what Fleet holds on desktop,
// its section's own tab, else More, which holds Jobs, Maintenance, Hub status,
// Hub settings, Access, Collectors, Doctor, and the More page itself.
export const phoneTabOf = (path: string): PhoneTab | undefined => {
  const section = sectionOf(path);
  if (section === 'jobs' || section === 'maintenance' || isMorePage(path)) {
    return 'more';
  }
  return section === 'fleet' ? 'home' : section;
};
