import { expect, test } from 'bun:test';
import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { tempHome } from '@heimdall/service/testing';

import { EnteredSecret, secretBox, SecretKeyError, secretKeyPath } from './secret-box.ts';
import { failure } from './testing/hub.ts';

const SECRET = 'tk_s3cret';
const mode = async (path: string) => (await stat(path)).mode & 0o777;

test('the first secret creates a key that only its owner can read, and every value is sealed apart', async () => {
  await using home = await tempHome();
  const path = secretKeyPath(home.path);
  const box = secretBox(path);
  expect(await box.open('v1.AAAA', 'token')).toBeUndefined();
  expect(await Bun.file(path).exists()).toBe(false);

  const [one, two] = [await box.seal(SECRET, 'token'), await box.seal(SECRET, 'token')];

  expect(await mode(path)).toBe(0o600);
  expect(await mode(dirname(path))).toBe(0o700);
  expect(await readdir(dirname(path))).toEqual(['hub-secrets.key']);
  expect(one).not.toBe(two);
  expect(await secretBox(path).open(one, 'token')).toBe(SECRET);
});

test('a value opens only with its own key, for its own purpose, and unaltered', async () => {
  await using home = await tempHome();
  await using other = await tempHome();
  const box = secretBox(secretKeyPath(home.path));
  const sealed = await box.seal(SECRET, 'token for https://a.example/');
  const elsewhere = secretBox(secretKeyPath(other.path));
  await elsewhere.seal('x', 'token');

  expect(await box.open(sealed, 'token for https://b.example/')).toBeUndefined();
  expect(await elsewhere.open(sealed, 'token for https://a.example/')).toBeUndefined();
  const flipped = `${sealed.slice(0, -2)}${sealed.endsWith('AA') ? 'BB' : 'AA'}`;
  expect(await box.open(flipped, 'token for https://a.example/')).toBeUndefined();
  expect(await box.open('', 'token for https://a.example/')).toBeUndefined();
});

test('two first uses at once agree on one key', async () => {
  await using home = await tempHome();
  const path = secretKeyPath(home.path);
  const sealed = await Promise.all(
    Array.from({ length: 5 }, () => secretBox(path).seal(SECRET, 'token')),
  );
  const opened = await Promise.all(sealed.map((each) => secretBox(path).open(each, 'token')));
  expect(new Set(opened)).toEqual(new Set([SECRET]));
});

test('a key file that is not a key is left alone, and the refusal says nothing of what it holds', async () => {
  await using home = await tempHome();
  const path = secretKeyPath(home.path);
  await secretBox(path).seal(SECRET, 'token');
  await writeFile(path, 'not a key');
  const error = await failure(secretBox(path).seal(SECRET, 'token'));
  expect(error).toBeInstanceOf(SecretKeyError);
  expect(String(error)).toContain(path);
  expect(String(error)).not.toContain('not a key');
  expect(await readFile(path, 'utf8')).toBe('not a key');
});

test('a key that others can read is reported with how to close it', async () => {
  await using home = await tempHome();
  const path = secretKeyPath(home.path);
  const box = secretBox(path);
  expect(await box.exposure()).toBeUndefined();
  await box.seal(SECRET, 'token');
  expect(await box.exposure()).toBeUndefined();
  await chmod(path, 0o644);
  expect(await box.exposure()).toContain(`chmod 600 ${path}`);
});

test('an entered secret never shows itself by accident', () => {
  const entered = new EnteredSecret(SECRET);
  expect(JSON.stringify({ value: entered })).not.toContain(SECRET);
  expect(Bun.inspect(entered)).not.toContain(SECRET);
  expect(String(entered)).not.toContain(SECRET);
  expect(entered.reveal()).toBe(SECRET);
});

test('the key is kept beside the Hub’s log', () => {
  expect(secretKeyPath('/home/someone')).toBe(
    join('/home/someone', '.local/state/heimdall/hub-secrets.key'),
  );
});
