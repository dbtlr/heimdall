import { afterEach, expect, test } from 'bun:test';

import { useLocation } from '@tanstack/react-router';
import { fireEvent } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { useSyncExternalStore } from 'react';

import { limitTasks } from '../lib/limit-task.ts';
import {
  DESK,
  FLEET_ALERT,
  pageOf,
  PHONE,
  PROVISIONER,
  SERVER_WARNING,
} from '../lib/limit-testing.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import { HubSettingsContent } from './hub-settings.tsx';
import { approvedAs, control, fill, reader, record, refusal, showRouted } from './routed-dom.tsx';
import type { Answer } from './routed-dom.tsx';
import { settle, useDocument } from './ui/test-dom.ts';

useDocument();
afterEach(() => limitTasks.clear());

const START = pageOf([FLEET_ALERT, SERVER_WARNING]);
const approved = approvedAs('Office desktop', DESK.id);

// The limits page at `path`, over a Hub that answers with `answer`. `read` is the
// page as it is read next.
const open = async (
  first: HubSettingsPage,
  {
    answer = () => refusal(500, 'unavailable'),
    path = '/hub/settings/limits?item=disk',
    self = approved,
  }: {
    answer?: Answer;
    path?: string;
    self?: () => Response;
  } = {},
) => {
  let page = first;
  const hub = { self };
  const listeners = new Set<() => void>();
  function Page() {
    const shown = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => page,
    );
    const { item } = useLocation().search as { item?: string };
    return <HubSettingsContent item={item} page={shown} section="limits" />;
  }
  const routed = await showRouted(<Page />, {
    answer: (asked) => (asked.path === '/self' ? hub.self() : answer(asked)),
    everywhere: true,
    paths: [path],
  });
  return {
    ...routed,
    hub,
    read: async (next: HubSettingsPage) => {
      page = next;
      for (const listener of listeners) {
        listener();
      }
      await settle();
    },
    user: userEvent.setup({ document }),
  };
};

const words = (from: Element | null | undefined = document.body) =>
  (from?.textContent ?? '').replaceAll(/\s+/gu, ' ');
const inspector = () => document.querySelector('h2[tabindex="-1"]')!.closest('section')!;
const row = (kind: string) => document.querySelector(`#limit-${kind}`)?.closest('li');
const field = (key: string) => {
  const found = document.querySelector<HTMLInputElement>(`[data-limit="${key}"]`);
  if (found === null) {
    throw new Error(`No field for ${key}.`);
  }
  return found;
};
// What describes a field: its fact and what is wrong with it.
const under = (key: string) => words(field(key).closest('[data-slot="field"]'));
const press = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(control(name));
  await settle();
};

const stored = (version: number, isActive = true) =>
  Response.json({
    change: record('change_condition_limits'),
    conditionLimits: { active: isActive, problem: null, version },
  });

const CONFLICT = {
  code: 'invalid_settings',
  error: 'disk.alert for server-2 must be above disk.warning by more than the recovery margin.',
  problems: [
    {
      gap: 4,
      inclusive: false,
      kind: 'gap',
      lower: { field: 'disk.warning', value: 84 },
      margin: 5,
      system: 'server-2',
      upper: { field: 'disk.alert', value: 88 },
    },
  ],
};

test('a browser that is not approved sees values, origins and locks, and no control', async () => {
  await open(
    pageOf([
      FLEET_ALERT,
      { field: 'disk.note', manager: 'provisioner', setBy: PROVISIONER, value: 65 },
    ]),
    { self: reader },
  );
  expect(words(inspector())).toContain('Note managed by provisioner');
  expect(words(inspector())).toContain('Alert set by Office desktop');
  expect(inspector().querySelectorAll('button, input')).toHaveLength(0);
});

test('a changed fleet alert reads as pending while the Hub has not recorded it, then as active with its new origin', async () => {
  const changed = [{ ...FLEET_ALERT, value: 94 }, SERVER_WARNING];
  const p = await open(START, { answer: () => stored(4, false) });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  expect(under(' disk.alert')).toContain('active: 92%');
  expect(words(row('disk'))).toContain('1 change not applied');

  await press(p.user, 'Apply disk limits');
  expect(p.asked).toEqual([
    {
      body: { edits: [{ field: 'disk.alert', system: null, value: 94 }], version: 3 },
      method: 'PUT',
      path: '/condition-limits',
    },
  ]);
  await p.read(pageOf([FLEET_ALERT, SERVER_WARNING], { stored: changed, version: 4 }));
  expect(words(inspector())).toContain('The Hub has not confirmed this change.');
  expect(words(inspector())).toContain('judges by the active value, 92%');
  expect(words(inspector())).not.toContain('Active since');

  await p.read(pageOf(changed, { version: 4 }));
  expect(words(inspector())).not.toContain('Pending');
  expect(words(inspector())).toContain('Fleet disk alert is 94%.');
  expect(words(row('disk'))).toContain('alert 94%');
  expect(words(row('disk'))).not.toContain('not applied');
});

