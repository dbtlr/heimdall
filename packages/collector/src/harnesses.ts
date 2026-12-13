// Harnesses observed in the process table and installation directories.
export const HARNESS_NAMES = ['claude-code', 'codex'] as const;

export type Harness = (typeof HARNESS_NAMES)[number];

// Where a Harness installs to, by kind of place. The Collector finds a Harness
// from these places alone and never runs it.
export type HarnessInstallPlaces = {
  // Homebrew formula and cask names: each version has a directory of its own
  // under the Cellar or Caskroom.
  homebrew: readonly string[];
  // mise tool directory names under `installs`: each version has a directory.
  mise: readonly string[];
  // A directory under the data directory (`$XDG_DATA_HOME`, else
  // `~/.local/share`) whose entries are named by version, such as the
  // Harness's own native installer keeps.
  native?: string;
  // npm package names: a global install has a `package.json` naming the version.
  npm: readonly string[];
  // `node_modules` directories under the home directory that only this Harness
  // installs into, beyond the global ones every Harness shares.
  npmRoots?: readonly string[];
};

// How a Harness shows in the process table: the executable names its native
// process runs under. A process matches when its executable's name is one of
// these exactly, so `claude-proxy` is not Claude Code. A Harness that runs as a
// script under another runtime shows as that runtime and is not matched, since
// telling it apart would take its command-line arguments.
export type HarnessProcessIdentity = { names: readonly string[] };

export const HARNESSES: Record<
  Harness,
  {
    defaultDir: string;
    installs: HarnessInstallPlaces;
    process: HarnessProcessIdentity;
    trees: readonly string[];
  }
> = {
  'claude-code': {
    defaultDir: '.claude',
    installs: {
      homebrew: ['claude-code'],
      mise: ['claude', 'npm-anthropic-ai-claude-code'],
      native: 'claude/versions',
      npm: ['@anthropic-ai/claude-code'],
      npmRoots: ['.claude/local/node_modules'],
    },
    process: { names: ['claude'] },
    trees: ['projects'],
  },
  codex: {
    defaultDir: '.codex',
    installs: {
      homebrew: ['codex'],
      mise: ['codex', 'npm-openai-codex'],
      npm: ['@openai/codex'],
    },
    process: { names: ['codex'] },
    trees: ['sessions'],
  },
};

// Antigravity currently supports only opt-in transcript capture.
export const TRANSCRIPT_SOURCES = {
  ...HARNESSES,
  antigravity: { defaultDir: '.gemini/antigravity-cli', trees: ['brain'] },
};

export type SourceHarness = keyof typeof TRANSCRIPT_SOURCES;

export const isSourceHarness = (value: string): value is SourceHarness =>
  Object.hasOwn(TRANSCRIPT_SOURCES, value);

// Whether an executable at `path` is one of `harness`'s: its file name is one
// of the Harness's process names, or it is an entry of the Harness's native
// install directory, whose executables the native installer names by version.
// The native directory is matched by its tail, so it is found under any
// account's data directory.
export const isHarnessExecutable = (harness: Harness, path: string) => {
  const { installs, process } = HARNESSES[harness];
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const directory = path.slice(0, Math.max(slash, 0));
  return (
    process.names.includes(name) ||
    (installs.native !== undefined && directory.endsWith(`/${installs.native}`))
  );
};
