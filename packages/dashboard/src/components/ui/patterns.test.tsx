// The shared patterns and the Services filters, driven the way a person and a
// test-only agent would. They live beside the primitives because only this
// directory may import UI SDK, and the agent bridge stays in tests.
import { beforeAll, describe, expect, mock, test } from 'bun:test';

import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { useState } from 'react';

import type { ServiceFilters, ServiceSummary } from '../../lib/services.ts';
import { ActiveFilters } from '../patterns/active-filters.tsx';
import { ExclusiveChoice } from '../patterns/exclusive-choice.tsx';
import { TopBarPanel } from '../patterns/top-bar-panel.tsx';
import { ActiveServiceFilters, ServicesFilters } from '../service-filters.tsx';
import { settle, show, useDocument } from './test-dom.ts';

useDocument();

// One bridge per file, made once the document exists. It remembers what
// earlier tests removed as off the page.
let agent: ReturnType<typeof createAgent>;
beforeAll(() => {
  agent = createAgent();
});
const visible = () => agent.snapshot().filter((entry) => !entry.offPage);

const row = (
  name: string,
  status: ServiceSummary['status'],
  system = 'server-1',
  restarted = false,
) =>
  ({
    downSince: undefined,
    lastKnownAt: undefined,
    latestStopAt: undefined,
    name,
    restarted,
    status,
    system,
    update: undefined,
    version: '1.0.0',
  }) satisfies ServiceSummary;

const ROWS = [
  row('api', 'down'),
  row('worker', 'up', 'server-1', true),
  row('cache', 'unknown', 'laptop-1'),
  row('web', 'up', 'a-system-with-a-very-long-name-that-wraps-on-a-phone'),
];

// Focus returning to Filter after a close is checked in a real browser by
// scripts/check-controls.ts: this DOM refuses focus while the page is inert.

// The Services page's part: the URL's filters, committed only on Apply.
function Services({ onChange }: { onChange: (filters: ServiceFilters) => void }) {
  const [filters, setFilters] = useState<ServiceFilters>({ status: [], system: [] });
  return (
    <>
      <ServicesFilters
        filters={filters}
        onChange={(next) => {
          setFilters(next);
          onChange(next);
        }}
        rows={ROWS}
      />
      <ActiveServiceFilters filters={filters} onChange={setFilters} />
    </>
  );
}

const byText = (text: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLElement>('button')].find(
    (button) => button.textContent?.replaceAll(/\s+/gu, ' ').trim() === text,
  );
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const trigger = () => document.querySelector<HTMLElement>('[aria-haspopup="dialog"]');

