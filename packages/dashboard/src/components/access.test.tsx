import { expect, test } from 'bun:test';

import { useLocation } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import type { AccessClient, AccessDevice, AccessRead } from '../server/access-types.ts';
import { AccessContent } from './access.tsx';
import { codeStanding } from './approve-another.tsx';
import { approvalProblem, ApproveDevice } from './approve-device.tsx';
import { approvedAs, control, fill, reader, record, refusal, showRouted } from './routed-dom.tsx';
import type { Answer } from './routed-dom.tsx';
import { settle, useDocument } from './ui/test-dom.ts';

useDocument();

const NOW = Date.UTC(2026, 11, 22, 12);

const device = (id: string, name: string): AccessDevice => ({
  approvalCode: `1${id}`,
  approvedAt: NOW - 1000,
  id,
  issuer: { kind: 'cli' },
  lastUsedAt: undefined,
  name,
});

const accessRead = (change: Partial<AccessRead> = {}): AccessRead => ({
  changes: [],
  clients: [],
  devices: [device('1', 'Desk Firefox'), device('2', 'iPhone')],
  next: undefined,
  now: NOW,
  omitted: { changes: 0, clients: 0, devices: 0, waiting: 0 },
  waiting: [],
  ...change,
});

const page = (read = accessRead()) => (
  <AccessContent
    isLatest
    read={read}
    reread={() => Promise.resolve(read)}
    view={{ kind: 'overview' }}
  />
);

const text = () => document.body.textContent ?? '';
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.textContent);

// Answers `self` as `who`, and any change as `change` does.
const answering =
  (who: () => Response, change: Answer): Answer =>
  (asked) =>
    asked.path === '/self' ? who() : change(asked);

test('a reader sees every device and change with no control, and where to approve this browser', async () => {
  const waiting = [{ expiresAt: NOW + 1000, id: '5', issuer: { kind: 'cli' } as const }];
  await showRouted(page(accessRead({ waiting })), { answer: reader });
  expect(text()).toContain('iPhone');
  expect(text()).toContain('Approval code waiting');
  expect(buttons()).toEqual([]);
  expect(control('Approve this device').getAttribute('href')).toBe('/access/approve');
});

test('an approved browser is marked, and revoking it says what becomes of it, then says it is done', async () => {
  let who = approvedAs('Desk Firefox');
  const { asked } = await showRouted(page(), {
    answer: answering(
      () => who(),
      () => {
        who = () => refusal(401, 'unauthorized');
        return Response.json({ change: record('revoke_device') });
      },
    ),
  });
  const user = userEvent.setup({ document });
  await user.click(control('Revoke Desk Firefox'));
  await settle();
  expect(text()).toContain('Revoke this device?');
  expect(text()).not.toContain('only approved device');
  await user.click(control('Revoke device'));
  await settle();
  expect(asked).toEqual([{ body: undefined, method: 'DELETE', path: '/devices/1' }]);
  expect(text()).toContain('Desk Firefox revoked.');
  expect(buttons()).toEqual([]);
  expect(document.activeElement?.textContent).toBe('Devices');
});

test('revoking the last device warns that only the Hub’s command line can approve another', async () => {
  const last = accessRead({ devices: [device('1', 'Desk Firefox')] });
  await showRouted(page(last), { answer: approvedAs('Desk Firefox') });
  await userEvent.setup({ document }).click(control('Revoke Desk Firefox'));
  await settle();
  expect(text()).toContain('It is the only approved device.');
});

test('a browser revoked elsewhere learns it from its next change, which stays refused on the page', async () => {
  let who = approvedAs('Desk Firefox');
  await showRouted(page(), {
    answer: answering(
      () => who(),
      () => {
        who = () => refusal(401, 'unauthorized');
        return refusal(401, 'unauthorized');
      },
    ),
  });
  const user = userEvent.setup({ document });
  await user.click(control('Revoke iPhone'));
  await settle();
  await user.click(control('Revoke device'));
  await settle();
  expect(text()).toContain('This browser is no longer approved, so nothing changed.');
  expect(control('Approve this device')).toBeDefined();
});

