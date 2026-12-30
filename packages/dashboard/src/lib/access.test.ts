import { expect, test } from 'bun:test';

import type { AccessChange } from '../server/access-types.ts';
import {
  accessTitle,
  changeWords,
  cursorText,
  formatSince,
  lastUsed,
  lastUsedText,
  readCursor,
  grantsNotice,
  replacedNote,
  revokedNotice,
  suggestedName,
  toggledDraft,
  unsavedDraft,
} from './access.ts';

const NOW = Date.UTC(2026, 11, 22, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const change = (over: Partial<AccessChange>): AccessChange => ({
  actor: { id: '1', kind: 'device', name: 'iPhone' },
  at: NOW,
  count: 1,
  detail: null,
  id: '1',
  lastAt: NOW,
  operation: 'issue_approval_code',
  outcome: 'applied',
  reason: null,
  target: { id: '7', kind: 'pairing', name: 'server-1' },
  ...over,
});

const code = { expiresAt: '2026-12-22T12:10:00.000Z', id: '3' };
const until = '2026-12-22T14:00:00.000Z';
const codeFor = (system: string) => ({ ...code, system });

test.each([
  ['issue_approval_code', null, 'Approval code issued'],
  ['withdraw_approval_code', null, 'Approval code withdrawn'],
  ['revoke_device', null, 'Device server-1 revoked'],
  ['rename_device', { previousName: 'Phone' }, 'Device Phone renamed to server-1'],
  ['create_client', null, 'Client server-1 added'],
  ['replace_client_token', null, 'Token of client server-1 replaced'],
  [
    'replace_client_token',
    { pairingCodes: [codeFor('laptop-1')] },
    'Token of client server-1 replaced, which withdrew its Pairing code for laptop-1',
  ],
  ['revoke_client', null, 'Client server-1 revoked'],
  ['revoke_client', { pairingCodes: [] }, 'Client server-1 revoked'],
  [
    'revoke_client',
    { pairingCodes: [codeFor('laptop-1')] },
    'Client server-1 revoked, which withdrew its Pairing code for laptop-1',
  ],
  [
    'revoke_device',
    { pairingCodes: [codeFor('laptop-1'), codeFor('nas-1')] },
    'Device server-1 revoked, which withdrew its Pairing codes for laptop-1 and nas-1',
  ],
  [
    'set_client_grants',
    { added: ['silence', 'delivery_test'], removed: ['unpair'] },
    'Client server-1 may now silence Systems and test alert delivery, and may no longer unpair Systems',
  ],
  [
    'set_client_grants',
    { added: [], removed: ['unpair'] },
    'Client server-1 may no longer unpair Systems',
  ],
  [
    'set_client_grants',
    { added: [], pairingCodes: [codeFor('laptop-1')], removed: ['pairing_codes'] },
    'Client server-1 may no longer issue and withdraw Pairing codes, which withdrew its Pairing code for laptop-1',
  ],
  ['set_silence', { replaced: null, until }, 'server-1 silenced for 2 h'],
  [
    'set_silence',
    { replaced: { id: '2', until }, until },
    'server-1 silenced for 2 h, replacing its earlier silence',
  ],
  ['clear_silence', { until }, 'Silence on server-1 cleared'],
  ['test_delivery', null, 'Delivery test sent'],
  ['issue_pairing_code', { replaced: null }, 'Pairing code issued for server-1'],
  [
    'issue_pairing_code',
    { replaced: code },
    'Pairing code issued for server-1, replacing the one waiting',
  ],
  ['withdraw_pairing_code', null, 'Pairing code withdrawn for server-1'],
  ['unpair_system', { pairingCode: null, silence: null }, 'server-1 unpaired'],
  [
    'unpair_system',
    { pairingCode: code, silence: { id: '1', until } },
    'server-1 unpaired, which ended its silence and waiting Pairing code',
  ],
  [
    'change_condition_limits',
    { edits: [{ field: 'disk.alert', previous: 90, system: null, value: 92 }], version: 2 },
    '1 Condition limit changed',
  ],
  [
    'release_setting',
    { field: 'disk.alert', manager: 'fleet-1', system: null, version: 3 },
    'disk.alert for the fleet released from fleet-1',
  ],
  [
    'change_delivery_settings',
    { edits: [{ field: 'on', previous: true, system: null, value: false }], version: 2 },
    'Alert delivery turned off',
  ],
  [
    'change_delivery_settings',
    {
      edits: [
        { field: 'channel.server', previous: null, system: null, value: 'https://ntfy.example' },
        { field: 'channel.topic', previous: null, system: null, value: 'set' },
        { field: 'on', previous: null, system: null, value: true },
      ],
      version: 2,
    },
    'Alert delivery turned on, with a new ntfy server and topic',
  ],
  [
    'change_delivery_settings',
    { edits: [{ field: 'channel.token', previous: 'set', system: null, value: null }], version: 2 },
    'Alert delivery changed: access token',
  ],
  [
    'change_prices',
    { edits: [{ field: 'source', previous: null, system: null, value: 'off' }], version: 2 },
    'The price source changed',
  ],
  [
    'change_prices',
    { edits: [{ field: 'override.gpt-5@2026-10-01', previous: null, system: null, value: {} }] },
    'The gpt-5 price override from 1 Oct 2026 for all prompts added',
  ],
  [
    'change_prices',
    { edits: [{ field: 'override.gpt-5@2026-10-01', previous: {}, system: null, value: null }] },
    'The gpt-5 price override from 1 Oct 2026 for all prompts removed',
  ],
  [
    'change_prices',
    { edits: [{ field: 'source' }, { field: 'override.gpt-5@2026-10-01' }] },
    '2 price settings changed',
  ],
  [
    'change_retention',
    { edits: [{ field: 'rawVitalsDays', previous: null, system: null, value: 7 }], version: 2 },
    'Raw Vitals window shortened from 14 to 7 days',
  ],
  [
    'change_retention',
    {
      edits: [
        { field: 'rawVitalsDays', previous: 7, system: null, value: 30 },
        { field: 'rollupDays', previous: 1000, system: null, value: null },
      ],
      version: 2,
    },
    'Raw Vitals window lengthened from 7 to 30 days and five-minute rollups window shortened from 1,000 to 365 days',
  ],
  [
    'release_setting',
    { field: 'rawVitalsDays', manager: 'fleet-1', system: null, version: 3 },
    'Raw Vitals window released from fleet-1',
  ],
  [
    'release_setting',
    { field: 'channel', manager: 'fleet-1', system: null, version: 3 },
    'Delivery channel released from fleet-1',
  ],
  [
    'release_setting',
    { field: 'override.gpt-5@2026-10-01', manager: 'fleet-1', system: null, version: 3 },
    'The gpt-5 price override from 1 Oct 2026 for all prompts released from fleet-1',
  ],
  [
    'set_client_grants',
    { added: ['shorten_retention', 'purge_monitoring', 'purge_transcripts'], removed: [] },
    'Client server-1 may now shorten retention windows, purge monitoring history, and purge transcripts',
  ],
  [
    'apply_configuration_document',
    {
      areas: {
        conditions: { edits: [{ field: 'disk.alert', previous: 90, system: null, value: 92 }] },
        retention: {
          edits: [
            { field: 'rawVitalsDays', previous: null, system: null, value: 7 },
            { field: 'rollupDays', previous: null, system: null, value: 730 },
          ],
        },
      },
    },
    'Configuration document of server-1 applied, with the raw Vitals window shortened from 14 to 7 days',
  ],
  ['purge_system', { scope: ['monitoring'] }, 'Monitoring history of server-1 purged'],
  ['purge_system', { scope: ['transcripts'] }, 'Transcripts of server-1 purged'],
  [
    'purge_system',
    { scope: ['monitoring', 'transcripts'] },
    'Monitoring history and transcripts of server-1 purged',
  ],
  ['paint_system', null, 'paint system: server-1'],
] as const)('%s with %j reads "%s"', (operation, detail, text) => {
  expect(changeWords(change({ detail: detail as AccessChange['detail'], operation }))).toEqual({
    by: 'by iPhone',
    reason: undefined,
    text,
  });
});

test('an approval names who issued its code, and the CLI is the Hub command line', () => {
  const approval = (name: string | null) =>
    changeWords(change({ detail: { issuedBy: { id: null, name } }, operation: 'approve_device' }));
  expect(approval('Desk Firefox')).toMatchObject({
    by: 'with a code from Desk Firefox',
    text: 'Device server-1 approved',
  });
  expect(approval(null).by).toBe('with a code from the Hub command line');
  const cli = change({ actor: { id: null, kind: 'cli', name: null } });
  expect(changeWords(cli).by).toBe('by the Hub command line');
});

const refused = (count: number, operation = 'unpair_system') =>
  changeWords(change({ count, operation, outcome: 'refused', reason: 'No.', target: null }));
const tested = (outcome: 'failed' | 'unknown') =>
  changeWords(change({ operation: 'test_delivery', outcome, reason: 'ntfy answered 403.' }));

test('a refusal says what was tried and how often, and a test that did not go through says why', () => {
  expect(refused(1).text).toBe('Not allowed to unpair a System, tried once that day');
  expect(refused(12)).toEqual({
    by: 'by iPhone',
    reason: undefined,
    text: 'Not allowed to unpair a System, tried 12 times that day',
  });
  expect(refused(1, 'change_prices').text).toBe(
    'Not allowed to change prices, tried once that day',
  );
  expect(refused(2, 'paint_system').text).toBe(
    'Not allowed to paint system, tried 2 times that day',
  );
  expect(tested('failed')).toMatchObject({
    reason: 'ntfy answered 403.',
    text: 'Delivery test not sent',
  });
  expect(tested('unknown').text).toBe('Delivery test may have been sent');
});

const purge = (outcome: 'failed' | 'unknown', reason: string) =>
  changeWords(
    change({ detail: { scope: ['monitoring'] }, operation: 'purge_system', outcome, reason }),
  );

test('a purge that runs, failed, or was not allowed says so', () => {
  expect(purge('unknown', 'It has not finished.')).toMatchObject({
    reason: 'It has not finished.',
    text: 'Monitoring history of server-1 being purged',
  });
  expect(purge('failed', 'Nothing was deleted.')).toMatchObject({
    reason: 'Nothing was deleted.',
    text: 'Monitoring history of server-1 not purged',
  });
  expect(refused(2, 'purge_system').text).toBe(
    'Not allowed to purge a System, tried 2 times that day',
  );
});

test('a change refused for what it would leave says why', () => {
  const invalid = change({
    detail: { edits: [], problems: [] },
    operation: 'change_condition_limits',
    outcome: 'refused',
    reason: 'disk.alert for server-2 must be above disk.warning.',
    target: null,
  });
  expect(changeWords(invalid)).toMatchObject({
    reason: 'disk.alert for server-2 must be above disk.warning.',
    text: 'Could not change Condition limits, tried once that day',
  });
});

test('a last use within the hour the Hub stores by says only that', () => {
  expect(
    [undefined, NOW, NOW - 59 * MINUTE, NOW - HOUR, NOW - 50 * HOUR].map((at) => [
      lastUsed(at, NOW),
      lastUsedText(at, NOW),
    ]),
  ).toEqual([
    ['Never', 'Never used'],
    ['In the last hour', 'Used in the last hour'],
    ['In the last hour', 'Used in the last hour'],
    ['1 h ago', 'Used 1 h ago'],
    ['2 d ago', 'Used 2 d ago'],
  ]);
});

test('a date from another year says so', () => {
  expect(
    [NOW, Date.UTC(2026, 10, 3, 17, 2), Date.UTC(2025, 10, 3)].map((at) =>
      formatSince(at, NOW, 'UTC'),
    ),
  ).toEqual(['Today 12:00', '3 Nov 17:02', '3 Nov 2025']);
});

test('a page of changes survives the address, and anything else is the first page', () => {
  const cursor = { id: '12', lastAt: NOW };
  expect(readCursor(cursorText(cursor))).toEqual(cursor);
  for (const text of [undefined, '', '12', 'x-1', '1-0', '1-x', 5]) {
    expect(readCursor(text)).toBeUndefined();
  }
});

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0';
test.each([
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1',
    5,
    'iPhone',
  ],
  [`${MAC} Safari/605.1.15`, 0, 'Safari on Mac'],
  [`${MAC} Safari/605.1.15`, 5, 'iPad'],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 0, 'Firefox on Linux'],
  ['Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0', 0, 'Edge on Windows'],
  ['Mozilla/5.0 (Linux; Android 15; Pixel) Chrome/140.0 Mobile Safari/537.36', 5, 'Android phone'],
  ['curl/8', 0, 'Browser'],
])('%s suggests a name a person knows', (userAgent, touchPoints, name) => {
  expect(suggestedName({ isInstalled: false, touchPoints, userAgent })).toBe(name);
  expect(suggestedName({ isInstalled: true, touchPoints, userAgent })).toBe(`${name} app`);
});