test('an 88% alert shows its conflict with server-2 before it is sent, is refused by name, and applies with the corrected warning as one change', async () => {
  let isCorrected = false;
  const p = await open(START, {
    answer: () => (isCorrected ? stored(4) : Response.json(CONFLICT, { status: 400 })),
  });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '88');
  expect(words(inspector())).toContain('4 points apart, needs more than 5');
  expect(words(inspector())).toContain(
    '3 Systems inherit every limit, 1 more would inherit alert 88%',
  );
  expect(under('server-2 disk.alert')).toContain('Would inherit 88% · active 92%');
  expect(field('server-2 disk.warning').getAttribute('aria-invalid')).not.toBe('true');

  await press(p.user, 'Apply disk limits');
  expect(words(inspector())).toContain(
    'Not applied. On server-2, alert 88% is only 4 points above its own warning of 84%.',
  );
  expect(under(' disk.alert')).toContain('4 points above server-2’s warning');
  expect(under('server-2 disk.warning')).toContain('4 points below the alert');
  expect(field('server-2 disk.warning').getAttribute('aria-invalid')).toBe('true');
  expect(field(' disk.alert').value).toBe('88');

  isCorrected = true;
  await fill(p.user, field('server-2 disk.warning'), '82');
  expect(words(inspector())).not.toContain('Not applied.');
  await press(p.user, 'Apply disk limits');
  expect(p.asked.at(-1)?.body).toEqual({
    edits: [
      { field: 'disk.alert', system: null, value: 88 },
      { field: 'disk.warning', system: 'server-2', value: 82 },
    ],
    version: 3,
  });
  await p.read(
    pageOf(
      [
        { ...FLEET_ALERT, value: 88 },
        { ...SERVER_WARNING, value: 82 },
      ],
      { version: 4 },
    ),
  );
  expect(words(inspector())).toContain(
    'Fleet disk alert is 88% and server-2’s disk warning is 82%.',
  );
  expect(document.activeElement === control('Change disk limits')).toBe(true);
});

test('resetting a System is a draft until it is applied, and the System then inherits', async () => {
  const p = await open(START, { answer: () => stored(4) });
  await press(p.user, 'Change disk limits');
  await press(p.user, 'Reset to inherit, server-2');
  expect(document.activeElement?.textContent).toBe('server-2');
  expect(p.asked).toEqual([]);
  expect(words(inspector())).toContain(
    'server-2’s warning goes from 84% to the inherited 80%. It then has no disk limits of its own.',
  );
  await press(p.user, 'Reset server-2 to inherit');
  expect(p.asked[0]?.body).toEqual({
    edits: [{ field: 'disk.warning', system: 'server-2', value: null }],
    version: 3,
  });
  await p.read(pageOf([FLEET_ALERT], { version: 4 }));
  expect(words(inspector())).toContain('server-2 inherits every disk limit.');
  expect(words(row('disk'))).not.toContain('server-2');
});

const LOCKED = pageOf([
  { field: 'cpu.percent', manager: 'provisioner', setBy: PROVISIONER, value: 85 },
]);

test('a locked percent names its manager and has no field, while its times stay editable', async () => {
  const p = await open(LOCKED, { path: '/hub/settings/limits?item=cpu' });
  await press(p.user, 'Change CPU times');
  expect(document.querySelector('[data-limit=" cpu.percent"]')).toBeNull();
  expect(words(inspector())).toContain('85%Managed by provisioner');
  await fill(p.user, field(' cpu.warningMinutes'), '90');
  expect(control('Apply CPU times').getAttribute('aria-disabled')).toBe('false');
});

