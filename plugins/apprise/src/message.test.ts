import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  basename,
  buildMessage,
  buildWaitingMessage,
  formatDeadline,
  MAX_MESSAGE_BYTES,
  MAX_TITLE_CHARS,
  renderTitle,
  truncateBytes,
} from './message.ts';

const base = {
  workflowName: 'Shrink',
  path: '/data/shows/Show/S01E01.mkv',
  outcome: 'replaced',
  beforeBytes: 1_200_000_000 as number | null,
  afterBytes: 900_000_000 as number | null,
  problems: [] as string[],
  reason: null as string | null,
  jobUrl: null as string | null,
};

describe('buildMessage', () => {
  it('names the file and the size change', () => {
    const lines = buildMessage(base).split('\n');
    expect(lines[0]).toBe('S01E01.mkv');
    expect(lines[1]).toBe('replaced · 1.2 GB → 0.9 GB (−25 %)');
  });

  it('formats megabytes and growth', () => {
    const text = buildMessage({ ...base, beforeBytes: 500_000_000, afterBytes: 550_000_000 });
    expect(text).toContain('500.0 MB → 550.0 MB (+10 %)');
  });

  it('leaves the sizes out when one is unknown', () => {
    const text = buildMessage({ ...base, afterBytes: null });
    expect(text.split('\n')[1]).toBe('replaced');
  });

  it('lists problems and the failure reason', () => {
    const text = buildMessage({
      ...base,
      outcome: 'failed',
      problems: ['rescan timed out', 'no match'],
      reason: 'ffmpeg exited 1',
    });
    expect(text).toContain('Problems:\nrescan timed out\nno match');
    expect(text).toContain('Reason: ffmpeg exited 1');
  });

  it('ends with the job link, kept whole even when the problems are cut', () => {
    const url = 'https://transcoda.example/jobs/j1';
    expect(
      buildMessage({ ...base, jobUrl: url })
        .split('\n')
        .at(-1),
    ).toBe(url);
    const long = buildMessage({ ...base, jobUrl: url, problems: ['p'.repeat(5000)] });
    expect(long.endsWith(`…\n${url}`)).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
  });

  it('omits Problems and Reason when there are none', () => {
    const text = buildMessage(base);
    expect(text).not.toContain('Problems:');
    expect(text).not.toContain('Reason:');
  });
});

describe('truncateBytes', () => {
  it('keeps short text as is', () => {
    expect(truncateBytes('hello', 4000)).toBe('hello');
  });

  it('cuts multi-byte text on a character boundary and appends an ellipsis', () => {
    const out = truncateBytes('€'.repeat(5000 / 3 + 100), 4000);
    expect(out.endsWith('…')).toBe(true);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000);
    expect(out).not.toContain('�');
  });

  it('handles a 5000-byte string of 2-byte characters', () => {
    const out = truncateBytes('é'.repeat(2500), 4000);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toContain('�');
  });
});

describe('renderTitle', () => {
  it('replaces the known placeholders', () => {
    expect(
      renderTitle('{{workflow}}: {{file}} {{outcome}} {{workflow}}', {
        workflow: 'W',
        file: 'a.mkv',
        outcome: 'replaced',
      }),
    ).toBe('W: a.mkv replaced W');
  });

  it('leaves unknown placeholders as is', () => {
    expect(renderTitle('{{nope}} {{file}}', { workflow: 'W', file: 'f', outcome: 'o' })).toBe(
      '{{nope}} f',
    );
  });

  it('caps the title at 250 characters without splitting an emoji', () => {
    const out = renderTitle('{{file}}', { workflow: 'W', file: '😀'.repeat(400), outcome: 'o' });
    expect([...out]).toHaveLength(250);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toContain('\uFFFD');
  });

  it('leaves a title of exactly 250 characters alone', () => {
    const title = 'a'.repeat(250);
    expect(renderTitle(title, { workflow: 'W', file: 'f', outcome: 'o' })).toBe(title);
  });
});

