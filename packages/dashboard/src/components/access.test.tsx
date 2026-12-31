import { expect, test } from 'bun:test';

import { useLocation } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import type { AccessClient, AccessDevice, AccessRead } from '../server/access-types.ts';
import { AccessContent } from './access.tsx';
import { codeStanding } from './approve-another.tsx';
import { approvalProblem, ApproveDevice } from './approve-device.tsx';
import { NoticeRegion } from './patterns/notice.tsx';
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
  pairingCodes: [],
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
  <>
    <AccessContent isLatest read={read} view={{ kind: 'overview' }} />
    <NoticeRegion />
  </>
);

const text = () => document.body.textContent ?? '';
const buttons = () => [...document.querySelectorAll('button')].map((each) => each.textContent);
// The titles of the open dialogs, the outermost first.
const dialogs = () =>
  [...document.querySelectorAll('[role="dialog"][data-open]')].map(
    (dialog) =>
      document.querySelector(`#${CSS.escape(dialog.getAttribute('aria-labelledby') ?? '')}`)
        ?.textContent,
  );
const notices = () =>
  [...document.querySelectorAll('[data-slot="toast"]')].map((each) => each.textContent).join('');
// Presses the control that reads `name`, in the topmost dialog if one is open.
const press = async (name: string) => {
  const inDialog = [...document.querySelectorAll('[role="dialog"][data-open]')].at(-1);
  const found = [...(inDialog?.querySelectorAll('button') ?? [])].find(
    (each) => each.textContent?.trim() === name,
  );
  await userEvent.setup({ document }).click(found ?? control(name));
  await settle();
};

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
        return Response.json({
          change: { ...record('revoke_device'), detail: { pairingCodes: [] } },
        });
      },
    ),
    everywhere: true,
    paths: ['/access'],
  });
  await press('Revoke Desk Firefox');
  expect(dialogs()).toEqual(['Revoke this device?']);
  expect(control('Revoke Desk Firefox')).toBeDefined();
  expect(text()).not.toContain('only approved device');
  await press('Revoke device');
  expect(asked).toEqual([{ body: undefined, method: 'DELETE', path: '/devices/1' }]);
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('Desk Firefox revoked.');
  expect(buttons()).toEqual([]);
});

test('the question names the Pairing codes a device leaves waiting, and the notice the ones the Hub withdrew', async () => {
  const phone = { ...device('2', 'iPhone'), pairingCodes: ['laptop-1'] };
  const read = accessRead({ devices: [device('1', 'Desk Firefox'), phone] });
  await showRouted(page(read), {
    answer: answering(approvedAs('Desk Firefox'), () => {
      const expiresAt = '2026-12-22T12:10:00.000Z';
      const pairingCodes = ['laptop-1', 'nas-1'].map((system) => ({ expiresAt, id: '3', system }));
      return Response.json({ change: { ...record('revoke_device'), detail: { pairingCodes } } });
    }),
    everywhere: true,
    paths: ['/access'],
  });
  await press('Revoke Desk Firefox');
  expect(text()).not.toContain('Pairing code');
  await press('Cancel');
  await press('Revoke iPhone');
  expect(text()).toContain(
    'This also withdraws the Pairing code it issued for laptop-1. Systems already paired stay paired.',
  );
  await press('Revoke device');
  expect(notices()).toContain(
    'iPhone revoked. Its Pairing codes for laptop-1 and nas-1 are withdrawn.',
  );
});

test('revoking the last device warns that only the Hub’s command line can approve another', async () => {
  const last = accessRead({ devices: [device('1', 'Desk Firefox')] });
  await showRouted(page(last), { answer: approvedAs('Desk Firefox') });
  await userEvent.setup({ document }).click(control('Revoke Desk Firefox'));
  await settle();
  expect(text()).toContain('It is the only approved device.');
});

test('a browser revoked elsewhere learns it from its next change, and keeps the dialog without its button', async () => {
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
  await press('Rename iPhone');
  await fill(userEvent.setup({ document }), document.querySelector('input')!, 'Phone');
  await press('Save name');
  expect(dialogs()).toEqual(['Rename iPhone']);
  expect(text()).toContain('This browser is no longer approved, so nothing changed.');
  expect(document.querySelector('input')?.value).toBe('Phone');
  expect(buttons()).toEqual(['Close']);
  await press('Close');
  expect(dialogs()).toEqual([]);
  expect(control('Approve this device')).toBeDefined();
});

