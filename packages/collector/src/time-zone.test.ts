import { expect, test } from 'bun:test';

import { systemTimeZone, zoneOfLocaltimeLink } from './time-zone.ts';

test('zoneOfLocaltimeLink extracts valid IANA zone names and rejects invalid targets', () => {
  for (const [target, zone] of [
    ['/usr/share/zoneinfo/Europe/Paris', 'Europe/Paris'],
    ['/var/db/timezone/tz/2025b.1.0/zoneinfo/Asia/Tokyo', 'Asia/Tokyo'],
    ['/usr/share/zoneinfo/posix/Europe/Paris', 'Europe/Paris'],
    ['/usr/share/zoneinfo/right/Europe/Paris', 'Europe/Paris'],
    ['/usr/share/zoneinfo/zoneinfo/Europe/Paris', 'Europe/Paris'],
  ] as const) {
    expect(zoneOfLocaltimeLink(target)).toBe(zone);
  }
  for (const target of [
    '',
    '/usr/share/zoneinfo/',
    '/usr/share/zoneinfo/posix/',
    '/usr/share/zoneinfo/Not A Zone',
  ]) {
    expect(zoneOfLocaltimeLink(target)).toBeUndefined();
  }
});

test('systemTimeZone reads /etc/localtime dynamically, ignores TZ, and returns undefined when unreadable', () => {
  let target = '/usr/share/zoneinfo/Europe/Paris';
  const zone = () => systemTimeZone((path) => (path === '/etc/localtime' ? target : ''));
  expect(zone()).toBe('Europe/Paris');
  target = '/usr/share/zoneinfo/Asia/Kolkata';
  expect(zone()).toBe('Asia/Kolkata');

  expect(
    systemTimeZone(() => {
      throw new Error('ENOENT');
    }),
  ).toBeUndefined();

  const before = process.env.TZ;
  process.env.TZ = 'garbage';
  try {
    expect(systemTimeZone(() => '/usr/share/zoneinfo/Europe/Paris')).toBe('Europe/Paris');
  } finally {
    if (before === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = before;
    }
  }
});