test('cancelling a rename gives focus back to its button', async () => {
  await showRouted(page(), { answer: approvedAs('Desk Firefox') });
  const user = userEvent.setup({ document });
  await user.click(control('Rename iPhone'));
  await settle();
  await user.click(control('Cancel'));
  await settle();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Rename iPhone');
});

test('a refused name keeps the draft and says why at the field', async () => {
  const { asked } = await showRouted(page(), {
    answer: answering(approvedAs('Desk Firefox'), () => refusal(409, 'name_taken')),
  });
  const user = userEvent.setup({ document });
  await user.click(control('Rename iPhone'));
  await settle();
  const input = document.querySelector('input')!;
  expect(control('Save name').getAttribute('aria-disabled')).toBe('true');
  await fill(user, input, 'Desk Firefox');
  await user.keyboard('{Enter}');
  await settle();
  expect(asked).toEqual([
    { body: { name: 'Desk Firefox' }, method: 'PUT', path: '/devices/2/name' },
  ]);
  expect(input.value).toBe('Desk Firefox');
  expect(text()).toContain('Refused: name_taken.');
});

test('a Hub from before approved devices says so, not that there are none', async () => {
  await showRouted(
    <AccessContent
      isLatest
      read={undefined}
      reread={() => Promise.resolve(undefined)}
      view={{ kind: 'overview' }}
    />,
  );
  expect(text()).toContain('This Hub is older than approved devices');
  expect(text()).not.toContain('No approved devices');
});

test('a code stands as waiting until a read since says otherwise', () => {
  const code = { id: '12', issuedAt: NOW };
  const waiting = [{ expiresAt: NOW + 1, id: '12', issuer: { kind: 'cli' } as const }];
  const none = accessRead({ devices: [], now: NOW + 1 });
  expect(codeStanding({ ...none, waiting }, code)).toEqual({ kind: 'waiting' });
  // A read from before the code was issued, and one with too many codes to list.
  expect(codeStanding({ ...none, now: NOW }, code)).toEqual({ kind: 'waiting' });
  const capped = { ...none.omitted, waiting: 1 };
  expect(codeStanding({ ...none, omitted: capped }, code)).toEqual({ kind: 'waiting' });
  expect(codeStanding(none, code)).toEqual({ kind: 'gone' });
  expect(codeStanding(accessRead(), code)).toEqual({ by: 'iPhone', kind: 'used' });
});

const typeCode = async () => {
  const user = userEvent.setup({ document });
  const [code] = [...document.querySelectorAll('input')];
  await fill(user, code!, '7k3m-q9xa');
  await user.click(control('Approve this device'));
  await settle();
};

test('approving this browser sends the code and a suggested name, then says who it is', async () => {
  let who = reader;
  const { asked } = await showRouted(<ApproveDevice />, {
    answer: answering(
      () => who(),
      () => {
        who = approvedAs('Phone');
        return Response.json({
          change: record('approve_device'),
          device: { id: '1', name: 'Phone' },
        });
      },
    ),
  });
  const [, name] = [...document.querySelectorAll('input')];
  expect(name?.value).not.toBe('');
  await typeCode();
  await settle();
  expect(asked).toEqual([
    { body: { code: '7k3m-q9xa', name: name?.value }, method: 'POST', path: '/devices' },
  ]);
  expect(document.activeElement?.textContent).toContain('This browser is approved as Phone.');
  expect(control('Open Access').getAttribute('href')).toBe('/access');
});

test('a browser that keeps no cookies is told so, and stays a reader', async () => {
  await showRouted(<ApproveDevice />, {
    answer: answering(reader, () =>
      Response.json({ change: record('approve_device'), device: { id: '1', name: 'Phone' } }),
    ),
  });
  await typeCode();
  expect(text()).toContain('the browser did not keep the approval');
});

