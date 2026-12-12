import { describe, expect, test } from 'bun:test';

import {
  closeOpening,
  messageTexts,
  preambleOf,
  progressOf,
  readOpeningMessage,
  tagOf,
} from './session-tags.ts';
import type { Opening } from './session-tags.ts';

const PARENT = '0b1c2d3e-0000-4000-8000-0000000000aa';

describe('a session tag line', () => {
  test('parses role, review seat, and launching Session across valid whitespace forms', () => {
    expect(tagOf(`session-tag: role=review seat=breaker parent=${PARENT}`)).toEqual({
      launchingSessionId: PARENT,
      role: 'review',
      seat: 'breaker',
    });
    expect(tagOf(`   \tsession-tag:  role=review\tseat=verifier   \r`)).toEqual({
      launchingSessionId: null,
      role: 'review',
      seat: 'verifier',
    });
    expect(tagOf('session-tag:role=implementation')).toEqual({
      launchingSessionId: null,
      role: 'implementation',
      seat: null,
    });
    expect(tagOf('session-tag: role=review')).toEqual({
      launchingSessionId: null,
      role: 'review',
      seat: null,
    });
  });

  test('keeps seat only on review (after validating shape), ignores unknown keys, and enforces 63-char bound', () => {
    expect(tagOf('session-tag: role=implementation seat=breaker')).toEqual({
      launchingSessionId: null,
      role: 'implementation',
      seat: null,
    });
    expect(tagOf('session-tag: role=implementation seat=Breaker')).toBe('misshapen');
    expect(tagOf('session-tag: role=design task_id=HMD-302 Role=x note=a=b')).toEqual({
      launchingSessionId: null,
      role: 'design',
      seat: null,
    });

    const long = `a${'b'.repeat(62)}`;
    expect(tagOf(`session-tag: role=review seat=${long}`)).toEqual({
      launchingSessionId: null,
      role: 'review',
      seat: long,
    });
    expect(tagOf(`session-tag: role=review seat=${long}c`)).toBe('misshapen');
  });

  test('marks all invalid tag-line shapes as misshapen', () => {
    for (const line of [
      'session-tag: role=<role> seat=<seat> parent=<session id>',
      'session-tag: seat=breaker',
      'session-tag:',
      'session-tag: role=review seat=',
      'session-tag: role=review role=design',
      'session-tag: role=review note=a note=b',
      'session-tag: role=review and more prose',
      'session-tag: role=Review',
      'session-tag: role=1st',
      'session-tag: role=review parent=<id>',
      `session-tag: role=review parent=${'a'.repeat(256)}`,
    ]) {
      expect(tagOf(line)).toBe('misshapen');
    }
  });

  test('returns null for lines that are not session-tag lines', () => {
    for (const line of [
      'Start each brief with `session-tag: role=review`.',
      'session-tags: role=review',
      '',
    ]) {
      expect(tagOf(line)).toBeNull();
    }
  });
});

describe("T3 Code's preamble", () => {
  test('extracts exact lowercase role and rejects case, punctuation, or wording mismatches', () => {
    expect(preambleOf('  Act as the review sub-agent for this task.  ')).toBe('review');
    expect(preambleOf('Act as the design-rater sub-agent for this task.')).toBe('design-rater');
    for (const line of [
      'Act as the Review sub-agent for this task.',
      'Act as the review sub-agent for this task',
      'Please act as the review sub-agent for this task.',
      'Act as the code reviewer sub-agent for this task.',
    ]) {
      expect(preambleOf(line)).toBeNull();
    }
  });
});

const T0 = Date.parse('2026-11-24T00:00:00.000Z');
const T1 = T0 + 1000;

const read = (texts: string[], opening: Opening | null = null, at = T0) =>
  readOpeningMessage(opening, at, texts);