test('an approved device releases a lock after one question, which says what stays and what locks it again', async () => {
  const p = await open(LOCKED, {
    answer: () =>
      Response.json({
        change: record('release_setting'),
        conditions: { active: true, problem: null, version: 4 },
      }),
    path: '/hub/settings/limits?item=cpu',
  });
  await press(p.user, 'Release the fleet CPU percent');
  expect(document.activeElement?.textContent).toBe(
    'Release the fleet CPU percent from provisioner?',
  );
  expect(words(inspector())).toContain('Its value stays 85%');
  expect(words(inspector())).toContain('locks it again, unless the setting is removed there');
  await press(p.user, 'Release the lock');
  expect(p.asked).toEqual([
    {
      body: { area: 'conditions', field: 'cpu.percent', system: null, version: 3 },
      method: 'POST',
      path: '/setting-releases',
    },
  ]);
  await p.read(pageOf([{ field: 'cpu.percent', setBy: PROVISIONER, value: 85 }], { version: 4 }));
  expect(words(inspector())).toContain('no longer managed by provisioner. It stays 85%.');
  expect(control('Change CPU limits')).toBeDefined();
});

test('a lock released from the open editor says so, and ends the refusal that named it', async () => {
  const locked = { ...FLEET_ALERT, manager: 'provisioner' };
  const p = await open(START, {
    answer: ({ path }) =>
      path === '/setting-releases'
        ? Response.json({
            change: record('release_setting'),
            conditions: { active: true, problem: null, version: 5 },
          })
        : Response.json(
            {
              code: 'locked',
              error: 'x',
              locked: [{ field: 'disk.alert', manager: 'provisioner', system: null }],
            },
            { status: 409 },
          ),
  });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  await p.read(pageOf([locked, SERVER_WARNING], { version: 4 }));
  await press(p.user, 'Release the fleet disk alert');
  await press(p.user, 'Release the lock');
  await p.read(pageOf([FLEET_ALERT, SERVER_WARNING], { version: 5 }));
  expect(words(inspector())).toContain(
    'The fleet disk alert is no longer managed by provisioner. It stays 92%.',
  );
  expect(words(inspector())).not.toContain('Not applied.');
  expect(under(' disk.alert')).not.toContain('Managed by');
  expect(field(' disk.alert').value).toBe('94');
});

test('a time locked while it was being edited can be taken out of the draft', async () => {
  const p = await open(START, { path: '/hub/settings/limits?item=cpu' });
  await press(p.user, 'Change CPU limits');
  await fill(p.user, field(' cpu.warningMinutes'), '90');
  await fill(p.user, field(' cpu.percent'), '80');
  await p.read(
    pageOf([{ field: 'cpu.warningMinutes', manager: 'provisioner', value: 120 }], { version: 4 }),
  );
  expect(words(inspector())).toContain('Your draft of 90 cannot apply');
  await press(p.user, 'Take it out');
  expect(document.activeElement === document.querySelector('h2[tabindex="-1"]')).toBe(true);
  expect(words(inspector())).toContain('1 change not applied');
  expect(field(' cpu.percent').value).toBe('80');
});

// As the read orders them: by field name.
const managed = (more: number) =>
  [
    { field: 'disk.alert', value: 95 },
    { field: 'disk.note', value: 60 },
    { field: 'disk.warning', value: 78 },
  ].map(({ field: name, value }) => ({
    field: name,
    manager: 'provisioner',
    value: value + more,
  }));

test('managed and pending limits run note, warning, alert, as the levels do', async () => {
  await open(pageOf(managed(0), { stored: managed(1), version: 4 }));
  expect(words(inspector())).toContain('the active values, 60%, 78%, and 95%');
  expect(
    [...inspector().querySelectorAll('button')]
      .map((each) => words(each))
      .filter((name) => name.startsWith('Release')),
  ).toEqual(['note', 'warning', 'alert'].map((level) => `Release the fleet disk ${level}`));
});

test('while a change is pending, a stopped Hub is still the reason given, beside the way back', async () => {
  const locked = { field: 'disk.note', manager: 'provisioner', value: 65 };
  const p = await open(
    pageOf([locked, FLEET_ALERT], {
      stored: [locked, { ...FLEET_ALERT, value: 94 }],
      version: 4,
    }),
  );
  expect(words(inspector())).toContain('Back to Condition limits');
  p.hub.self = () => refusal(502, 'hub_unreachable');
  await press(p.user, 'Release the fleet disk note');
  await press(p.user, 'Release the lock');
  expect(control('Release the fleet disk note').hasAttribute('disabled')).toBe(true);
  expect(words(inspector())).toContain('can’t reach the Hub, so nothing can be changed');
});