test('a draft holds only the grants a person changed, and drops one the Hub already holds', () => {
  const draft = toggledDraft(['unpair'], {}, 'silence');
  expect(draft).toEqual({ silence: true });
  expect(toggledDraft(['unpair'], draft, 'silence')).toEqual({});
  // Another device made the same change meanwhile.
  expect(unsavedDraft(['silence'], draft)).toEqual({});
});

const withdrew = (...systems: string[]) =>
  revokedNotice('iPhone', { detail: { pairingCodes: systems.map(codeFor) } });

test('a revocation says which Pairing codes it withdrew, and that a Hub which records none left them working', () => {
  expect(withdrew()).toEqual({ kind: 'done', text: 'iPhone revoked.' });
  expect(withdrew('laptop-1')).toEqual({
    kind: 'done',
    text: 'iPhone revoked. Its Pairing code for laptop-1 is withdrawn.',
  });
  expect(withdrew('laptop-1', 'nas-1').text).toBe(
    'iPhone revoked. Its Pairing codes for laptop-1 and nas-1 are withdrawn.',
  );
  expect(revokedNotice('iPhone', { detail: null })).toEqual({
    detail:
      'This Hub version did not withdraw the Pairing codes iPhone issued. One that waits still works until it expires or is withdrawn under Collectors. Upgrade the Hub.',
    kind: 'done',
    text: 'iPhone revoked.',
  });
  // Somebody else revoked it first, so this answer knows nothing of its codes.
  expect(revokedNotice('iPhone', null)).toEqual({ kind: 'done', text: 'iPhone revoked.' });
});

