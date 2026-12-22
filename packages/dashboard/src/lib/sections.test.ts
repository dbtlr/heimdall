import { expect, test } from 'bun:test';

import { phoneTabOf, sectionOf, SECTIONS } from './sections.ts';

test('desktop navigation is Fleet, Services, Jobs, Agents, Maintenance and Activity, with no Home or Systems', () => {
  expect(SECTIONS.map(({ label }) => label)).toEqual([
    'Fleet',
    'Services',
    'Jobs',
    'Agents',
    'Maintenance',
    'Activity',
  ]);
});

test('a System and its Conditions belong to Fleet on desktop and to Home on a phone', () => {
  for (const path of ['/', '/systems', '/systems/server-1', '/systems/server-1/conditions/7']) {
    expect(sectionOf(path)).toBe('fleet');
    expect(phoneTabOf(path)).toBe('home');
  }
});

test('Jobs is its own desktop section and lives under More on a phone', () => {
  expect(sectionOf('/jobs')).toBe('jobs');
  expect(phoneTabOf('/jobs')).toBe('more');
  expect(sectionOf('/services')).toBe('services');
  expect(sectionOf('/systems/server-1/services/api')).toBe('services');
  expect(phoneTabOf('/systems/server-1/services/api')).toBe('services');
  expect(phoneTabOf('/maintenance')).toBe('more');
});

test('the phone marks More on each page that desktop More holds', () => {
  for (const path of [
    '/hub',
    '/hub/',
    '/hub/settings',
    '/hub/settings/limits',
    '/access',
    '/access/approve',
    '/access/devices/12',
    '/collectors',
    '/doctor',
    '/more',
  ]) {
    expect(sectionOf(path)).toBeUndefined();
    expect(phoneTabOf(path)).toBe('more');
  }
});