test('while the Hub is unreachable, the button that sends a form does nothing', async () => {
  let who = approvedAs('Desk Firefox');
  const { asked } = await showRouted(page(), {
    answer: answering(
      () => who(),
      () => {
        who = () => refusal(502, 'hub_unreachable');
        return refusal(502, 'hub_unreachable');
      },
    ),
  });
  await press('Rename iPhone');
  await fill(userEvent.setup({ document }), document.querySelector('input')!, 'Phone');
  await press('Save name');
  expect(text()).toContain('can’t reach the Hub, so nothing can be changed');
  await press('Save name');
  expect(asked).toHaveLength(1);
});

test('a rename opens over its row, keeps a refused draft with the reason at the field, and closes once made', async () => {
  let refuses = true;
  const { asked } = await showRouted(page(), {
    answer: answering(approvedAs('Desk Firefox'), () =>
      refuses
        ? refusal(409, 'name_taken')
        : Response.json({ change: record('rename_device'), device: { id: '2', name: 'Phone' } }),
    ),
  });
  const user = userEvent.setup({ document });
  await press('Rename iPhone');
  expect(dialogs()).toEqual(['Rename iPhone']);
  expect(control('Rename iPhone')).toBeDefined();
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
  refuses = false;
  await fill(user, input, 'Phone');
  await press('Save name');
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('iPhone is now Phone.');
});

const issuing = () =>
  Response.json({
    approvalCode: { code: '7K3M-Q9XA', expiresAt: '2026-12-22T12:10:00.000Z', id: '5' },
    change: record('issue_approval_code'),
  });
const WAITING = { expiresAt: NOW + 600_000, id: '5', issuer: { kind: 'cli' } as const };

test('a waiting code can be shown again, and withdrawing it is a question over its dialog', async () => {
  const { asked } = await showRouted(page(accessRead({ now: NOW + 1, waiting: [WAITING] })), {
    answer: answering(approvedAs('Desk Firefox'), ({ method }) =>
      method === 'POST' ? issuing() : Response.json({ change: record('withdraw_approval_code') }),
    ),
  });
  expect(buttons()).not.toContain('Show code');
  await press('Approve another device');
  expect(dialogs()).toEqual(['Approve another device']);
  expect(text()).toContain('7K3M-Q9XA');
  await press('Done');
  expect(dialogs()).toEqual([]);

  await press('Show code');
  expect(text()).toContain('7K3M-Q9XA');
  await press('Withdraw code');
  expect(dialogs()).toEqual(['Approve another device', 'Withdraw this code?']);
  await userEvent.setup({ document }).keyboard('{Escape}');
  await settle();
  expect(dialogs()).toEqual(['Approve another device']);
  await press('Withdraw code');
  await press('Withdraw code');
  expect(asked.at(-1)).toEqual({ body: undefined, method: 'DELETE', path: '/approval-codes/5' });
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('Approval code withdrawn.');
  expect(buttons()).not.toContain('Show code');
});

// Issues a code, asks to withdraw it, and has another device withdraw it meanwhile.
const loseCode = async (answer: Answer) => {
  const shown: { read?: (read: AccessRead) => void } = {};
  function Page() {
    const [read, setRead] = useState(accessRead({ now: NOW + 1, waiting: [WAITING] }));
    shown.read = setRead;
    return page(read);
  }
  await showRouted(<Page />, {
    answer: answering(approvedAs('Desk Firefox'), answer),
  });
  await press('Approve another device');
  await press('Withdraw code');
  expect(dialogs()).toEqual(['Approve another device', 'Withdraw this code?']);
  shown.read?.(accessRead({ now: NOW + 2 }));
  await settle();
};

test('a question about a code that is gone never comes back for the next one', async () => {
  const next = { code: '9ABC-DEFG', expiresAt: '2026-12-22T12:10:00.000Z', id: '6' };
  const answers = [
    issuing(),
    Response.json({
      approvalCode: next,
      change: { ...record('issue_approval_code'), at: '2026-12-22T12:01:00.000Z' },
    }),
  ];
  await loseCode(() => answers.shift()!);
  expect(dialogs()).toEqual(['Approve another device']);
  await press('Issue another code');
  expect(text()).toContain('9ABC-DEFG');
  expect(dialogs()).toEqual(['Approve another device']);
});

