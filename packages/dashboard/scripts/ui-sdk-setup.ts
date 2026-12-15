// Checks that a checkout gives agents the UI SDK setup the dashboard pins:
// both packages at one exact version, installed at it, the skill copied whole
// from the installed core package, its license, the discovery links, and the
// dashboard guide pointing at files that exist. Returns one line per problem.
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const UI_SDK_PACKAGES = ['@ui-sdk/core', '@ui-sdk/react'] as const;

// Where the files live. `installed` holds the installed packages, by name.
export type SetupPaths = {
  dashboard: string;
  installed: Record<(typeof UI_SDK_PACKAGES)[number], string>;
  repo: string;
};

// The rules the dashboard guide must state, in its own words.
export const GUIDE_RULES = [
  '../../skills/ui-sdk/SKILL.md',
  'node_modules/@ui-sdk/react/docs/llms.txt',
  'references/build-interface.md',
  'references/create-component.md',
  'node_modules/@ui-sdk/react/docs/core.md',
  'node_modules/@ui-sdk/react/docs/rendering.md',
  'references/agent-ready.md',
  'references/testing.md',
  'Use the repository copy even if a global skill exists.',
  'Only src/components/ui may import public UI SDK component or behavior entries.',
  'Do not expose a runtime bridge.',
];

// Each link an agent harness follows to the skill, and where it must point.
const LINKS = [
  ['.agents/skills/ui-sdk', '../../skills/ui-sdk'],
  ['.claude/skills/ui-sdk', '../../skills/ui-sdk'],
  ['packages/dashboard/CLAUDE.md', 'AGENTS.md'],
] as const;

const exists = async (path: string) => {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};

const readJson = async (path: string) => record(JSON.parse(await readFile(path, 'utf8')));

// Every file under `root`, as paths relative to it.
const filesUnder = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .toSorted();
};

const pinProblems = async ({ dashboard, installed, repo }: SetupPaths) => {
  const problems: string[] = [];
  const manifest = await readJson(join(dashboard, 'package.json'));
  const dependencies = record(manifest.dependencies);
  const pins = UI_SDK_PACKAGES.map((name) => {
    const pin = dependencies[name];
    return typeof pin === 'string' ? pin : undefined;
  });
  for (const [index, name] of UI_SDK_PACKAGES.entries()) {
    const pin = pins[index];
    if (pin === undefined || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(pin)) {
      problems.push(`${name} is pinned as ${String(pin)}, not an exact version`);
    }
  }
  if (pins[0] !== pins[1]) {
    problems.push(`@ui-sdk/core ${String(pins[0])} and @ui-sdk/react ${String(pins[1])} differ`);
  }
  const lock = await readFile(join(repo, 'bun.lock'), 'utf8');
  for (const [index, name] of UI_SDK_PACKAGES.entries()) {
    const pin = pins[index];
    // oxlint-disable-next-line no-await-in-loop -- two small reads, in the pins' order.
    const { version } = await readJson(join(installed[name], 'package.json'));
    if (version !== pin) {
      problems.push(`${name} ${String(version)} is installed, but the pin is ${String(pin)}`);
    }
    if (!lock.includes(`"${name}": ["${name}@${String(pin)}"`)) {
      problems.push(`bun.lock does not resolve ${name} to ${String(pin)}`);
    }
  }
  return problems;
};

const skillProblems = async ({ installed, repo }: SetupPaths) => {
  const problems: string[] = [];
  const source = join(installed['@ui-sdk/core'], 'skills/ui-sdk');
  const copy = join(repo, 'skills/ui-sdk');
  const [expected, actual] = await Promise.all([filesUnder(source), filesUnder(copy)]);
  for (const file of expected.filter((path) => !actual.includes(path))) {
    problems.push(`skills/ui-sdk/${file} is missing`);
  }
  for (const file of actual.filter((path) => !expected.includes(path))) {
    problems.push(`skills/ui-sdk/${file} is not in the installed skill`);
  }
  const shared = expected.filter((path) => actual.includes(path));
  const contents = await Promise.all(
    shared.map(async (file) =>
      Promise.all([readFile(join(source, file)), readFile(join(copy, file))]),
    ),
  );
  for (const [index, [want, have]] of contents.entries()) {
    if (!want.equals(have)) {
      problems.push(`skills/ui-sdk/${String(shared[index])} differs from the installed skill`);
    }
  }
  const [license, copiedLicense] = await Promise.all([
    readFile(join(installed['@ui-sdk/core'], 'LICENSE')),
    readFile(join(repo, 'skills/ui-sdk.LICENSE')).catch(() => Buffer.alloc(0)),
  ]);
  if (!license.equals(copiedLicense)) {
    problems.push('skills/ui-sdk.LICENSE is not the installed package license');
  }
  return problems;
};

const linkProblems = async ({ repo }: SetupPaths) => {
  const problems: string[] = [];
  for (const [path, target] of LINKS) {
    // oxlint-disable-next-line no-await-in-loop -- three links, reported in order.
    const actual = await readlink(join(repo, path)).catch(() => undefined);
    if (actual !== target) {
      problems.push(`${path} links to ${String(actual)}, not ${target}`);
    }
  }
  return problems;
};

const guideProblems = async ({ dashboard, installed, repo }: SetupPaths) => {
  const problems: string[] = [];
  const guide = await readFile(join(dashboard, 'AGENTS.md'), 'utf8').catch(() => '');
  for (const rule of GUIDE_RULES) {
    if (!guide.replaceAll(/\s+/gu, ' ').includes(rule)) {
      problems.push(`packages/dashboard/AGENTS.md does not say "${rule}"`);
    }
  }
  const react = installed['@ui-sdk/react'];
  const skill = join(repo, 'skills/ui-sdk');
  const paths = [
    join(dashboard, '../../skills/ui-sdk/SKILL.md'),
    join(react, 'docs/llms.txt'),
    join(react, 'docs/core.md'),
    join(react, 'docs/rendering.md'),
    ...['build-interface', 'create-component', 'agent-ready', 'testing'].map((name) =>
      join(skill, `references/${name}.md`),
    ),
  ];
  const found = await Promise.all(paths.map(exists));
  for (const [index, path] of paths.entries()) {
    if (found[index] !== true) {
      problems.push(`the dashboard guide names ${relative(repo, path)}, which is missing`);
    }
  }
  const root = await readFile(join(repo, 'CLAUDE.md'), 'utf8');
  if (!root.includes('(packages/dashboard/AGENTS.md)')) {
    problems.push('CLAUDE.md does not link to packages/dashboard/AGENTS.md');
  }
  return problems;
};

export const checkUiSdkSetup = async (paths: SetupPaths) =>
  (
    await Promise.all([
      pinProblems(paths),
      skillProblems(paths),
      linkProblems(paths),
      guideProblems(paths),
    ])
  ).flat();
