import type { LimitProblem } from '@heimdall/schema';

// Settings that do not hold together, and every reason why.
export class InvalidSettingsError extends Error {
  override name = 'InvalidSettingsError';
  readonly problems: readonly LimitProblem[];

  constructor(message: string, problems: readonly LimitProblem[]) {
    super(message);
    this.problems = problems;
  }
}
