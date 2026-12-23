// The patterns that carry a change, driven by keyboard, pointer and the
// test-only agent. They live beside the primitives because only this directory
// may import the agent bridge.
import { afterEach, beforeAll, expect, mock, test } from 'bun:test';

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { useRef, useState } from 'react';

import { operatorSession } from '../../lib/operator.ts';
import type { Sent } from '../../lib/operator.ts';
import { OperatorControl, OperatorProvider } from '../operator.tsx';
import { Confirmation, useConfirmation } from '../patterns/confirmation.tsx';
import { AskBar } from '../patterns/list-inspector.tsx';
import { codeExpiry, codeLeft, ShownOnce } from '../patterns/shown-once.tsx';
import { TextField } from '../patterns/text-field.tsx';
import { BUTTON_LOOKS } from './button-look.ts';
import { settle, show, useDocument } from './test-dom.ts';

useDocument();

let agent: ReturnType<typeof createAgent>;
beforeAll(() => {
  agent = createAgent();
});
afterEach(() => {
  Reflect.deleteProperty(document, 'execCommand');
});

const user = () => userEvent.setup({ document });
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (each) => each.textContent?.trim() === name,
  );
const said = () =>
  [...document.querySelectorAll('[role="status"]')].map((each) => each.textContent).join('');

const REFUSED: Sent<null> = {
  code: 'conflict',
  error: 'server-2 was paired again.',
  kind: 'refused',
  retryAfterS: undefined,
};

// Two rows that each ask before a change, and a heading that outlives both.
function TwoRows({ confirm }: { confirm: (subject: string) => Promise<Sent<null>> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [rows, setRows] = useState(['server-1', 'server-2']);
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        Systems
      </h2>
      {rows.map((name) => (
        <Row
          confirm={() => confirm(name)}
          heading={heading}
          key={name}
          name={name}
          onDone={() => setRows(rows.filter((row) => row !== name))}
        />
      ))}
    </>
  );
}

function Row({
  confirm,
  heading,
  name,
  onDone,
}: {
  confirm: () => Promise<Sent<null>>;
  heading: React.RefObject<HTMLHeadingElement | null>;
  name: string;
  onDone: () => void;
}) {
  const asked = useConfirmation();
  return (
    <>
      <button {...asked.trigger}>Unpair {name}</button>
      <Confirmation
        asked={asked}
        changes={['Its token stops working.']}
        confirm={`Confirm ${name}`}
        onConfirm={confirm}
        onDone={onDone}
        returnTo={heading}
        stays={['Its history.']}
        title={`Unpair ${name}?`}
      />
    </>
  );
}

const groups = () =>
  [...document.querySelectorAll('[role="group"]')].map(
    (group) =>
      document.querySelector(`#${CSS.escape(group.getAttribute('aria-labelledby') ?? '')}`)
        ?.textContent,
  );

test('one confirmation is open at a time, it takes focus, and Escape or Cancel gives focus back', async () => {
  show(<TwoRows confirm={() => Promise.resolve(REFUSED)} />);
  const keyboard = user();
  button('Unpair server-1')?.focus();
  await keyboard.keyboard('{Enter}');
  await settle();
  expect(groups()).toEqual(['Unpair server-1?']);
  expect(document.activeElement?.textContent).toBe('Unpair server-1?');
  expect(button('Unpair server-1')?.getAttribute('aria-expanded')).toBe('true');

  await keyboard.click(button('Unpair server-2')!);
  await settle();
  expect(groups()).toEqual(['Unpair server-2?']);

  await keyboard.keyboard('{Escape}');
  await settle();
  expect(groups()).toEqual([]);
  expect(document.activeElement?.textContent).toBe('Unpair server-2');
});

function Release() {
  const asked = useConfirmation();
  return (
    <>
      <button {...asked.trigger}>Release</button>
      <Confirmation
        asked={asked}
        confirm="Release the lock"
        isDestructive={false}
        onConfirm={() => Promise.resolve(REFUSED)}
        title="Release it?"
      />
    </>
  );
}

test('only a destructive change is confirmed with a red button', async () => {
  show(
    <>
      <Release />
      <TwoRows confirm={() => Promise.resolve(REFUSED)} />
    </>,
  );
  const pointer = user();
  await pointer.click(button('Release')!);
  await settle();
  expect(button('Release the lock')?.className).toContain(BUTTON_LOOKS.primary);
  await pointer.click(button('Unpair server-1')!);
  await settle();
  expect(button('Confirm server-1')?.className).toContain(BUTTON_LOOKS.danger);
});