test('a refused code or name takes focus with what to do about it', async () => {
  let code = 'invalid_code';
  await showRouted(<ApproveDevice />, { answer: answering(reader, () => refusal(400, code)) });
  const [codeInput, nameInput] = [...document.querySelectorAll('input')];
  await typeCode();
  expect(document.activeElement === codeInput).toBe(true);
  expect(text()).toContain('wrong, used, or expired');
  code = 'name_taken';
  await userEvent.setup({ document }).click(control('Approve this device'));
  await settle();
  expect(document.activeElement === nameInput).toBe(true);
  expect(text()).toContain('the code still works');
});

const problem = (sent: Parameters<typeof approvalProblem>[0]) =>
  JSON.stringify(approvalProblem(sent));

test('a pause gives its wait, and a lost answer says where to look before another code', () => {
  const paused = { error: 'x', kind: 'refused', retryAfterS: 42 } as const;
  expect(problem({ ...paused, code: 'too_many_failed_codes' })).toContain('Wait 42 s');
  expect(problem({ ...paused, code: 'cross_origin' })).toContain('Host header');
  expect(problem({ error: 'x', kind: 'unknown' })).toContain('Look for this name in Access');
});

const client = (id: string, name: string, grants: AccessClient['grants'] = []): AccessClient => ({
  createdAt: NOW - 1000,
  creator: { id: '1', kind: 'device', name: 'Desk Firefox' },
  grants,
  id,
  lastUsedAt: undefined,
  name,
});

const CLIENTS = [client('2', 'home-provisioner'), client('1', 'maintenance-agent', ['silence'])];

// Access as its layout route keeps it: mounted while the address names one
// client, then another.
// `held` is what the Hub holds by the time it is read again.
let refresh: (clients: AccessClient[]) => void;
function ClientsPage({ held }: { held?: () => AccessClient[] }) {
  const { pathname } = useLocation();
  const [clients, setClients] = useState(CLIENTS);
  refresh = setClients;
  const id = /^\/access\/clients\/(\d+)$/u.exec(pathname)?.[1];
  return (
    <AccessContent
      isLatest
      read={accessRead({ clients })}
      reread={() => Promise.try(() => accessRead({ clients: held?.() ?? clients }))}
      view={id === undefined ? { kind: 'overview' } : { id, kind: 'client' }}
    />
  );
}

const openClientAs = (
  who: () => Response,
  answer: Answer,
  { held, id = '1' }: { held?: () => AccessClient[]; id?: string } = {},
) =>
  showRouted(<ClientsPage {...(held !== undefined && { held })} />, {
    answer: answering(who, answer),
    everywhere: true,
    paths: [`/access/clients/${id}`],
  });

const openClient = (answer: Answer, options?: Parameters<typeof openClientAs>[2]) =>
  openClientAs(approvedAs('Desk Firefox'), answer, options);

const boxes = () =>
  [...document.querySelectorAll('[role="checkbox"]')].map((box) =>
    box.getAttribute('aria-checked'),
  );

test('grants stay a draft with its count until the Hub has them, through a refusal and another client', async () => {
  let refuses = true;
  const { asked } = await openClient(() =>
    refuses
      ? refusal(502, 'hub_unreachable')
      : Response.json({
          change: record('set_client_grants'),
          client: { grants: ['silence', 'unpair'], id: '1', name: 'maintenance-agent' },
        }),
  );
  const user = userEvent.setup({ document });
  expect(boxes()).toEqual([
    'true',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
  ]);
  await user.click([...document.querySelectorAll<HTMLElement>('[role="checkbox"]')][3]!);
  await settle();
  expect(text()).toContain('1 grant not saved');
  // The list keeps showing what the Hub holds.
  expect(text()).toContain('maintenance-agentNever used · 1 grant');

  await user.click(control('Save grants'));
  await settle();
  expect(asked).toEqual([
    { body: { grants: ['silence', 'unpair'] }, method: 'PUT', path: '/clients/1/grants' },
  ]);
  expect(text()).toContain('may or may not have happened');
  expect(text()).toContain('1 grant not saved');
  refuses = false;
  await user.click(control('Save grants'));
  await settle();
  expect(text()).toContain('Grants saved.');
  expect(text()).not.toContain('not saved');
});