test('Done waits while another code is issued, so a refusal is read where it was asked for', async () => {
  const answer = Promise.withResolvers<Response>();
  let isFirst = true;
  await loseCode(() => {
    if (isFirst) {
      isFirst = false;
      return issuing();
    }
    return answer.promise;
  });
  await press('Issue another code');
  await press('Done');
  answer.resolve(refusal(409, 'conflict'));
  await settle();
  expect(dialogs()).toEqual(['Approve another device']);
  expect(text()).toContain('Refused: conflict.');
  await press('Done');
  expect(dialogs()).toEqual([]);
});

test('a code the Hub did not issue is said in a notice, since no dialog is open', async () => {
  await showRouted(page(), {
    answer: answering(approvedAs('Desk Firefox'), () => refusal(409, 'conflict')),
  });
  await press('Approve another device');
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('Refused: conflict.');
});

test('a Hub from before approved devices says so, not that there are none', async () => {
  await showRouted(<AccessContent isLatest read={undefined} view={{ kind: 'overview' }} />);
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
  pairingCodes: [],
});

const CLIENTS = [client('2', 'home-provisioner'), client('1', 'maintenance-agent', ['silence'])];

// Access as its layout route keeps it: mounted while the address names one
// client, then another.
let refresh: (clients: AccessClient[]) => void;
function ClientsPage() {
  const { pathname } = useLocation();
  const [clients, setClients] = useState(CLIENTS);
  refresh = setClients;
  const id = /^\/access\/clients\/(\d+)$/u.exec(pathname)?.[1];
  return (
    <>
      <AccessContent
        isLatest
        read={accessRead({ clients })}
        view={id === undefined ? { kind: 'overview' } : { id, kind: 'client' }}
      />
      <NoticeRegion />
    </>
  );
}

const openClientAs = (who: () => Response, answer: Answer, { id = '1' }: { id?: string } = {}) =>
  showRouted(<ClientsPage />, {
    answer: answering(who, answer),
    everywhere: true,
    paths: [`/access/clients/${id}`],
  });

const openClient = (answer: Answer, options?: Parameters<typeof openClientAs>[2]) =>
  openClientAs(approvedAs('Desk Firefox'), answer, options);

// The names of the grants ticked in the open editor.
const ticked = () =>
  [...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')].map(
    (box) => box.closest('li')?.querySelector('label')?.textContent,
  );
const tick = async (label: string) => {
  const found = [...document.querySelectorAll('label')].find((each) => each.textContent === label);
  await userEvent.setup({ document }).click(found!);
  await settle();
};
// What the page says with no dialog in the way.
const under = () => document.querySelector('#clients')?.textContent;

test('grants are changed in an editor, whose draft outlives a lost answer and closing it, until the Hub has them', async () => {
  let refuses = true;
  const { asked } = await openClient(() =>
    refuses
      ? refusal(502, 'hub_unreachable')
      : Response.json({
          change: record('set_client_grants'),
          client: { grants: ['silence', 'unpair'], id: '1', name: 'maintenance-agent' },
        }),
  );
  await press('Change grants');
  expect(dialogs()).toEqual(['Grants of maintenance-agent']);
  expect(ticked()).toEqual(['Silence Systems']);
  const before = under();
  await tick('Unpair Systems');
  expect(dialogText()).toContain('1 grant not saved');
  expect(under()).toBe(before);

  await press('Save grants');
  expect(asked).toEqual([
    { body: { added: ['unpair'], removed: [] }, method: 'PUT', path: '/clients/1/grants' },
  ]);
  expect(dialogText()).toContain('may or may not have happened');
  await press('Close');
  expect(under()).toContain('1 grant not saved');
  // The page keeps showing what the Hub holds.
  expect(under()).toContain('maintenance-agentNever used · 1 grant');

  const left = under();
  await press('Change grants');
  expect(under()).toBe(left);
  expect(ticked()).toEqual(['Silence Systems', 'Unpair Systems']);
  refuses = false;
  await press('Save grants');
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain('Grants of maintenance-agent saved.');
  expect(under()).not.toContain('not saved');
});