test('the clock editor says in words where the draft recovers', async () => {
  const p = await open(START, { path: '/hub/settings/limits?item=clock' });
  await press(p.user, 'Change clock limits');
  await fill(p.user, field(' clock.hysteresis'), '10');
  expect(words(inspector())).toContain('Going down, a note clears below 20 s');
});

test('a System’s own value is not marked as a draft of the fleet default, and one it inherits is', async () => {
  const p = await open(pageOf([{ field: 'cpu.percent', system: 'server-2', value: 95 }]), {
    path: '/hub/settings/limits?item=cpu',
  });
  await press(p.user, 'Change CPU limits');
  await fill(p.user, field(' cpu.percent'), '88');
  await fill(p.user, field(' cpu.noteMinutes'), '20');
  expect(words(inspector())).toContain(
    'Note when the CPU is above 88% (not applied) for 20 (not applied) of any 60 minutes.',
  );
  expect(words(inspector())).toContain(
    'Note when the CPU is above 95% for 20 (not applied) of any 60 minutes.',
  );
});

test('a limit locked while it was being edited is refused with its manager, and the draft of it can be taken out', async () => {
  const p = await open(START, {
    answer: () =>
      Response.json(
        {
          code: 'locked',
          error: 'x',
          locked: [{ field: 'disk.alert', manager: 'provisioner', system: null }],
        },
        { status: 409 },
      ),
  });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await fill(p.user, field(' disk.note'), '65');
  await press(p.user, 'Apply disk limits');
  await p.read(
    pageOf([{ ...FLEET_ALERT, manager: 'provisioner' }, SERVER_WARNING], { version: 4 }),
  );
  expect(words(inspector())).toContain('Not applied. provisioner manages the fleet disk alert.');
  expect(words(inspector())).toContain('Your draft of 94 cannot apply');
  await press(p.user, 'Take it out');
  expect(words(inspector())).toContain('1 change not applied');
  expect(field(' disk.note').value).toBe('65');
});

const OVERTAKEN = [
  FLEET_ALERT,
  SERVER_WARNING,
  { field: 'disk.warning', setAt: '2026-12-22T14:31:00.000Z', setBy: PHONE, value: 82 },
];
const stale = (storedVersion: number) =>
  Response.json({ code: 'stale_version', error: 'x', storedVersion }, { status: 409 });

test('a draft overtaken by a change the page has not shown is refused once, says what changed and by whom, and then applies on what is shown', async () => {
  const answers = [stale(4), stored(5)];
  const p = await open(START, { answer: () => answers.shift()! });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  expect(p.asked[0]?.body).toMatchObject({ version: 3 });
  const notice = inspector().querySelector('p[role="status"]')!;
  expect(notice.textContent).toBe('');
  await p.read(pageOf(OVERTAKEN, { version: 4 }));
  expect(notice.isConnected).toBe(true);
  expect(words(notice)).toContain('Your draft is kept.');
  expect(words(inspector())).toMatch(
    /Not applied\. Phone changed these limits at .+, after this page read them\./u,
  );
  expect(words(inspector())).toContain('The fleet disk warning is now 82%, shown here.');
  expect(under(' disk.warning')).toContain('Phone changed this from the built-in 80%');
  expect(field(' disk.warning').value).toBe('82');
  expect(field(' disk.alert').value).toBe('94');

  await press(p.user, 'Apply disk limits');
  expect(p.asked[1]?.body).toEqual({
    edits: [{ field: 'disk.alert', system: null, value: 94 }],
    version: 4,
  });
});

test('a draft is not refused for a change the page has shown, whatever else changes after it', async () => {
  const p = await open(START, { answer: () => stale(4) });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  await p.read(pageOf(OVERTAKEN, { version: 4 }));
  await fill(p.user, field(' disk.alert'), '95');
  await p.read(pageOf([...OVERTAKEN, { field: 'cpu.percent', value: 80 }], { version: 5 }));
  expect(words(inspector())).toContain('The fleet disk warning is now 82%, shown here.');
  await press(p.user, 'Apply disk limits');
  expect(p.asked[1]?.body).toMatchObject({ version: 5 });
  // Refused for something newer, it does not blame the change it was told of.
  await p.read(pageOf([...OVERTAKEN, { field: 'cpu.percent', value: 85 }], { version: 6 }));
  expect(words(inspector())).toContain('Other limits changed after this page read them.');
});