describe('message limits (properties)', () => {
  const text = (max: number) => fc.string({ unit: 'binary', maxLength: max, size: 'max' });
  const bytes = fc.option(fc.nat({ max: 2 ** 52 }), { nil: null });
  const utf8 = (s: string) => Buffer.byteLength(s);

  it('a message never passes the byte limit, and starts with the file name', () => {
    fc.assert(
      fc.property(
        fc.record({
          workflowName: text(200),
          path: text(600),
          outcome: text(100),
          beforeBytes: bytes,
          afterBytes: bytes,
          problems: fc.array(text(800), { maxLength: 10 }),
          reason: fc.option(text(2000), { nil: null }),
          jobUrl: fc.option(fc.webUrl(), { nil: null }),
        }),
        (input) => {
          const out = buildMessage(input);
          expect(utf8(out)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
          const name = basename(input.path);
          if (utf8(name) < MAX_MESSAGE_BYTES - 3) expect(out.startsWith(name)).toBe(true);
        },
      ),
    );
  });

  it('truncateBytes cuts between characters and keeps a prefix', () => {
    fc.assert(
      fc.property(text(400), fc.integer({ min: 3, max: 1200 }), (s, max) => {
        const out = truncateBytes(s, max);
        expect(utf8(out)).toBeLessThanOrEqual(max);
        if (out === s) return;
        const kept = out.slice(0, -1);
        expect(out.endsWith('…')).toBe(true);
        expect(s.startsWith(kept)).toBe(true);
        expect(/[\uD800-\uDBFF]$/.test(kept)).toBe(false);
      }),
    );
  });

  it('a title fills the template once and stays within the character limit', () => {
    const vars = fc.record({ workflow: text(200), file: text(300), outcome: text(50) });
    fc.assert(
      fc.property(text(100), vars, (prefix, v) => {
        const out = renderTitle(`${prefix}{{file}}`, v);
        expect([...out].length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
        // A value that itself looks like a placeholder is inserted as text, not expanded again.
        const literal = renderTitle('{{workflow}}', { ...v, workflow: '{{file}}' });
        expect(literal).toBe('{{file}}');
      }),
    );
  });

  it('basename is the last segment, whatever the trailing slashes', () => {
    const seg = fc.string({ unit: fc.constantFrom('a', '.', ' ', '\\', 'é'), minLength: 1 });
    fc.assert(
      fc.property(fc.array(seg, { maxLength: 4 }), seg, fc.nat(3), (dirs, name, n) => {
        expect(basename(`/${[...dirs, name].join('/')}${'/'.repeat(n)}`)).toBe(name);
      }),
    );
  });
});

describe('waiting for approval', () => {
  const NOW = Date.parse('2026-01-01T00:00:00.000Z');

  it('formats the deadline in UTC with how long is left', () => {
    const at = (iso: string) => formatDeadline(iso, NOW);
    expect(at('2026-01-08T00:00:00.000Z')).toBe('2026-01-08 00:00 UTC (in 7 days)');
    expect(at('2026-01-02T00:00:00.000Z')).toBe('2026-01-02 00:00 UTC (in 24 hours)');
    expect(at('2026-01-01T01:00:00.000Z')).toBe('2026-01-01 01:00 UTC (in an hour)');
    expect(at('2026-01-01T00:10:00.000Z')).toBe('2026-01-01 00:10 UTC (in less than an hour)');
    expect(at('2025-12-31T00:00:00.000Z')).toBe('2025-12-31 00:00 UTC (now)');
    expect(at('not a date')).toBeNull();
    expect(formatDeadline(null, NOW)).toBeNull();
  });

  it('leaves out the size when it is unknown', () => {
    const m = buildWaitingMessage(
      {
        path: '/data/a.mkv',
        beforeBytes: null,
        afterBytes: 1,
        problems: [],
        expiresAt: null,
        reminder: false,
        jobUrl: null,
      },
      NOW,
    );
    expect(m).toBe(
      'Waiting for your approval\na.mkv\nApprove or reject it on its job page in Transcoda.',
    );
  });

  it('names the job page by its link', () => {
    const m = buildWaitingMessage(
      {
        path: '/data/a.mkv',
        beforeBytes: null,
        afterBytes: null,
        problems: [],
        expiresAt: null,
        reminder: true,
        jobUrl: 'https://transcoda.example/jobs/j1',
      },
      NOW,
    );
    expect(m).toBe(
      'Still waiting for your approval\na.mkv\nApprove or reject it on the job page: https://transcoda.example/jobs/j1',
    );
  });

  it('stays within the byte limit for any input (property)', () => {
    const text = fc.string({ unit: 'binary', maxLength: 500 });
    fc.assert(
      fc.property(
        fc.record({
          path: text,
          beforeBytes: fc.option(fc.nat({ max: 2 ** 52 }), { nil: null }),
          afterBytes: fc.option(fc.nat({ max: 2 ** 52 }), { nil: null }),
          problems: fc.array(text, { maxLength: 30 }),
          expiresAt: fc.option(text, { nil: null }),
          reminder: fc.boolean(),
          jobUrl: fc.option(fc.webUrl(), { nil: null }),
        }),
        (input) => {
          const m = buildWaitingMessage(input, NOW);
          expect(Buffer.byteLength(m)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
          expect(m).not.toMatch(/NaN|undefined/);
        },
      ),
    );
  });
});
