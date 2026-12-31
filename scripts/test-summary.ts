// Reads what `bun test` wrote for each shard and names what failed, so the end of a
// run says which tests to look at.

export type ShardReport = { code: number; name: string; stderr: string; timedOut: boolean };

const FILE_HEADER = /^(?:::group::)?(\S.*[._](?:test|spec)\.tsx?):$/u;
// Bun leaves the duration off a test that failed within a few microseconds.
const FAILED_TEST = /^\(fail\) (.+?)(?: \[\d+(?:\.\d+)?m?s\])?$/u;
// A long run lists its skipped, todo and failed tests again, under no file.
const REPEAT_HEADER = /^\d+ tests (?:skipped|todo|failed):$/u;
const ERROR_HEADER = '# Unhandled error between tests';
const ERROR_RULE = /^-+$/u;
// The source excerpt Bun prints above an error's message.
const EXCERPT = /^(?:\s*\d+ \||\s*\^|\s*$)/u;

const readShard = ({ name, stderr }: ShardReport) => {
  const tests = new Map<string, string>();
  const errors: string[] = [];
  const lines = stderr.split('\n');
  let file = '';
  let repeating = false;

  for (const [index, line] of lines.entries()) {
    const header = FILE_HEADER.exec(line)?.[1];
    const failed = FAILED_TEST.exec(line)?.[1];
    if (header !== undefined) {
      file = header;
      repeating = false;
    } else if (REPEAT_HEADER.test(line)) {
      repeating = true;
    } else if (failed !== undefined && !(repeating && [...tests.values()].includes(failed))) {
      tests.set(`[${name}] ${file}: ${failed}`, failed);
    } else if (line === ERROR_HEADER && ERROR_RULE.test(lines[index + 1] ?? '')) {
      const message = lines.slice(index + 2).find((next) => !EXCERPT.test(next));
      errors.push(`[${name}] ${file}: error between tests: ${message ?? ''}`);
    }
  }
  return { errors, tests: [...tests.keys()] };
};

// One line for each failed test, then each error raised between tests, then each shard
// that ran out of time, or that failed without naming a test or an error. A shard that
// passed adds nothing.
export const summarizeFailures = (shards: readonly ShardReport[]): string[] => {
  const failed = shards
    .filter((shard) => shard.code !== 0)
    .map((shard) => Object.assign(readShard(shard), shard));
  return [
    ...failed.flatMap((shard) => shard.tests),
    ...failed.flatMap((shard) => shard.errors),
    ...failed.flatMap(({ code, errors, name, tests, timedOut }) => {
      if (timedOut) {
        return [`[${name}] ran out of time and was stopped`];
      }
      return tests.length + errors.length > 0
        ? []
        : [`[${name}] exited with code ${String(code)} and named no failed test`];
    }),
  ];
};