test('another change that is still pending leaves an open draft and its refusal in place', async () => {
  const p = await open(START, {
    answer: () => stale(4),
  });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  await p.read(
    pageOf([FLEET_ALERT, SERVER_WARNING], {
      stored: [FLEET_ALERT, SERVER_WARNING, { field: 'disk.warning', setBy: PHONE, value: 82 }],
      version: 4,
    }),
  );
  expect(field(' disk.alert').value).toBe('94');
  expect(words(inspector())).toContain('Not applied. Phone changed these limits');
});

test('a change to another kind of limit does not hold a draft up', async () => {
  const p = await open(START, { answer: () => stored(5) });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await p.read(
    pageOf([FLEET_ALERT, SERVER_WARNING, { field: 'cpu.percent', value: 80 }], { version: 4 }),
  );
  await press(p.user, 'Apply disk limits');
  expect(p.asked[0]?.body).toMatchObject({ version: 4 });
});

const LONG = 'laptop-for-travel-and-conference-demos-1';

test('of twelve Systems with their own limits only the ones edited or in conflict open, and the rest take one line', async () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    ...SERVER_WARNING,
    system: `desktop-${String(i)}`,
    value: 78,
  }));
  const page = pageOf(
    [FLEET_ALERT, SERVER_WARNING, { ...SERVER_WARNING, system: LONG, value: 80 }, ...many],
    { paired: ['server-1', 'server-2', LONG, ...many.slice(1).map(({ system }) => system)] },
  );
  const p = await open(page);
  expect(words(row('disk'))).toContain('10 more Systems');
  await press(p.user, 'Change disk limits');
  const opened = () =>
    [...inspector().querySelectorAll('[data-limit$=" disk.note"]')].map((each) =>
      each.getAttribute('data-limit')?.replace(' disk.note', ''),
    );
  expect(opened()).toEqual(['']);
  await press(p.user, `Open ${LONG}`);
  await fill(p.user, field(' disk.alert'), '88');
  expect(opened()).toEqual(['', LONG, 'server-2']);
  expect(words(inspector())).toContain('10 more Systems set their own.');
  expect(words(inspector())).toContain('9 of them would inherit alert 88%.');
});

test('a draft outlives going back to the list and opening another section, and the row still says so', async () => {
  const p = await open(START);
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  p.router.history.push('/hub/settings/limits?item=cpu');
  await settle();
  expect(words(row('disk'))).toContain('1 change not applied');
  p.router.history.push('/hub/settings/limits?item=disk');
  await settle();
  expect(field(' disk.alert').value).toBe('94');
  await press(p.user, 'Discard');
  expect(words(row('disk'))).not.toContain('not applied');
});

test('a lost answer keeps the draft, and says so once the page shows the change was made', async () => {
  const p = await open(START);
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  expect(words(inspector())).toContain('this may or may not have happened');
  expect(field(' disk.alert').value).toBe('94');
  await p.read(pageOf([{ ...FLEET_ALERT, value: 94 }, SERVER_WARNING], { version: 4 }));
  expect(words(inspector())).toContain('The answer was lost, but the Hub has the change.');
});

test('what is typed while the Hub answers stays as the draft beside what was applied', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(START, { answer: () => answer.promise });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await press(p.user, 'Apply disk limits');
  await fill(p.user, field(' disk.note'), '65');
  // Back to what was stored when the change went out, which it no longer is.
  await fill(p.user, field(' disk.alert'), '92');
  answer.resolve(stored(4));
  await settle();
  await p.read(pageOf([{ ...FLEET_ALERT, value: 94 }, SERVER_WARNING], { version: 4 }));
  expect(p.asked[0]?.body).toMatchObject({ edits: [{ field: 'disk.alert', value: 94 }] });
  expect(field(' disk.note').value).toBe('65');
  expect(field(' disk.alert').value).toBe('92');
  expect(words(inspector())).toContain('Fleet disk alert is 94%.2 changes not applied');
  expect(words(inspector())).not.toContain('Your draft is kept');
  expect(words(row('disk'))).toContain('2 changes not applied');
});

test('a browser revoked while it edits loses its controls and is told that nothing changed', async () => {
  const p = await open(START, { answer: () => refusal(401, 'unauthorized') });
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  p.hub.self = () => refusal(401, 'unauthorized');
  await press(p.user, 'Apply disk limits');
  expect(inspector().querySelectorAll('button, input')).toHaveLength(0);
  expect(words(inspector())).toContain('This browser is no longer approved, so nothing changed.');
  expect(words(row('disk'))).not.toContain('not applied');
});

