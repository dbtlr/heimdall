import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { ConfigurationDocumentSchema } from '@heimdall/schema';
import type { ConfigurationDocument } from '@heimdall/schema';

import { describeIssue } from './config-issue.ts';
import { describeError } from './errors.ts';

// A configuration document in a file: JSON when its name ends in .json, and TOML
// otherwise, the formats hub.toml takes. An error names what is wrong and where,
// never a value from the file.

const parseText = (text: string, format: 'JSON' | 'TOML'): unknown => {
  try {
    return format === 'JSON' ? JSON.parse(text) : Bun.TOML.parse(text);
  } catch {
    throw new Error(`The configuration document is not valid ${format}.`);
  }
};

export const readDocument = async (path: string): Promise<ConfigurationDocument> => {
  const text = await readFile(path, 'utf8').catch((error: unknown) => {
    throw new Error(`Could not read the configuration document: ${describeError(error)}`);
  });
  const value = parseText(text, extname(path).toLowerCase() === '.json' ? 'JSON' : 'TOML');
  const parsed = ConfigurationDocumentSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  const problems = parsed.error.issues.map((issue) => {
    if (issue.code === 'custom') {
      return issue.message;
    }
    // An unknown key in the delivery section can be a secret put in the wrong
    // place, so only its table is named.
    return issue.code === 'unrecognized_keys' && issue.path.includes('delivery')
      ? `document.${issue.path.join('.')}: ${issue.message}`
      : describeIssue('document', issue, ({ message }) => message);
  });
  throw new Error(`The configuration document is not valid. ${problems.join('; ')}`);
};
