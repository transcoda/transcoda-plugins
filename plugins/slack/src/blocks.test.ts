import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BLOCKS_MAX,
  type Block,
  buildMessage,
  buildWaitingMessage,
  CONTEXT_TEXT_MAX,
  escapeText,
  FALLBACK_MAX,
  FIELD_MAX,
  FIELDS_MAX,
  fitText,
  formatDeadline,
  formatSize,
  HEADER_MAX,
  linkTarget,
  SECTION_TEXT_MAX,
  type SlackMessage,
} from './blocks.ts';

const base = {
  workflowName: 'Shrink shows',
  path: '/data/shows/Example Show/S01E01.mkv',
  outcome: 'replaced',
  beforeBytes: 1_200_000_000,
  afterBytes: 900_000_000,
  problems: [] as string[],
  reason: null as string | null,
  jobUrl: null as string | null,
};

/** Every limit Slack checks, for any message this plugin builds. */
function expectWithinLimits(m: SlackMessage): void {
  expect(m.blocks.length).toBeLessThanOrEqual(BLOCKS_MAX);
  expect(m.text.length).toBeGreaterThan(0);
  expect(m.text.length).toBeLessThanOrEqual(FALLBACK_MAX);
  for (const b of m.blocks as Block[]) {
    if (b.type === 'header') {
      expect(b.text.type).toBe('plain_text');
      expect(b.text.text.length).toBeGreaterThan(0);
      expect(b.text.text.length).toBeLessThanOrEqual(HEADER_MAX);
    } else if (b.type === 'section') {
      expect(b.text.text.length).toBeGreaterThan(0);
      expect(b.text.text.length).toBeLessThanOrEqual(SECTION_TEXT_MAX);
      expect((b.fields ?? []).length).toBeLessThanOrEqual(FIELDS_MAX);
      for (const f of b.fields ?? []) {
        expect(f.text.length).toBeGreaterThan(0);
        expect(f.text.length).toBeLessThanOrEqual(FIELD_MAX);
      }
    } else {
      expect(b.elements.length).toBeLessThanOrEqual(10);
      for (const e of b.elements) expect(e.text.length).toBeLessThanOrEqual(CONTEXT_TEXT_MAX);
    }
  }
}

