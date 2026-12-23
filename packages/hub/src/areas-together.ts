import type { LimitProblem } from '@heimdall/schema';

import { InvalidSettingsError } from './invalid-settings.ts';
import { LIMITS_AREA } from './limit-settings.ts';
import { RETENTION_AREA } from './retention-settings.ts';
import type { AreaName, SettingEdit } from './stored-settings.ts';
import { windowProblems } from './window-rule.ts';

// The areas that one rule ties together. A change to either is checked with the other
// as it is stored, so both are held.
const TIED: readonly AreaName[] = [LIMITS_AREA.name, RETENTION_AREA.name];

// `names` and every area tied to one of them.
export const withTied = (names: readonly AreaName[]): AreaName[] =>
  TIED.some((name) => names.includes(name)) ? [...new Set([...names, ...TIED])] : [...names];

export const isTied = (name: AreaName) => TIED.includes(name);

// What is wrong between the tied areas, given what each one stores, or in one of them.
export const problemsTogether = (
  settingsOf: (name: AreaName) => readonly SettingEdit[],
): readonly LimitProblem[] => {
  try {
    return windowProblems(
      LIMITS_AREA.read(settingsOf(LIMITS_AREA.name)),
      RETENTION_AREA.read(settingsOf(RETENTION_AREA.name)).rawVitalsDays,
    );
  } catch (error) {
    if (error instanceof InvalidSettingsError) {
      return error.problems;
    }
    throw error;
  }
};
