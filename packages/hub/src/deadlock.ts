// PostgreSQL's deadlock_detected, which Bun reports in `errno`. It aborts one
// transaction of the deadlock, and nothing of it commits.
const DEADLOCK_DETECTED = '40P01';

export const isDeadlock = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'errno' in error &&
  error.errno === DEADLOCK_DETECTED;