const LEFT_WAITING =
  'This Hub version did not withdraw the Pairing codes agent issued. One that waits still works until it expires or is withdrawn under Collectors. Upgrade the Hub.';

test('a new token says which Pairing codes ended with the old one, and that an older Hub left them working', () => {
  expect(replacedNote('agent', { detail: { pairingCodes: [] } })).toBeUndefined();
  expect(replacedNote('agent', { detail: { pairingCodes: [codeFor('laptop-1')] } })).toBe(
    'Its Pairing code for laptop-1 is withdrawn.',
  );
  expect(replacedNote('agent', { detail: null })).toBe(LEFT_WAITING);
});

test('saved grants speak of Pairing codes only when the client lost the grant to issue them', () => {
  const saved = { kind: 'done', text: 'Grants of agent saved.' } as const;
  const lost = { added: [], removed: ['pairing_codes'] };
  expect(grantsNotice('agent', { detail: { added: [], removed: ['unpair'] } })).toEqual(saved);
  expect(grantsNotice('agent', null)).toEqual(saved);
  expect(grantsNotice('agent', { detail: { ...lost, pairingCodes: [] } })).toEqual(saved);
  expect(
    grantsNotice('agent', { detail: { ...lost, pairingCodes: [codeFor('laptop-1')] } }),
  ).toEqual({
    kind: 'done',
    text: 'Grants of agent saved. Its Pairing code for laptop-1 is withdrawn.',
  });
  expect(grantsNotice('agent', { detail: lost })).toEqual({ ...saved, detail: LEFT_WAITING });
});

test('a device’s and a client’s page are titled by name, under Access', () => {
  const read = {
    clients: [{ id: '3', name: 'deploy-bot' }],
    devices: [{ id: '3', name: 'iPhone' }],
  };

  expect(accessTitle(read, {})).toBe('Access');
  expect(accessTitle(read, { deviceId: '3' })).toBe('iPhone · Access');
  expect(accessTitle(read, { clientId: '3' })).toBe('deploy-bot · Access');
  expect(accessTitle(read, { clientId: '9' })).toBe('Client not found · Access');
  // A Hub too old for Access has nothing to look in.
  expect(accessTitle(undefined, { deviceId: '3' })).toBe('Access');
});