test('a confirmation sends once, holds its buttons, and keeps a refusal beside them', async () => {
  const answer = Promise.withResolvers<Sent<null>>();
  const confirm = mock((_name: string) => answer.promise);
  show(<TwoRows confirm={confirm} />);
  const pointer = user();
  await pointer.click(button('Unpair server-2')!);
  await settle();
  await pointer.click(button('Confirm server-2')!);
  await pointer.click(button('Cancel')!);
  await pointer.click(button('Confirm server-2')!);
  expect(confirm.mock.calls).toEqual([['server-2']]);
  expect(button('Confirm server-2')?.getAttribute('aria-disabled')).toBe('true');
  expect(said()).toBe('Waiting for the Hub…');

  answer.resolve(REFUSED);
  await settle();
  expect(groups()).toEqual(['Unpair server-2?']);
  expect(said()).toBe('server-2 was paired again.');
  expect(document.activeElement?.textContent).toBe('Confirm server-2');
});

test('an answer that comes back after another question opened shows with its own, and not once it is asked afresh', async () => {
  const answer = Promise.withResolvers<Sent<null>>();
  show(<TwoRows confirm={() => answer.promise} />);
  const pointer = user();
  await pointer.click(button('Unpair server-2')!);
  await settle();
  await pointer.click(button('Confirm server-2')!);
  await pointer.click(button('Unpair server-1')!);
  await settle();
  answer.resolve(REFUSED);
  await settle();
  expect(groups()).toEqual(['Unpair server-2?']);
  expect(said()).toBe('server-2 was paired again.');

  await pointer.click(button('Cancel')!);
  await settle();
  await pointer.click(button('Unpair server-2')!);
  await settle();
  expect(groups()).toEqual(['Unpair server-2?']);
  expect(said()).toBe('');
});

test('a confirmed change closes the question and moves focus off the row it removes', async () => {
  show(<TwoRows confirm={() => Promise.resolve({ answer: null, kind: 'done' })} />);
  const pointer = user();
  await pointer.click(button('Unpair server-2')!);
  await settle();
  await pointer.click(button('Confirm server-2')!);
  await settle();
  expect(groups()).toEqual([]);
  expect(button('Unpair server-2')).toBeUndefined();
  expect(document.activeElement?.textContent).toBe('Systems');
});

// A question whose buttons stand in a bar of their own, and which hands a refusal on.
function Shorten({
  confirm,
  settlesMs = 0,
}: {
  confirm: () => Promise<Sent<null>>;
  settlesMs?: number;
}) {
  const asked = useConfirmation();
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  const [refusal, setRefusal] = useState('');
  return (
    <>
      <button {...asked.trigger}>Keep 7 days…</button>
      <p id="refusal">{refusal}</p>
      <Confirmation
        asked={asked}
        changes={['40 samples']}
        changesTitle="Deleted"
        confirm="Delete and keep 7 days"
        foot={foot}
        lead={<p>Nothing brings them back.</p>}
        onConfirm={confirm}
        onRefused={(sent) => setRefusal(sent.kind)}
        settlesMs={settlesMs}
        title="Keep 7 days?"
      />
      <div id="bar">
        <AskBar ref={setFoot} />
      </div>
    </>
  );
}

test('a question can put its buttons in an inspector’s foot, and hand a refusal to the feature', async () => {
  show(<Shorten confirm={() => Promise.resolve(REFUSED)} />);
  const pointer = user();
  await pointer.click(button('Keep 7 days…')!);
  await settle();
  const group = document.querySelector('[role="group"]')!;
  expect(group.textContent).toBe('Keep 7 days?Nothing brings them back.Deleted40 samples');
  expect(document.querySelector('#bar')?.textContent).toBe('Delete and keep 7 daysCancel');

  // Escape is heard from the buttons as well, though they stand elsewhere.
  button('Delete and keep 7 days')?.focus();
  await pointer.keyboard('{Escape}');
  await settle();
  expect(groups()).toEqual([]);
  expect(document.activeElement?.textContent).toBe('Keep 7 days…');

  await pointer.click(button('Keep 7 days…')!);
  await settle();
  await pointer.click(button('Delete and keep 7 days')!);
  await settle();
  expect(groups()).toEqual([]);
  expect(document.querySelector('#refusal')?.textContent).toBe('refused');
});

test('a press that comes with the question does not answer it', async () => {
  const confirm = mock(() => Promise.resolve(REFUSED));
  show(<Shorten confirm={confirm} settlesMs={60_000} />);
  const pointer = user();
  await pointer.click(button('Keep 7 days…')!);
  await settle();
  await pointer.click(button('Delete and keep 7 days')!);
  await settle();
  expect(confirm).not.toHaveBeenCalled();
  expect(groups()).toEqual(['Keep 7 days?']);
});

test('a value shown once takes focus, and Copy says so without showing the value again', async () => {
  const pointer = user();
  show(<ShownOnce kind="token" label="Token for agent" value="token-1" />);
  await settle();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Token for agent');
  await pointer.click(button('CopyCopied') ?? document.querySelector('button')!);
  await settle();
  expect(await navigator.clipboard.readText()).toBe('token-1');
  expect(said()).toBe('Copied');
});

