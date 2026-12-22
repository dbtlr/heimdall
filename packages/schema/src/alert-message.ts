import { CONDITION_KIND_NAMES, conditionSubject } from './condition-names.ts';
import type { ConditionKind } from './condition-names.ts';

// The words of the message that the Hub pushes for a Condition at alert. The
// dashboard shows the same ones before delivery is changed.

// A whole number of minutes, as hours and minutes.
export const minutesText = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return 'under a minute';
  }
  const hours = Math.floor(minutes / 60);
  return [
    hours > 0 ? `${String(hours)} h` : '',
    minutes % 60 > 0 ? `${String(minutes % 60)} min` : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
};

export const alertTitle = ({
  kind,
  subject,
  system,
}: {
  kind: ConditionKind;
  subject: string;
  system: string;
}): string => {
  const label = conditionSubject({ kind, subject });
  return `${CONDITION_KIND_NAMES[kind]} on ${system}${label === '' ? '' : `: ${label}`}`;
};

// `reason` is the Hub's own sentence, and `ms` how long the Condition has been at
// alert.
export const alertBody = (reason: string, ms: number): string =>
  `${reason} At alert for ${minutesText(ms)}.`;
