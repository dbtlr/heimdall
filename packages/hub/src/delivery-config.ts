import { isAbsolute } from 'node:path';

import { DELIVERY_SECRETS, isTopic, readAddress } from '@heimdall/schema';
import type { DeliverySecret } from '@heimdall/schema';
import { z } from 'zod';

import { describeIssue } from './config-issue.ts';

// What startup configuration says of delivery: the `[delivery]` section, which is
// imported once, and `[delivery_secrets]`, which names files on this System and
// is read at every start.

const httpUrl = z
  .url({ protocol: /^https?$/ })
  // A base address resolves links below its path only when the path ends in a slash.
  .transform((value) => {
    const url = new URL(value);
    if (!url.pathname.endsWith('/')) {
      url.pathname = `${url.pathname}/`;
    }
    return url;
  });

const section = z.strictObject({
  dashboard: httpUrl,
  token: z.string().min(1).optional(),
  topic: z.string().refine(isTopic),
  // A query can hold a credential, and nothing else in one reaches ntfy.
  url: httpUrl.refine(({ search }) => search === ''),
});

// A channel the Hub can send through: the ntfy server, its topic, and an optional
// access token.
export type DeliveryChannel = Pick<z.infer<typeof section>, 'token' | 'topic' | 'url'>;

// What one setting should hold, given what is wrong with it; config-issue.ts
// names the key, never the value.
const expectation = (issue: z.core.$ZodIssue): string | undefined => {
  switch (issue.path[0]) {
    case 'dashboard': {
      return 'expected an http or https address';
    }
    case 'url': {
      return 'expected an http or https address without a query';
    }
    case 'topic': {
      return 'expected 1 to 64 letters, digits, hyphens, or underscores';
    }
    case 'token': {
      return 'expected a non-empty string';
    }
    default: {
      return undefined;
    }
  }
};

// The `[delivery]` section, or undefined when there is none, which imports
// delivery as not set up. An invalid section throws an error that names the setting
// and never its value, since the topic or the token may be the secret.
export const parseDeliverySection = (value: unknown): z.infer<typeof section> | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const parsed = section.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues.map((issue) => describeIssue('delivery', issue, expectation)).join('; '),
    );
  }
  return parsed.data;
};

const path = z.string().refine((value) => isAbsolute(value));
const localSection = z.strictObject({
  // The files' secrets go to this server alone, whatever server a change names.
  server: z.string().transform((value, context) => {
    const address = readAddress(value);
    if (address === undefined) {
      context.addIssue({ code: 'custom' });
      return z.NEVER;
    }
    return address;
  }),
  token_file: path.optional(),
  topic_file: path.optional(),
});

// The files on this System that hold a delivery secret, and the one ntfy server
// they are for.
export type LocalSecrets = {
  files: Partial<Record<DeliverySecret, string>>;
  server: string;
};

const localExpectation = ({ path: [key] }: z.core.$ZodIssue): string =>
  key === 'server'
    ? 'expected the http or https address of the ntfy server that the files are for'
    : 'expected an absolute path';

// The `[delivery_secrets]` section, or undefined without one. An error names the
// key and never its value, since a secret may have been put where its path goes.
export const parseLocalSecrets = (value: unknown): LocalSecrets | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const parsed = localSection.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues
        .map((issue) => describeIssue('delivery_secrets', issue, localExpectation))
        .join('; '),
    );
  }
  const { data } = parsed;
  return {
    files: Object.fromEntries(
      DELIVERY_SECRETS.flatMap((secret) => {
        const file = data[`${secret}_file`];
        return file === undefined ? [] : [[secret, file]];
      }),
    ),
    server: data.server,
  };
};