test('a new client’s token shows in a dialog of its own, only once, over the client’s page', async () => {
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
  await press('Add client');
  expect(dialogs()).toEqual(['Add a client']);
  await fill(user, document.querySelector('input')!, 'deploy-agent');
  await user.keyboard('{Enter}');
  await settle();
  expect(asked).toEqual([{ body: { name: 'deploy-agent' }, method: 'POST', path: '/clients' }]);
  expect(router.state.location.href).toBe('/access/clients/3');
  // The page has not read the client yet, and its token shows all the same.
  expect(dialogs()).toEqual(['Token for deploy-agent']);
  expect(text()).toContain('token-shown-once');
  expect(text()).not.toContain('No client is at this address.');

  await press('Done');
  expect(dialogs()).toEqual([]);
  expect(text()).not.toContain('token-shown-once');
  await router.navigate({ params: { clientId: '4' }, to: '/access/clients/$clientId' });
  await settle();
  expect(text()).toContain('No client is at this address.');
});

const dialogText = () =>
  [...document.querySelectorAll('[role="dialog"][data-open]')].at(-1)?.textContent;

test('a save names only what this browser changed, so it never gives back what another device just removed', async () => {
  const { asked } = await openClient(() =>
    Response.json({
      change: record('set_client_grants'),
      client: { grants: ['unpair'], id: '1', name: 'maintenance-agent' },
    }),
  );
  // Another device removes the purge once this page has read the client.
  refresh([client('1', 'maintenance-agent', ['silence', 'purge_transcripts'])]);
  await press('Change grants');
  await tick('Unpair Systems');
  await tick('Silence Systems');
  await press('Save grants');
  expect(asked).toEqual([
    { body: { added: ['unpair'], removed: ['silence'] }, method: 'PUT', path: '/clients/1/grants' },
  ]);
});

test('a Hub too old to add and remove grants is said to need an upgrade, and the draft stays', async () => {
  const { asked } = await openClient(() => refusal(400, 'invalid_request'));
  await press('Change grants');
  await tick('Unpair Systems');
  await press('Save grants');
  expect(asked).toHaveLength(1);
  expect(dialogText()).toContain(
    'This Hub version cannot do that, so nothing changed. Upgrade the Hub.',
  );
  expect(dialogText()).toContain('1 grant not saved');
  expect(ticked()).toEqual(['Silence Systems', 'Unpair Systems']);
});

test('what another device changes is never this browser’s to save', async () => {
  await openClient(() => new Response());
  await press('Change grants');
  await tick('Unpair Systems');
  refresh([client('1', 'maintenance-agent', ['unpair'])]);
  await settle();
  expect(ticked()).toEqual(['Unpair Systems']);
  expect(dialogText()).not.toContain('not saved');
  refresh([client('1', 'maintenance-agent')]);
  await settle();
  expect(dialogText()).not.toContain('not saved');
});

test('without a client in the address, a newer one never takes the place of the one shown', async () => {
  await showRouted(<ClientsPage />, { answer: approvedAs('Desk Firefox') });
  refresh([client('3', 'deploy-agent'), ...CLIENTS]);
  await settle();
  expect(document.querySelector('h3')?.textContent).toBe('home-provisioner');
});

test('a replaced token shows on its own, and a refused or lost replacement stays in the question', async () => {
  const answers = [
    () => refusal(409, 'conflict'),
    () => refusal(503, 'unavailable'),
    () =>
      Response.json({
        change: record('replace_client_token'),
        client: { grants: [], id: '1', name: 'maintenance-agent' },
        token: 'token-shown-once',
      }),
  ];
  await openClient(() => answers.shift()!());
  await press('Replace token');
  await press('Replace token');
  expect(dialogs()).toEqual(['Replace the token of maintenance-agent?']);
  expect(dialogText()).toContain('Refused: conflict.');
  await press('Replace token');
  expect(dialogText()).toContain('may or may not have happened');
  await press('Replace token');
  expect(dialogs()).toEqual(['Token for maintenance-agent']);
  expect(dialogText()).toContain('token-shown-once');
  // This Hub records no Pairing codes, so it is one that leaves them working.
  expect(dialogText()).toContain(
    'This Hub version did not withdraw the Pairing codes maintenance-agent issued.',
  );
});

const ISSUER = { ...client('1', 'deploy-agent', ['pairing_codes']), pairingCodes: ['laptop-1'] };
const withdrawn = {
  pairingCodes: [{ expiresAt: '2026-12-22T12:10:00.000Z', id: '3', system: 'laptop-1' }],
};

