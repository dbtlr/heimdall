import { DURATION_HELP, parseDuration } from '@heimdall/schema';
import { createValidator } from '@loomcli/validators';

// A Loom validator for a duration option. It keeps the token, as `date()` does,
// so the action reads it with `parseDuration`.
export const duration = () =>
  createValidator({
    parse: (raw) =>
      parseDuration(raw) === undefined ? { issues: [{ message: DURATION_HELP }] } : { value: raw },
  });
