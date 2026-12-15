import { describe, expect, mock, test } from 'bun:test';

import userEvent from '@testing-library/user-event';
import { checkPattern } from '@ui-sdk/core/testing';
import { createAgent } from '@ui-sdk/react/agent';
import { useState } from 'react';
import { renderToString } from 'react-dom/server';

import { SegmentedControl, SegmentedControlItem } from './segmented-control.tsx';
import { settle, show, useDocument } from './test-dom.ts';

useDocument();

const SHOWS = [
  ['everything', 'Everything'],
  ['main', 'Main conversation'],
  ['subagents', 'Subagents'],
] as const;

// A feature that owns its value and reports each change it accepts.
function Show({
  onChange = () => {},
}: {
  onChange?: (value: string, reason: string, source: string) => void;
}) {
  const [value, setValue] = useState<string>('everything');
  return (
    <SegmentedControl
      label="Show"
      onValueChange={(next, details) => {
        if (next !== null) {
          setValue(next);
          onChange(next, details.reason, details.source);
        }
      }}
      value={value}
    >
      {SHOWS.map(([key, name]) => (
        <SegmentedControlItem key={key} value={key}>
          {name}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

const radios = () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
const checked = () => radios().find((radio) => radio.getAttribute('aria-checked') === 'true');

describe('SegmentedControl', () => {
  test('renders a named radio group with the choice checked on the server', () => {
    const html = renderToString(<Show />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Show"');
    expect(html).toMatch(/aria-checked="true"[^>]*>(?:<[^>]+>)*Everything/u);
  });

  test('follows the radio group pattern', async () => {
    const container = show(<Show />);
    await checkPattern(container, 'radio-group');
  });

  test('arrows check a neighbour and wrap', async () => {
    const onChange = mock((_value: string, _reason: string, _source: string) => {});
    show(<Show onChange={onChange} />);
    const user = userEvent.setup({ document });
    await user.tab();
    expect(document.activeElement === checked()).toBe(true);
    await user.keyboard('{ArrowRight}');
    expect(checked()?.textContent).toBe('Main conversation');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(checked()?.textContent).toBe('Everything');
    await user.keyboard('{ArrowLeft}');
    expect(checked()?.textContent).toBe('Subagents');
    expect(onChange.mock.calls.map(([value, reason]) => [value, reason])).toEqual([
      ['main', 'list-navigation'],
      ['subagents', 'list-navigation'],
      ['everything', 'list-navigation'],
      ['subagents', 'list-navigation'],
    ]);
  });

  // The WAI-ARIA radio group gives Home and End no role, and native radios
  // ignore them, so the choice stays put.
  test('Home and End leave the choice, like native radios', async () => {
    const onChange = mock((_value: string, _reason: string, _source: string) => {});
    show(<Show onChange={onChange} />);
    const user = userEvent.setup({ document });
    await user.tab();
    await user.keyboard('{End}{Home}');
    expect(checked()?.textContent).toBe('Everything');
    expect(document.activeElement === checked()).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('one tab stop, a 44 px target and a compact selection', async () => {
    show(<Show />);
    expect(radios().filter((radio) => radio.tabIndex === 0)).toHaveLength(1);
    for (const radio of radios()) {
      expect(radio.className).toContain('min-h-11');
      expect(radio.querySelector('[data-selection]')?.className).toContain('h-[26px]');
    }
  });

  test('an agent finds the choice by name and checks an item by its text', async () => {
    const agent = createAgent();
    const onChange = mock((_value: string, _reason: string, _source: string) => {});
    show(<Show onChange={onChange} />);
    const entry = agent.snapshot().find((item) => item.label === 'Show');
    expect(entry?.items?.map((item) => item.label)).toEqual([
      'Everything',
      'Main conversation',
      'Subagents',
    ]);
    const result = await agent.act({
      steps: [{ action: 'setValue', args: ['Subagents'], ref: 'Show' }],
    });
    await settle();
    expect(result.ok, result.error?.message).toBe(true);
    expect(checked()?.textContent).toBe('Subagents');
    expect(onChange.mock.calls.map(([value, , source]) => [value, source])).toEqual([
      ['subagents', 'agent'],
    ]);
  });
});
