import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, link, mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';

import { servicePaths } from '@heimdall/service';

import { describeError } from './errors.ts';

// How the Hub keeps a secret it must use again, such as the ntfy topic: sealed
// in the database with AES-256-GCM, under a key in a file that never leaves the
// Hub's System (docs/architecture.md, "What stays private").

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
// The nonce size that GCM is specified for. Each value takes a new random one.
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1.';
// One line of base64url, the whole file.
const KEY_TEXT = /^[\w-]{43}\n?$/u;
const GROUP_OR_OTHER = 0o077;

export const secretKeyPath = (home: string) =>
  join(dirname(servicePaths('hub', home).log), 'hub-secrets.key');

// The key file could not be created or read, or holds no key. It names the file
// and never its content.
export class SecretKeyError extends Error {
  override name = 'SecretKeyError';
}

// A secret as somebody entered it, on its way to being sealed. It shows nothing
// of itself when it is printed, logged, or written as JSON.
export class EnteredSecret {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  reveal(): string {
    return this.#text;
  }

  toJSON(): string {
    return '[secret]';
  }

  toString(): string {
    return '[secret]';
  }

  [inspect.custom](): string {
    return '[secret]';
  }
}

const isCode = (error: unknown, code: string) =>
  error instanceof Error && 'code' in error && error.code === code;

// The key in the file at `path`, or undefined without one.
const readKey = async (path: string): Promise<Buffer | undefined> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      return undefined;
    }
    throw new SecretKeyError(`Could not read the key file ${path}: ${describeError(error)}`);
  }
  const key = KEY_TEXT.test(text) ? Buffer.from(text.trim(), 'base64url') : undefined;
  if (key?.length !== KEY_BYTES) {
    throw new SecretKeyError(`The key file ${path} does not hold a key.`);
  }
  return key;
};

// Creates the key file whole, and never replaces one: of two processes that
// create it at once, both use the first one's.
const createKey = async (path: string): Promise<Buffer> => {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    const directory = dirname(path);
    const made = await mkdir(directory, { mode: 0o700, recursive: true });
    if (made !== undefined) {
      await chmod(directory, 0o700);
    }
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(`${randomBytes(KEY_BYTES).toString('base64url')}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, path).catch((error: unknown) => {
      if (!isCode(error, 'EEXIST')) {
        throw error;
      }
    });
  } catch (error) {
    throw new SecretKeyError(`Could not create the key file ${path}: ${describeError(error)}`);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  const key = await readKey(path);
  if (key === undefined) {
    throw new SecretKeyError(`The key file ${path} went away as it was created.`);
  }
  return key;
};

export type SecretBox = {
  // What lets another account read the key, and how to close it.
  exposure: () => Promise<string | undefined>;
  // What `sealed` holds, or undefined when this System's key does not open it
  // for `purpose`, or there is no key to try.
  open: (sealed: string, purpose: string) => Promise<string | undefined>;
  // Seals `text` so that it opens only for the same `purpose`. The first use
  // creates the key.
  seal: (text: string, purpose: string) => Promise<string>;
};

// The box whose key is in the file at `path`. Each use reads the file, so a key
// that is put back or taken away counts at once.
export const secretBox = (path: string): SecretBox => ({
  exposure: async () => {
    const mode = await stat(path).then(
      (found) => found.mode,
      () => 0,
    );
    return (mode & GROUP_OR_OTHER) === 0
      ? undefined
      : `Other accounts can read the key file ${path}. Run chmod 600 ${path}.`;
  },
  open: async (sealed, purpose) => {
    const key = await readKey(path).catch(() => undefined);
    const bytes = Buffer.from(sealed.slice(VERSION.length), 'base64url');
    if (
      key === undefined ||
      !sealed.startsWith(VERSION) ||
      bytes.length < NONCE_BYTES + TAG_BYTES
    ) {
      return undefined;
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, key, bytes.subarray(0, NONCE_BYTES), {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(purpose));
      decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
      return Buffer.concat([
        decipher.update(bytes.subarray(NONCE_BYTES, -TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return undefined;
    }
  },
  seal: async (text, purpose) => {
    const key = (await readKey(path)) ?? (await createKey(path));
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(purpose));
    return `${VERSION}${Buffer.concat([
      nonce,
      cipher.update(text, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64url')}`;
  },
});