describe('ExclusiveChoice', () => {
  const SHOW = [
    { label: 'Everything', value: 'everything' },
    { label: 'Main conversation', value: 'main' },
  ] as const;

  test('reports the typed value a person or an agent chooses', async () => {
    const onChange = mock((_value: 'everything' | 'main') => {});
    function Choice() {
      const [value, setValue] = useState<'everything' | 'main'>('everything');
      return (
        <ExclusiveChoice
          label="Show"
          onChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          options={SHOW}
          value={value}
        />
      );
    }
    show(<Choice />);
    await userEvent.setup({ document }).click(byText('Main conversation')!);
    expect(onChange.mock.calls).toEqual([['main']]);
    const result = await agent.act({
      steps: [{ action: 'setValue', args: ['Everything'], ref: 'Show' }],
    });
    await settle();
    expect(result.ok, result.error?.message).toBe(true);
    expect(onChange.mock.calls).toEqual([['main'], ['everything']]);
  });

  test('options that need explaining are one radio group with a hint on each, and the arrow keys choose', async () => {
    const onChange = mock((_value: 'list' | 'off') => {});
    function Choice() {
      const [value, setValue] = useState<'list' | 'off'>('list');
      return (
        <ExclusiveChoice
          label="Fetch from"
          onChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          options={[
            { hint: 'Fetched once a day.', label: 'A list', value: 'list' },
            { hint: 'Prices stay as they are.', label: 'Off', value: 'off' },
          ]}
          value={value}
        />
      );
    }
    show(<Choice />);
    const radios = [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
    const describedBy = radios[1]?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('Prices stay as they are.');
    radios[0]?.focus();
    await userEvent.setup({ document }).keyboard('{ArrowDown}');
    await settle();
    expect(onChange.mock.calls).toEqual([['off']]);
    expect(radios[1]?.getAttribute('aria-checked')).toBe('true');
  });
});

describe('Services filter dialog', () => {
  test('opens from Filter with focus inside, and Escape cancels', async () => {
    const onChange = mock((_filters: ServiceFilters) => {});
    show(<Services onChange={onChange} />);
    const user = userEvent.setup({ document });
    await user.click(trigger()!);
    await settle();
    expect(dialog()?.getAttribute('aria-modal')).toBe('true');
    expect(dialog()?.contains(document.activeElement)).toBe(true);
    await user.click(byText('Down 1', dialog()!)!);
    await user.keyboard('{Escape}');
    await settle();
    expect(dialog()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  test('Cancel discards the draft and Apply commits it', async () => {
    const onChange = mock((_filters: ServiceFilters) => {});
    show(<Services onChange={onChange} />);
    const user = userEvent.setup({ document });
    await user.click(trigger()!);
    await settle();
    await user.click(byText('Down 1', dialog()!)!);
    expect(byText('Show 1 Service', dialog()!)).toBeDefined();
    await user.click(byText('Clear all', dialog()!)!);
    expect(byText('Show 4 Services', dialog()!)).toBeDefined();
    await user.click(byText('Down 1', dialog()!)!);
    await user.click(byText('Cancel', dialog()!)!);
    await settle();
    expect(onChange).not.toHaveBeenCalled();

    await user.click(trigger()!);
    await settle();
    expect(byText('Down 1', dialog()!)?.getAttribute('aria-pressed')).toBe('false');
    await user.click(byText('Down 1', dialog()!)!);
    // Beside Down, laptop-1 matches nothing, and stays readable and choosable.
    await user.click(byText('laptop-1 0', dialog()!)!);
    expect(byText('Show 0 Services', dialog()!)).toBeDefined();
    await user.click(byText('Show 0 Services', dialog()!)!);
    await settle();
    expect(onChange.mock.calls).toEqual([[{ status: ['down'], system: ['laptop-1'] }]]);
    expect(dialog()).toBeNull();
  });

  test('keeps zero-count choices operable and long names whole', async () => {
    show(<Services onChange={() => {}} />);
    await userEvent.setup({ document }).click(trigger()!);
    await settle();
    const updates = byText('Updates 0', dialog()!);
    expect(updates?.hasAttribute('disabled')).toBe(false);
    expect(updates?.className).not.toContain('opacity');
    expect(
      byText('a-system-with-a-very-long-name-that-wraps-on-a-phone 1', dialog()!),
    ).toBeDefined();
  });

  test('an agent opens Filter, chooses by name and applies', async () => {
    const onChange = mock((_filters: ServiceFilters) => {});
    show(<Services onChange={onChange} />);
    const open = await agent.act({ steps: [{ action: 'press', ref: 'Filter' }] });
    await settle();
    expect(open.ok, open.error?.message).toBe(true);
    const names = visible().map((entry) => entry.label);
    for (const name of ['Filter Services', 'Status', 'System']) {
      expect(names, `${name} is missing`).toContain(name);
    }
    for (const entry of visible()) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    }
    const status = visible().find((entry) => entry.label === 'Status');
    expect(status?.actions).toContain('setValue');
    // Each choice is a toggle named by its words and count.
    expect(names).toContain('Down 1');
    const chosen = await agent.act({
      steps: [{ action: 'setPressed', args: [true], ref: 'Down 1' }],
    });
    await settle();
    expect(chosen.ok, chosen.error?.message).toBe(true);
    const applied = await agent.act({
      steps: [{ action: 'press', args: ['Show 1 Service'], ref: 'Filter Services' }],
    });
    await settle();
    expect(applied.ok, applied.error?.message).toBe(true);
    expect(onChange.mock.calls).toEqual([[{ status: ['down'], system: [] }]]);
  });
});

describe('ActiveFilters', () => {
  test('one filter has its own remove button and no Clear all', async () => {
    const remove = mock(() => {});
    show(<ActiveFilters onClear={() => {}} pills={[{ key: 'a', label: 'Down', remove }]} />);
    expect(document.querySelector('[aria-label="Remove Down filter"]')).not.toBeNull();
    expect(byText('Clear all')).toBeUndefined();
    await userEvent
      .setup({ document })
      .click(document.querySelector<HTMLElement>('[aria-label="Remove Down filter"]')!);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test('several filters add Clear all', async () => {
    const clear = mock(() => {});
    show(
      <ActiveFilters
        onClear={clear}
        pills={[
          { key: 'a', label: 'Down', remove: () => {} },
          { key: 'b', label: 'server-1', remove: () => {} },
        ]}
      />,
    );
    await userEvent.setup({ document }).click(byText('Clear all')!);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  test('nothing renders without filters', () => {
    const container = show(<ActiveFilters onClear={() => {}} pills={[]} />);
    expect(container.innerHTML).toBe('');
  });
});

// A TopBarPanel whose feature owns `open` and closes the panel from a button inside.
function Panel({ current }: { current: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <TopBarPanel current={current} icon="…" label="Panel" onOpenChange={setOpen} open={open}>
      <button onClick={() => setOpen(false)} type="button">
        Done
      </button>
      <button type="button">Other</button>
    </TopBarPanel>
  );
}

const panelTrigger = () => document.querySelector<HTMLElement>('button[aria-label="Panel"]')!;
const content = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');

describe('TopBarPanel', () => {
  // Focus returning to the trigger is checked in a real browser by
  // scripts/check-controls.ts: this DOM leaves focus on the body.
  test('opens from the keyboard with focus inside, and Escape or the feature closes it', async () => {
    show(<Panel current={false} />);
    const user = userEvent.setup({ document });
    panelTrigger().focus();
    await user.keyboard('{Enter}');
    await settle();
    expect(panelTrigger().getAttribute('aria-expanded')).toBe('true');
    expect(content()?.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await settle();
    expect(content()).toBeNull();
    await user.click(panelTrigger());
    await settle();
    await user.click(byText('Done', content()!)!);
    await settle();
    expect(content()).toBeNull();
  });

  test.each([
    [true, 'page'],
    [false, null],
  ] as const)('current %s sets aria-current %s on the trigger', (current, aria) => {
    show(<Panel current={current} />);
    expect(panelTrigger().getAttribute('aria-current')).toBe(aria);
    expect(panelTrigger().hasAttribute('data-current')).toBe(current);
  });

  test('an agent opens it by name', async () => {
    show(<Panel current={false} />);
    expect(visible().map((entry) => entry.label)).toContain('Panel');
    const result = await agent.act({ steps: [{ action: 'setOpen', args: [true], ref: 'Panel' }] });
    await settle();
    expect(result.ok, result.error?.message).toBe(true);
    expect(content()).not.toBeNull();
  });
});