test('text that is not a number is not sent, and its field says so', async () => {
  const p = await open(START);
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), 'ninety');
  await press(p.user, 'Apply disk limits');
  expect(p.asked).toEqual([]);
  expect(under(' disk.alert')).toContain('Give a number.');
});

test('a refused time is described by its own reason, beside the active value of its group', async () => {
  const problem = {
    gap: -30,
    inclusive: true,
    kind: 'gap',
    lower: { field: 'cpu.noteMinutes', value: 90 },
    margin: 0,
    system: null,
    upper: { field: 'cpu.noteWindowMinutes', value: 60 },
  };
  const p = await open(START, {
    answer: () =>
      Response.json({ code: 'invalid_settings', error: 'x', problems: [problem] }, { status: 422 }),
    path: '/hub/settings/limits?item=cpu',
  });
  await press(p.user, 'Change CPU limits');
  await fill(p.user, field(' cpu.noteMinutes'), '90');
  const typedIn = field(' cpu.noteMinutes');
  await press(p.user, 'Apply CPU limits');
  expect(field(' cpu.noteMinutes') === typedIn).toBe(true);
  const described = (key: string) =>
    (field(key).getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => words(document.querySelector(`[id="${id}"]`)))
      .join(' ');
  expect(described(' cpu.noteMinutes')).toContain('30 min longer than the note window');
  expect(described(' cpu.noteWindowMinutes')).toContain('30 min shorter than the note time');
});

// As a browser does with a closed list: the key, and then the change it made.
const arrowTo = async (list: HTMLSelectElement, system: string) => {
  fireEvent.keyDown(list, { key: 'ArrowDown' });
  fireEvent.change(list, { target: { value: system } });
  await settle();
};
const hasFields = (system: string) =>
  document.querySelector(`[data-limit="${system} disk.note"]`) !== null;

test('the arrow keys only choose a System to set limits for, and Enter, the button or a pointer takes it', async () => {
  const p = await open(START);
  await press(p.user, 'Change disk limits');
  const ask = async () => {
    await press(p.user, 'Set for another System');
    const list = inspector().querySelector('select')!;
    expect(document.activeElement === list).toBe(true);
    return list;
  };
  const list = await ask();
  const [first = '', second = '', third = ''] = [...list.options]
    .slice(1)
    .map(({ value }) => value);
  await arrowTo(list, first);
  await arrowTo(list, second);
  expect([hasFields(first), hasFields(second)]).toEqual([false, false]);
  expect(document.activeElement === list).toBe(true);
  fireEvent.keyDown(list, { key: 'Enter' });
  await settle();
  expect([hasFields(first), hasFields(second)]).toEqual([false, true]);

  await arrowTo(await ask(), first);
  await press(p.user, 'Open its fields');
  expect(hasFields(first)).toBe(true);

  if (third !== '') {
    const again = await ask();
    fireEvent.pointerDown(again);
    fireEvent.change(again, { target: { value: third } });
    await settle();
    expect(hasFields(third)).toBe(true);
  }
});

test('narrowed to one System, only its own fields are offered', async () => {
  const p = await open(pageOf([FLEET_ALERT, SERVER_WARNING], { system: 'server-2' }));
  await press(p.user, 'Change server-2’s disk limits');
  const keys = [...inspector().querySelectorAll('[data-limit]')].map((each) =>
    each.getAttribute('data-limit'),
  );
  expect(keys.every((key) => key?.startsWith('server-2 '))).toBe(true);
  await fill(p.user, field('server-2 disk.warning'), '82');
  expect(control('Apply server-2’s disk limits')).toBeDefined();
  expect(words(row('cpu'))).toContain('server-2 inherits');
});

test('a page narrowed to one System says how far a draft from before reaches', async () => {
  const p = await open(START);
  await press(p.user, 'Change disk limits');
  await fill(p.user, field(' disk.alert'), '94');
  await p.read(pageOf([FLEET_ALERT, SERVER_WARNING], { system: 'server-1' }));
  expect(words(inspector())).toContain(
    'Your draft reaches every System that inherits the fleet default.',
  );
  expect(words(inspector())).not.toContain('reaches server-1 only');
  await fill(p.user, field(' disk.alert'), '92');
  expect(words(inspector())).toContain('A change here reaches server-1 only.');
});