test('without a clipboard, Copy copies the selected command, or leaves it selected and says so', async () => {
  const pointer = user();
  Reflect.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  const copied: string[] = [];
  let allowed = true;
  Reflect.set(document, 'execCommand', () => {
    copied.push(String(getSelection()));
    return allowed;
  });
  show(<ShownOnce command="pair 7K3M-Q9XA" kind="code" label="Code" value="7K3M-Q9XA" />);
  const copy = document.querySelector('button')!;
  await pointer.click(copy);
  await settle();
  expect(copied).toEqual(['pair 7K3M-Q9XA']);
  expect(said()).toBe('Copied');

  allowed = false;
  await pointer.click(copy);
  await settle();
  expect(said()).toBe('Not copied. The text is selected: copy it from there.');
  expect(String(getSelection())).toBe('pair 7K3M-Q9XA');
});

test('a code counts down its own life, whatever this device’s clock says', () => {
  const expiry = codeExpiry(
    { expiresAt: '2026-12-22T12:10:00Z', issuedAt: '2026-12-22T12:00:00Z' },
    5000,
  );
  expect(expiry).toEqual({ at: Date.UTC(2026, 11, 22, 12, 10), here: 605_000 });
  expect([600_000, 591_000, 60_000, 59_001, 51_000, 0, -5].map(codeLeft)).toEqual([
    '10 min 0 s',
    '9 min 51 s',
    '1 min 0 s',
    '1 min 0 s',
    '51 s',
    '0 s',
    '0 s',
  ]);
  show(<ShownOnce expiry={{ at: 0, here: 0 }} kind="code" label="Code" value="7K3M-Q9XA" />);
  expect(document.body.textContent).toContain('Expired. Issue another code.');
});

function Name() {
  const [value, setValue] = useState('');
  return (
    <TextField
      error={value === 'bad' ? 'Give another name.' : undefined}
      hint="Shown in Access."
      label="Name"
      onChange={setValue}
      value={value}
    />
  );
}

test('a text field is filled by its label, and an error replaces the hint and describes it', async () => {
  show(<Name />);
  const input = document.querySelector('input')!;
  const described = () =>
    (input.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent)
      .join('');
  expect(described()).toBe('Shown in Access.');
  const result = await agent.act({ steps: [{ action: 'setValue', args: ['bad'], ref: 'Name' }] });
  await settle();
  expect(result.ok, result.error?.message).toBe(true);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(described()).toBe('Give another name.');
});

const control = (operation: string) => (
  <OperatorControl operation={operation}>
    {(blocked) => (
      <button disabled={blocked !== undefined} title={blocked} type="button">
        {operation}
      </button>
    )}
  </OperatorControl>
);

test('a control asks the Hub once, is absent for a reader, and is disabled with the reason while the Hub is away', async () => {
  const answers = {
    approved: () =>
      Response.json({
        caller: { id: '1', kind: 'device', name: 'iPhone' },
        operations: ['set_silence'],
      }),
    away: () => Response.json({ code: 'hub_unreachable', error: 'x' }, { status: 502 }),
    reader: () => Response.json({ caller: null, operations: [] }),
  };
  const controls = async (kind: keyof typeof answers) => {
    const ask = mock(() => Promise.resolve(answers[kind]()));
    const session = operatorSession({
      fetch: ask,
      memory: { read: () => (kind === 'away' ? ['set_silence'] : []), write: () => {} },
      reread: () => {},
    });
    const root = createRootRoute({
      component: () => (
        <OperatorProvider session={session}>
          {control('set_silence')}
          {control('unpair_system')}
        </OperatorProvider>
      ),
    });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ['/'] }),
      routeTree: root,
    });
    await router.load();
    const container = show(<RouterProvider router={router} />);
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    return [...container.querySelectorAll('button')].map((each) => [
      each.textContent,
      each.disabled,
      each.title.includes('can’t reach the Hub'),
    ]);
  };
  expect(await controls('reader')).toEqual([]);
  expect(await controls('approved')).toEqual([['set_silence', false, false]]);
  expect(await controls('away')).toEqual([['set_silence', true, true]]);
});

function LimitField() {
  const [value, setValue] = useState('92');
  const isDraft = value !== '92';
  return (
    <TextField
      error={value === '88' ? 'Too close to the warning' : undefined}
      fact={isDraft ? 'active: 92%' : undefined}
      isDraft={isDraft}
      label="Alert"
      onChange={setValue}
      unit="%"
      value={value}
    />
  );
}

test('an agent sets a setting by its label, and the field then says its unit, the active value and what is wrong', async () => {
  show(<LimitField />);
  await settle();
  const typed = await agent.act({ steps: [{ action: 'setValue', args: ['88'], ref: 'Alert' }] });
  await settle();
  expect(typed.ok, typed.error?.message).toBe(true);
  const input = document.querySelector('input')!;
  expect(input.value).toBe('88');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const described = (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual(expect.arrayContaining(['%', 'active: 92%']));
  expect(described.join(' ')).toContain('Too close to the warning');
});