describe('reading an opening', () => {
  test('reads subagent, workflow, T3 tagged, and preamble openings, with tags winning over preambles', () => {
    const direct = read([
      `session-tag: role=review seat=architect parent=${PARENT}\nReview the diff.`,
    ]);
    expect(direct.unreadable).toBe(false);
    expect(direct.opening).toEqual({
      at: T0,
      closed: false,
      launchingSessionId: PARENT,
      role: 'review',
      roleSource: 'tag',
      seat: 'architect',
    });

    expect(
      read([
        `<harness header>\n    session-tag: role=implementation parent=${PARENT}\n    Do the work.`,
      ]).opening,
    ).toMatchObject({ role: 'implementation', roleSource: 'tag' });

    expect(
      read([
        `[T3 Code: delegated task]\nAct as the review sub-agent for this task.\nsession-tag: role=review seat=breaker parent=${PARENT}\nBrief.`,
      ]).opening,
    ).toMatchObject({ role: 'review', roleSource: 'tag', seat: 'breaker' });

    const preambleOnly = read([
      '[T3 Code: delegated task]\nAct as the review sub-agent for this task.\nBrief.',
    ]).opening;
    expect(preambleOnly).toMatchObject({
      launchingSessionId: null,
      role: 'review',
      roleSource: 'preamble',
      seat: null,
    });
    expect(read(['session-tag: role=design'], preambleOnly, T1).opening).toMatchObject({
      at: T0,
      role: 'design',
      roleSource: 'tag',
    });
  });

  test('ignores quoted templates, marks misshapen tags unreadable while accepting a subsequent good tag, and stops after first good tag', () => {
    const quoted = read([
      'Start every brief with a tag line, `session-tag: role=<role> seat=<seat> parent=<session id>`, then the task.',
    ]);
    expect(quoted.unreadable).toBe(false);
    expect(quoted.opening).toMatchObject({ role: null, roleSource: null });

    const recovered = read([
      'session-tag: role=<role>\nsession-tag: role=Review\nsession-tag: role=review seat=verifier',
    ]);
    expect(recovered.unreadable).toBe(true);
    expect(recovered.opening).toMatchObject({ role: 'review', seat: 'verifier' });

    const firstWins = read([
      'session-tag: role=review\nsession-tag: role=<late>\nsession-tag: role=design',
    ]);
    expect(firstWins.unreadable).toBe(false);
    expect(firstWins.opening.role).toBe('review');
    const later = read(
      ['session-tag: role=<role>', 'session-tag: role=design'],
      firstWins.opening,
      T1,
    );
    expect(later.unreadable).toBe(false);
    expect(later.opening.role).toBe('review');
  });

  test('splits blocks and CRLF/CR lines independently, preserves first timestamp, and stops reading once closed', () => {
    expect(read(['header', 'session-tag: role=review']).opening.role).toBe('review');
    expect(read(['header\r\nsession-tag: role=review\r\n']).opening.role).toBe('review');
    expect(read(['header\rsession-tag: role=design']).opening.role).toBe('design');

    const first = read(['hello']).opening;
    const second = read(['session-tag: role=review'], first, T1).opening;
    expect(second.at).toBe(T0);
    expect(closeOpening(second)).toEqual({ ...second, closed: true });
    expect(closeOpening(null)).toBeNull();

    const closed = { ...first, closed: true };
    const afterClose = read(['session-tag: role=<role>', 'session-tag: role=review'], closed, T1);
    expect(afterClose.unreadable).toBe(false);
    expect(afterClose.opening).toEqual(closed);
  });
});

const saved = (opening: Record<string, unknown>, answered = false) =>
  progressOf(structuredClone({ answered, opening }));

describe('an opening carried in continuation state', () => {
  test('round-trips valid openings, syncs closed with answered, and sanitizes invalid timestamps, roles, seats, and parents', () => {
    const { opening } = read([`session-tag: role=review seat=breaker parent=${PARENT}`]);
    expect(saved(opening)).toEqual({ answered: false, opening });
    expect(saved({ ...opening, closed: false }, true)).toEqual({
      answered: true,
      opening: { ...opening, closed: true },
    });
    expect(saved({ ...opening, closed: true }, false).opening?.closed).toBe(false);

    expect(progressOf(undefined)).toEqual({ answered: false, opening: null });
    for (const badAt of ['soon', 1e20, Date.parse('0001-01-01T00:00:00.000Z') - 1]) {
      expect(saved({ at: badAt }).opening).toBeNull();
    }

    const none = { launchingSessionId: null, role: null, roleSource: null, seat: null };
    expect(
      saved({ at: T0, launchingSessionId: PARENT, role: 'Review', roleSource: 'tag', seat: 'x' })
        .opening,
    ).toEqual({ at: T0, closed: false, ...none });
    expect(
      saved({ at: T0, launchingSessionId: PARENT, role: 'design', roleSource: 'bogus', seat: 'x' })
        .opening,
    ).toEqual({ at: T0, closed: false, ...none });

    expect(
      saved({
        at: T0,
        launchingSessionId: PARENT,
        role: 'review',
        roleSource: 'preamble',
        seat: 'breaker',
      }).opening,
    ).toEqual(
      expect.objectContaining({
        launchingSessionId: null,
        role: 'review',
        roleSource: 'preamble',
        seat: null,
      }),
    );
    expect(
      saved({
        at: T0,
        launchingSessionId: PARENT,
        role: 'design',
        roleSource: 'tag',
        seat: 'breaker',
      }).opening,
    ).toEqual(expect.objectContaining({ launchingSessionId: PARENT, role: 'design', seat: null }));
    expect(
      saved({
        at: T0,
        launchingSessionId: 'a b',
        role: 'review',
        roleSource: 'tag',
        seat: 'breaker',
      }).opening,
    ).toEqual(expect.objectContaining({ launchingSessionId: null, seat: 'breaker' }));
  });
});

describe("a message's text", () => {
  test('extracts string or text blocks in order, optionally filtered by block type', () => {
    expect(messageTexts('hello')).toEqual(['hello']);
    expect(
      messageTexts([
        { text: 'one', type: 'text' },
        { text: 'two', type: 'input_text' },
        { content: 'a tool result', type: 'tool_result' },
        { source: {}, type: 'image' },
        'stray',
      ]),
    ).toEqual(['one', 'two']);
    expect(messageTexts(undefined)).toEqual([]);
    expect(
      messageTexts(
        [
          { text: 'one', type: 'text' },
          { text: 'not prose', type: 'tool_result' },
        ],
        'text',
      ),
    ).toEqual(['one']);
  });
});
