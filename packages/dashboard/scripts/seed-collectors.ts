import { issueCode, recordRejection, storeToken, timeline } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

// What the Collectors page has to tell apart in the sample fleet: Pairing
// codes for four new Systems and one replacing server-1's pairing, a new
// pairing whose only Report was rejected, a pairing older than the Hub's
// recording of first Reports, a System the Hub judged stale once its hold
// after an outage ended, and a laptop asleep now. Unpaired history comes from
// the main seed's build-2.

const SECOND = 1000;
const MINUTE = 60 * SECOND;

// The Systems this seed adds beside the main seed's profiles.
export const COLLECTOR_SYSTEMS = ['pi-1'] as const;

// The seeded laptop that has been asleep for hours.
export const SLEEPING_SYSTEM = 'laptop-3';

// The seeded System that goes quiet before an outage of the Hub and is
// judged stale after it.
export const STALE_SYSTEM = 'build-1';
// How long ago it last reported.
export const STALE_SINCE_MS = 45 * MINUTE;

const utcMinute = (ms: number) =>
  `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export const seedCollectors = async (sql: SQL, now: number) => {
  for (const [system, minutesAgo] of [
    ['nas-1', 1],
    ['server-1', 2],
    ['laptop-2', 4],
    ['server-3', 6],
    ['media-2', 8],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- five codes.
    await issueCode(sql, { now: now - minutesAgo * MINUTE, system });
  }
  await storeToken(sql, { pairedAt: now - 12 * MINUTE, system: 'pi-1', token: 'seed-token-pi-1' });
  await recordRejection(sql, {
    reason: 'Unsupported schemaVersion 9: this Hub reads Reports up to version 8.',
    receivedAt: now - 2 * MINUTE,
    system: 'pi-1',
  });
  await sql`
    UPDATE paired_systems SET first_report_at = NULL, first_report_unknown = true
    WHERE system = 'workstation-1'
  `;
  // The Hub was down until 35 minutes ago and held stale judgment for its
  // 10-minute grace, then raised the Condition.
  await sql`
    UPDATE hub_listening SET listening_since = ${new Date(now - 35 * MINUTE)}, heard_at = ${new Date(now)}
  `;
  await timeline(now).addCondition(sql, {
    kind: 'system_stale',
    raisedAt: -(25 * MINUTE) / SECOND,
    reason: `Not heard from since ${utcMinute(now - STALE_SINCE_MS)}, more than 10 minutes ago.`,
    system: STALE_SYSTEM,
  });
};