test('a new client’s token shows only beside its client, for as long as Access is open', async () => {
  const { asked, router } = await openClient(
    () =>
      Response.json({
        change: record('create_client'),
        client: { grants: [], id: '3', name: 'deploy-agent' },
        token: 'token-shown-once',
      }),
    { id: '2' },
  );
  const user = userEvent.setup({ document });
  await user.click(control('Add client'));
  await settle();
  await fill(user, document.querySelector('input')!, 'deploy-agent');
  await user.keyboard('{Enter}');
  await settle();
  expect(asked).toEqual([{ body: { name: 'deploy-agent' }, method: 'POST', path: '/clients' }]);
  expect(router.state.location.href).toBe('/access/clients/3');
  // The page has not read the client yet, and its token shows all the same.
  expect(text()).toContain('token-shown-once');

  await router.navigate({ params: { clientId: '1' }, to: '/access/clients/$clientId' });
  await settle();
  expect(text()).not.toContain('token-shown-once');
  await router.navigate({ params: { clientId: '3' }, to: '/access/clients/$clientId' });
  await settle();
  expect(text()).toContain('token-shown-once');
  await router.navigate({ params: { clientId: '4' }, to: '/access/clients/$clientId' });
  await settle();
  expect(text()).toContain('No client is at this address.');
});

const tick = async (at: number) => {
  await userEvent
    .setup({ document })
    .click([...document.querySelectorAll<HTMLElement>('[role="checkbox"]')][at]!);
  await settle();
};
const press = async (name: string) => {
  await userEvent.setup({ document }).click(control(name));
  await settle();
};

test('saving a grant never gives back one that another device just removed', async () => {
  const { asked } = await openClient(
    () =>
      Response.json({
        change: record('set_client_grants'),
        client: { grants: ['unpair'], id: '1', name: 'maintenance-agent' },
      }),
    { held: () => [client('1', 'maintenance-agent')] },
  );
  await tick(3);
  await press('Save grants');
  expect(asked).toEqual([
    { body: { grants: ['unpair'] }, method: 'PUT', path: '/clients/1/grants' },
  ]);
  expect(text()).toContain('Grants saved.');
});

test('a save that cannot read the client again sends nothing and keeps the draft', async () => {
  const { asked } = await openClient(() => new Response(), {
    held: () => {
      throw new Error('unreachable');
    },
  });
  await tick(3);
  await press('Save grants');
  expect(asked).toEqual([]);
  expect(text()).toContain('so nothing was saved');
  expect(text()).toContain('1 grant not saved');
});

test('what another device changes is never this browser’s to save', async () => {
  await openClient(() => new Response());
  await tick(3);
  refresh([client('1', 'maintenance-agent', ['unpair'])]);
  await settle();
  expect(boxes()).toEqual([
    'false',
    'false',
    'false',
    'true',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
  ]);
  expect(text()).not.toContain('not saved');
  refresh([client('1', 'maintenance-agent')]);
  await settle();
  expect(text()).not.toContain('not saved');
});

test('without a client in the address, a newer one never takes the place of the one shown', async () => {
  await showRouted(<ClientsPage />, {
    answer: answering(approvedAs('Desk Firefox'), () =>
      Response.json({
        change: record('replace_client_token'),
        client: { grants: [], id: '2', name: 'home-provisioner' },
        token: 'token-shown-once',
      }),
    ),
  });
  await press('Replace token');
  await userEvent
    .setup({ document })
    .click(
      [...document.querySelectorAll('button')].filter(
        (each) => each.textContent === 'Replace token',
      )[1]!,
    );
  await settle();
  refresh([client('3', 'deploy-agent'), ...CLIENTS]);
  await settle();
  expect(text()).toContain('token-shown-once');
  expect(document.querySelector('h3')?.textContent).toBe('home-provisioner');
});