/** No unescaped control character outside the markup the plugin itself writes. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('buildMessage', () => {
  it('has a header, the file with Result and Size, and nothing else for a clean job', () => {
    const m = buildMessage(base);
    expect(m.blocks).toEqual([
      { type: 'header', text: { type: 'plain_text', text: 'Shrink shows', emoji: false } },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: 'S01E01.mkv', verbatim: true },
        fields: [
          { type: 'mrkdwn', text: '*Result*\nreplaced', verbatim: true },
          { type: 'mrkdwn', text: '*Size*\n1.2 GB → 0.9 GB (−25 %)', verbatim: true },
        ],
      },
    ]);
  });

  it('omits the size when it is unknown and shows growth with a plus', () => {
    const m = buildMessage({ ...base, beforeBytes: null });
    expect(JSON.stringify(m)).not.toContain('*Size*');
    expect(formatSize(100, 110)).toBe('100 B → 110 B (+10 %)');
    expect(formatSize(0, 10)).toBe('0 B → 10 B');
  });

  it('lists problems under Needs attention, else the reason; drops empty problems', () => {
    const p = buildMessage({ ...base, problems: ['a', ' ', 'b'], reason: 'ignored' });
    expect(JSON.stringify(p)).toContain('*Needs attention*\\na\\nb');
    expect(JSON.stringify(p)).not.toContain('ignored');
    const r = buildMessage({ ...base, outcome: 'failed', reason: 'ffmpeg exited 1' });
    expect(JSON.stringify(r)).toContain('*Reason*\\nffmpeg exited 1');
    const none = buildMessage({ ...base, problems: ['', '  '] });
    expect(none.blocks).toHaveLength(2);
  });

  it('falls back to Transcoda for an empty workflow name and names an empty file', () => {
    const m = buildMessage({ ...base, workflowName: '  ', path: '/' });
    expect(m.blocks[0]).toMatchObject({ text: { text: 'Transcoda' } });
    expect(m.blocks[1]).toMatchObject({ text: { text: 'unnamed file' } });
  });

  it('truncates to the Slack limits', () => {
    const m = buildMessage({
      ...base,
      workflowName: 'w'.repeat(300),
      path: `/x/${'p'.repeat(5000)}`,
      outcome: 'o'.repeat(3000),
      problems: ['q'.repeat(4000)],
    });
    expectWithinLimits(m);
    expect(m.blocks[0]).toMatchObject({ text: { text: `${'w'.repeat(149)}…` } });
  });
});

describe('text helpers', () => {
  it('escapes only &, < and >', () => {
    expect(escapeText('a & <b> *c* _d_ @here #x')).toBe('a &amp; &lt;b&gt; *c* _d_ @here #x');
  });

  it('cuts without splitting an escape or a surrogate pair', () => {
    expect(fitText('<<<<', 9)).toBe('&lt;&lt;…');
    expect(fitText('ab', 2)).toBe('ab');
    expect(fitText('😀😀😀', 6)).toBe('😀😀😀');
    expect(fitText('😀😀😀', 5)).toBe('😀😀…');
  });

  it('links only plain http(s) urls, escaped for Slack', () => {
    expect(linkTarget(null)).toBeNull();
    expect(linkTarget('javascript:alert(1)')).toBeNull();
    expect(linkTarget('https://t.example/a b')).toBeNull();
    expect(linkTarget(`https://t.example/${'a'.repeat(2000)}`)).toBeNull();
    expect(linkTarget('https://t.example/jobs/1?a=1&b=<2>|3')).toBe(
      'https://t.example/jobs/1?a=1&amp;b=%3C2%3E%7C3',
    );
  });

  it('formats the deadline as a Slack date with a UTC fallback, or nothing for a bad date', () => {
    expect(formatDeadline('2026-01-08T00:00:00.000Z')).toBe(
      '<!date^1767830400^{date_short_pretty} at {time}|2026-01-08 00:00 UTC>',
    );
    expect(formatDeadline('not a date')).toBeNull();
    expect(formatDeadline(null)).toBeNull();
  });
});

describe('buildWaitingMessage', () => {
  const waiting = {
    workflowName: 'Shrink shows',
    path: '/data/shows/Example Show/S01E01.mkv',
    beforeBytes: 1_200_000_000,
    afterBytes: 900_000_000,
    problems: [] as string[],
    expiresAt: '2026-01-08T00:00:00.000Z' as string | null,
    reminder: false,
    jobUrl: null as string | null,
  };

  it('has no Result field and omits an unknown size', () => {
    const m = buildWaitingMessage({ ...waiting, beforeBytes: null });
    const json = JSON.stringify(m);
    expect(json).not.toContain('*Result*');
    expect(json).not.toContain('*Size*');
    expect(json).toContain('*Workflow*');
  });
});

// Slack refuses a whole message that breaks a limit, so these hold for any input.
describe('message limits (properties)', () => {
  const text = (max: number) => fc.string({ unit: 'binary', maxLength: max, size: 'max' });
  const bytes = fc.option(fc.nat({ max: 2 ** 52 }), { nil: null });
  const mention = fc.option(fc.stringMatching(/^[SUW][A-Z0-9]{2,24}$/), { nil: undefined });
  const url = fc.option(fc.oneof(fc.webUrl({ withQueryParameters: true }), text(300)), {
    nil: null,
  });

  it('a finished job stays within every limit, and job text never becomes markup', () => {
    fc.assert(
      fc.property(
        fc.record({
          workflowName: text(200),
          path: text(3200),
          outcome: fc.oneof(fc.constantFrom('replaced', 'kept', 'failed'), text(2200)),
          beforeBytes: bytes,
          afterBytes: bytes,
          problems: fc.array(text(800), { maxLength: 5 }),
          reason: fc.option(text(3200), { nil: null }),
          jobUrl: url,
          mentionId: mention,
        }),
        (i) => {
          const m = buildMessage(i);
          expectWithinLimits(m);
          const json = JSON.stringify(m);
          expect(LONE_SURROGATE.test(m.text)).toBe(false);
          // Only the configured mention and the job link open a `<`.
          const opens = (m.text + json).match(/</g)?.length ?? 0;
          // The mention is in the notification text (counted twice: on its own and in the
          // JSON) and in the file section; the link once.
          const allowed =
            (i.mentionId === undefined ? 0 : 3) + (linkTarget(i.jobUrl) === null ? 0 : 1);
          expect(opens).toBe(allowed);
        },
      ),
    );
  });

  it('a waiting result stays within every limit', () => {
    fc.assert(
      fc.property(
        fc.record({
          workflowName: text(2200),
          path: text(3200),
          beforeBytes: bytes,
          afterBytes: bytes,
          problems: fc.array(text(800), { maxLength: 5 }),
          expiresAt: fc.option(
            fc.oneof(
              fc.date({ noInvalidDate: true }).map((d) => d.toISOString()),
              text(40),
            ),
            { nil: null },
          ),
          reminder: fc.boolean(),
          jobUrl: url,
          mentionId: mention,
        }),
        (i) => expectWithinLimits(buildWaitingMessage(i)),
      ),
    );
  });

  it('fit escapes, keeps a prefix and fits the limit', () => {
    fc.assert(
      fc.property(text(300), fc.integer({ min: 1, max: 300 }), (s, max) => {
        const out = fitText(s, max);
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.replace(/&(amp|lt|gt);/g, '')).not.toMatch(/[<>&]/);
        if (out === escapeText(s)) return;
        expect(out.endsWith('…')).toBe(true);
        expect(escapeText(s).startsWith(out.slice(0, -1))).toBe(true);
        expect(LONE_SURROGATE.test(out)).toBe(false);
      }),
    );
  });
});
