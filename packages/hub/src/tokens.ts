import { createHash } from 'node:crypto';

import type { SQL } from 'bun';

const TOKEN_BYTES = 32;

// A secret's SHA-256 digest: what the Hub keeps of each token and Pairing code.
export const digest = (secret: string) => createHash('sha256').update(secret).digest();

// A new ingest token: 32 random bytes, base64url without padding.
export const newToken = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))).toString('base64url');

// Makes `token` the one token of `system`, replacing any it held, as of
// `pairedAt` (epoch milliseconds). The pairing starts over: it waits for its
// own first accepted Report, under its own id. `code` is the id of the Pairing code it came from.
export const storeToken = async (
  sql: SQL,
  {
    code,
    pairedAt,
    system,
    token,
  }: { code?: string; pairedAt: number; system: string; token: string },
): Promise<void> => {
  await sql`
    INSERT INTO paired_systems (system, token_hash, paired_at, pairing_code)
    VALUES (${system}, ${digest(token)}, ${new Date(pairedAt)}, ${code ?? null}::bigint)
    ON CONFLICT (system) DO UPDATE SET
      id = DEFAULT,
      token_hash = excluded.token_hash,
      paired_at = excluded.paired_at,
      pairing_code = excluded.pairing_code,
      first_report_at = NULL,
      first_report_unknown = false
  `;
};

// The paired System a bearer token belongs to, or undefined for a token no
// System holds. The lookup is by digest, so it learns nothing from the
// token's characters.
export const systemForToken = async (sql: SQL, token: string): Promise<string | undefined> => {
  const rows: { system: string }[] = await sql`
    SELECT system FROM paired_systems WHERE token_hash = ${digest(token)}
  `;
  return rows[0]?.system;
};

// When `system` was paired, in epoch milliseconds, or undefined while it holds
// no token. A System is paired exactly while it has a row in `paired_systems`;
// every reader of "is this System paired" goes through here or `pairedSystems`.
export const whenPaired = async (sql: SQL, system: string): Promise<number | undefined> => {
  const [row]: { paired_at: Date }[] = await sql`
    SELECT paired_at FROM paired_systems WHERE system = ${system}
  `;
  return row?.paired_at.getTime();
};

// The names of every paired System.
export const pairedSystems = async (sql: SQL): Promise<Set<string>> => {
  const rows: { system: string }[] = await sql`SELECT system FROM paired_systems`;
  return new Set(rows.map((row) => row.system));
};

// How many Systems hold a token.
export const pairedSystemCount = async (sql: SQL): Promise<number> => {
  const [row]: { n: number }[] = await sql`SELECT count(*)::int AS n FROM paired_systems`;
  return row?.n ?? 0;
};
