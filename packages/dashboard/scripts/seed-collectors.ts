import {
  issueCode,
  purgeSystem,
  recordRejection,
  report,
  storeReport,
  storeToken,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { SQL } from 'bun';

// What the Collectors page has to tell apart in the sample fleet: Pairing
// codes for four new Systems and one replacing server-1's pairing, a new
// pairing whose only Report was rejected, a pairing older than the Hub's
// recording of first Reports, a System the Hub judged stale once its hold
// after an outage ended, and a laptop asleep now. Unpaired history comes from
// the main seed's build-2 and a System with a long name, and one more is purged
// with its transcripts kept.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

// The System whose name is as long as a page has to take.
const LONG_NAME = 'workstation-studio-upstairs-spare-2';
// The System whose monitoring history is purged.
const PURGED_SYSTEM = 'laptop-0';

// The Systems this seed adds beside the main seed's profiles.
export const COLLECTOR_SYSTEMS = ['pi-1', LONG_NAME, PURGED_SYSTEM] as const;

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

// The retired Systems: Sessions for the unpaired ones and the purged one, which count on
// Agents whatever becomes of the rest, and the purge itself.
export const seedRetired = async (sql: SQL, now: number, unpaired: string) => {
  const { addSession } = timeline(now);
  for (const [system, daysAgo] of [
    [LONG_NAME, 12],
    [PURGED_SYSTEM, 9],
  ] as const) {
    const at = now - daysAgo * DAY;
    const times = Array.from({ length: 40 }, (_, i) => at - i * 5 * MINUTE);
    /* oxlint-disable no-await-in-loop -- two Systems. */
    await storeToken(sql, { pairedAt: at - DAY, system, token: `seed-token-${system}` });
    await storeReport(sql, {
      onWarn: () => {},
      receivedAt: at,
      report: { ...report(system, times.toReversed()), sentAt: at },
      token: `seed-token-${system}`,
    });
    /* oxlint-enable no-await-in-loop */
  }
  for (const [system, ago] of [
    [unpaired, 2],
    [LONG_NAME, 13],
    [PURGED_SYSTEM, 10],
  ] as const) {
    for (const n of [1, 2, 3]) {
      const at = -(ago * DAY) / SECOND - n * 3600;
      // oxlint-disable-next-line no-await-in-loop -- nine Sessions.
      await addSession(sql, {
        id: `${system}-${String(n)}`,
        inputTokens: 900_000,
        outputTokens: 60_000,
        requests: [at, at + 60, at + 200],
        system,
      });
    }
  }
  await sql`
    UPDATE transcript_generations SET held = 900000000, stored_bytes = 140000000
    WHERE system IN (${unpaired}, ${LONG_NAME}, ${PURGED_SYSTEM})
  `;
  await unpair(sql, LONG_NAME, now - 11 * DAY);
  await unpair(sql, PURGED_SYSTEM, now - 8 * DAY);
  await purgeSystem(sql, { now: now - 7 * DAY, system: PURGED_SYSTEM, transcripts: false });
};