test('a token leaves the page when its replacement may have ended it, and stays when that was refused', async () => {
  const answers = [
    () =>
      Response.json({
        change: record('replace_client_token'),
        client: { grants: [], id: '1', name: 'maintenance-agent' },
        token: 'token-shown-once',
      }),
    () => refusal(409, 'conflict'),
    () => refusal(503, 'unavailable'),
  ];
  await openClient(() => answers.shift()!());
  const replace = async () => {
    await press('Replace token');
    await userEvent
      .setup({ document })
      .click(
        [...document.querySelectorAll('button')].findLast(
          (each) => each.textContent === 'Replace token',
        )!,
      );
    await settle();
  };
  await replace();
  expect(text()).toContain('token-shown-once');
  await replace();
  expect(text()).toContain('token-shown-once');
  await press('Cancel');
  await replace();
  expect(text()).not.toContain('token-shown-once');
  expect(text()).toContain('may or may not have happened');
});

test('a revocation the Hub did not answer is said once, on the list it returns to', async () => {
  const { router } = await openClient(() => {
    refresh([CLIENTS[0]!]);
    return refusal(502, 'hub_unreachable');
  });
  await press('Revoke client');
  await userEvent
    .setup({ document })
    .click(
      [...document.querySelectorAll('button')].filter(
        (each) => each.textContent === 'Revoke client',
      )[1]!,
    );
  await settle();
  expect(router.state.location.pathname).toBe('/access');
  expect(text().split('may or may not be revoked')).toHaveLength(2);
  expect(document.activeElement?.textContent).toBe('Clients');
});

test('a client’s address marks Clients as the one current section', async () => {
  await openClient(() => new Response());
  const current = [...document.querySelectorAll('nav [aria-current]')];
  expect(current.map((each) => each.textContent)).toEqual(['Clients']);
});

test('the grants that delete history stand in a group of their own that says so', async () => {
  const { asked } = await openClient(() =>
    Response.json({
      change: record('set_client_grants'),
      client: { grants: ['silence', 'purge_transcripts'], id: '1', name: 'maintenance-agent' },
    }),
  );
  const lists = [...document.querySelectorAll('ul[aria-describedby]')];
  expect(lists).toHaveLength(1);
  const [group] = lists;
  const named = (attribute: string) =>
    document.getElementById(group?.getAttribute(attribute) ?? '')?.textContent;
  expect(named('aria-labelledby')).toBe('History this client may delete');
  expect(named('aria-describedby')).toContain('for good');
  expect([...(group?.querySelectorAll('label') ?? [])].map((each) => each.textContent)).toEqual([
    'Shorten retention windows',
    'Purge monitoring history',
    'Purge transcripts',
  ]);

  await tick(11);
  expect(text()).toContain('1 grant not saved');
  await press('Save grants');
  expect(asked).toEqual([
    {
      body: { grants: ['silence', 'purge_transcripts'] },
      method: 'PUT',
      path: '/clients/1/grants',
    },
  ]);
});

test('a reader sees what each client may change, and no token or control', async () => {
  await showRouted(<ClientsPage />, { answer: reader, paths: ['/here'] });
  expect(text()).toContain('Silence Systems: not allowed');
  expect(boxes()).toEqual([]);
  expect(buttons()).toEqual([]);
});

// Ticks a second grant, then saves it as the Hub begins to answer `after`.
const saveAs = async (after: () => Response) => {
  let who = approvedAs('Desk Firefox');
  await openClientAs(() => who(), after);
  const user = userEvent.setup({ document });
  await user.click([...document.querySelectorAll<HTMLElement>('[role="checkbox"]')][3]!);
  who = after;
  await user.click(control('Save grants'));
  await settle();
};

test('a draft stays a draft while the Hub is away, in boxes that nobody can tick', async () => {
  await saveAs(() => refusal(502, 'hub_unreachable'));
  expect(document.activeElement?.textContent).toBe('Save grants');
  expect(boxes()).toEqual([
    'true',
    'false',
    'false',
    'true',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
    'false',
  ]);
  expect(document.querySelectorAll('[role="checkbox"][aria-disabled="true"]')).toHaveLength(12);
  expect(text()).toContain('1 grant not saved');
});

test('a browser revoked with a draft reads the grants the Hub holds', async () => {
  await saveAs(() => refusal(401, 'unauthorized'));
  expect(document.activeElement?.textContent).toContain('no longer approved');
  expect(text()).toContain('Silence Systems: allowed');
  expect(text()).toContain('Unpair Systems: not allowed');
});