test('replacing a token names the Pairing codes that go with it, before and beside the new one', async () => {
  await openClient(() =>
    Response.json({
      change: { ...record('replace_client_token'), detail: withdrawn },
      client: { grants: ['pairing_codes'], id: '1', name: 'deploy-agent' },
      token: 'token-shown-once',
    }),
  );
  await press('Replace token');
  expect(dialogText()).not.toContain('Pairing code');
  await press('Cancel');
  refresh([ISSUER]);
  await settle();
  await press('Replace token');
  expect(dialogText()).toContain(
    'The Pairing code it issued for laptop-1 is withdrawn. Systems already paired stay paired.',
  );
  await press('Replace token');
  expect(dialogs()).toEqual(['Token for deploy-agent']);
  expect(dialogText()).toContain('Its Pairing code for laptop-1 is withdrawn.');
});

test('clearing the grant to issue Pairing codes names the ones that saving withdraws, and the notice the ones it did', async () => {
  await openClient(() =>
    Response.json({
      change: {
        ...record('set_client_grants'),
        detail: { added: [], removed: ['pairing_codes'], ...withdrawn },
      },
      client: { grants: [], id: '1', name: 'deploy-agent' },
    }),
  );
  refresh([ISSUER]);
  await settle();
  await press('Change grants');
  expect(dialogText()).not.toContain('Saving withdraws');
  await tick('Issue and withdraw Pairing codes');
  expect(dialogText()).toContain(
    'Saving withdraws the Pairing code it issued for laptop-1. Systems already paired stay paired.',
  );
  await press('Save grants');
  expect(notices()).toContain(
    'Grants of deploy-agent saved. Its Pairing code for laptop-1 is withdrawn.',
  );
});

test('a revoked client leaves for the lists, and a lost answer keeps the question though the client is gone', async () => {
  let isLost = true;
  const { router } = await openClient(() => {
    refresh([CLIENTS[0]!]);
    // This Hub records no Pairing codes, so it is one that leaves them working.
    return isLost
      ? refusal(502, 'hub_unreachable')
      : Response.json({ change: record('revoke_client') });
  });
  await press('Revoke client');
  await press('Revoke client');
  expect(dialogs()).toEqual(['Revoke maintenance-agent?']);
  expect(dialogText()).toContain('may or may not have happened');
  isLost = false;
  await press('Revoke client');
  expect(dialogs()).toEqual([]);
  expect(router.state.location.pathname).toBe('/access');
  expect(notices()).toContain('maintenance-agent revoked.');
  expect(notices()).toContain(
    'This Hub version did not withdraw the Pairing codes maintenance-agent issued.',
  );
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
  await press('Change grants');
  const lists = [...document.querySelectorAll('[role="dialog"] ul[aria-describedby]')];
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

  await tick('Purge transcripts');
  expect(dialogText()).toContain('1 grant not saved');
  await press('Save grants');
  expect(asked).toEqual([
    {
      body: { added: ['purge_transcripts'], removed: [] },
      method: 'PUT',
      path: '/clients/1/grants',
    },
  ]);
});

test('a reader sees what each client may change, and no token or control', async () => {
  await showRouted(<ClientsPage />, { answer: reader, paths: ['/here'] });
  expect(text()).toContain('Silence Systems: not allowed');
  expect(buttons()).toEqual([]);
});

// Ticks a second grant, then saves it as the Hub begins to answer `after`.
const saveAs = async (after: () => Response) => {
  let who = approvedAs('Desk Firefox');
  await openClientAs(() => who(), after);
  await press('Change grants');
  await tick('Unpair Systems');
  who = after;
  await press('Save grants');
};

test('a draft stays a draft while the Hub is away, in boxes that nobody can tick', async () => {
  await saveAs(() => refusal(502, 'hub_unreachable'));
  expect(document.activeElement?.textContent).toBe('Save grants');
  expect(ticked()).toEqual(['Silence Systems', 'Unpair Systems']);
  expect(document.querySelectorAll('[role="checkbox"][aria-disabled="true"]')).toHaveLength(12);
  expect(dialogText()).toContain('1 grant not saved');
});

test('a browser revoked with a draft keeps it in the editor without Save, over the grants the Hub holds', async () => {
  await saveAs(() => refusal(401, 'unauthorized'));
  expect(dialogText()).toContain('no longer approved');
  expect(ticked()).toEqual(['Silence Systems', 'Unpair Systems']);
  expect(buttons()).not.toContain('Save grants');
  await press('Close');
  expect(under()).toContain('Unpair Systems: not allowed');
  expect(under()).not.toContain('not saved');
  expect(buttons()).toEqual([]);
});
