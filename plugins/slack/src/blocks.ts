// Block Kit messages for a Slack incoming webhook. Everything that comes from a job (workflow name,
// file name, outcome, problems, reason) is escaped, and mrkdwn is sent `verbatim`, so a file name can never
// mention a channel, link somewhere or turn into a date; only the mention the admin configured and
// the job link are markup.

export interface PlainText {
  type: 'plain_text';
  text: string;
  emoji: boolean;
}

export interface Mrkdwn {
  type: 'mrkdwn';
  text: string;
  verbatim: boolean;
}

export type Block =
  | { type: 'header'; text: PlainText }
  | { type: 'section'; text: Mrkdwn; fields?: Mrkdwn[] }
  | { type: 'context'; elements: Mrkdwn[] };

export interface SlackMessage {
  /** Shown in notifications and by clients that cannot draw blocks. */
  text: string;
  blocks: Block[];
}

// Slack's limits (docs.slack.dev, Block Kit reference). Lengths are counted in UTF-16 units, which
// is never fewer than the characters Slack counts.
export const HEADER_MAX = 150;
export const SECTION_TEXT_MAX = 3000;
export const FIELD_MAX = 2000;
export const FIELDS_MAX = 10;
export const CONTEXT_TEXT_MAX = 3000;
export const BLOCKS_MAX = 50;
/** Our own cap for the notification text; Slack advises keeping it short. */
export const FALLBACK_MAX = 3000;
/** A job link longer than this is left out rather than cut (a cut URL leads nowhere). */
const URL_MAX = 2000;

/** Slack's three control characters, escaped as its formatting guide asks. */
export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Cuts `parts` (each already in its final form) to at most `max` UTF-16 units, ending in an
 * ellipsis when it cut. Never splits a part, so neither a surrogate pair nor an escape.
 */
function cutParts(parts: string[], max: number): string {
  const total = parts.reduce((n, p) => n + p.length, 0);
  if (total <= max) return parts.join('');
  let out = '';
  for (const p of parts) {
    if (out.length + p.length > max - 1) break;
    out += p;
  }
  return `${out}…`;
}

/** `s` escaped for mrkdwn, then cut to `max` without splitting an escape or a surrogate pair. */
export function fitText(s: string, max: number): string {
  return cutParts(Array.from(s, escapeText), max);
}

const UNITS = ['B', 'kB', 'MB', 'GB', 'TB'];

/** The unit index that suits `bytes` (decimal units). */
function unitFor(bytes: number): number {
  let unit = 0;
  let value = bytes;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return unit;
}

function inUnit(bytes: number, unit: number): string {
  return unit === 0 ? `${bytes} B` : `${(bytes / 1000 ** unit).toFixed(1)} ${UNITS[unit]}`;
}

/** `1.2 GB → 0.9 GB (−25 %)`: both sizes in the larger one's unit; no percentage when the old size is 0. */
export function formatSize(before: number, after: number): string {
  const unit = unitFor(Math.max(before, after));
  const line = `${inUnit(before, unit)} → ${inUnit(after, unit)}`;
  if (before <= 0) return line;
  const pct = Math.round(((after - before) / before) * 100);
  const text = pct < 0 ? `−${-pct}` : pct > 0 ? `+${pct}` : '0';
  return `${line} (${text} %)`;
}

/** The file's name without its folders (Slack gets no full local path). */
export function basename(path: string): string {
  const parts = path.split('/').filter((p) => p !== '');
  const name = parts[parts.length - 1] ?? '';
  return name.trim() === '' ? 'unnamed file' : name;
}

/** `<!subteam^S…>` for a user group, `<@U…>` for a member; ids are checked by the node's settings. */
export function mentionMarkup(id: string | undefined): string {
  if (id === undefined) return '';
  return id.startsWith('S') ? `<!subteam^${id}>` : `<@${id}>`;
}

/** The job page as a Slack link target, or null when it is not a plain http(s) URL Slack can link. */
export function linkTarget(url: string | null): string | null {
  if (url === null || !/^https?:\/\/[^\s]+$/i.test(url)) return null;
  const target = url
    .replace(/&/g, '&amp;')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\|/g, '%7C');
  return target.length > URL_MAX ? null : target;
}

// Slack's formatting guide asks for the three control characters to be escaped in every text,
// plain_text included.
function plain(text: string, max: number): PlainText {
  return { type: 'plain_text', text: fitText(text, max), emoji: false };
}

function md(text: string): Mrkdwn {
  return { type: 'mrkdwn', text, verbatim: true };
}

/** `*Label*\nvalue`, the value escaped and cut so the whole stays within `max`. */
function labelled(label: string, value: string, max: number): Mrkdwn {
  const head = `*${label}*\n`;
  return md(`${head}${fitText(value, max - head.length)}`);
}

/** The first section: the mention (if any) and the file name. */
function fileText(path: string, mention: string): Mrkdwn {
  const prefix = mention === '' ? '' : `${mention} `;
  return md(`${prefix}${fitText(basename(path), SECTION_TEXT_MAX - prefix.length)}`);
}

function fallback(mention: string, text: string): string {
  const prefix = mention === '' ? '' : `${mention} `;
  return `${prefix}${fitText(text, FALLBACK_MAX - prefix.length)}`;
}

function sizeField(beforeBytes: number | null, afterBytes: number | null): Mrkdwn[] {
  if (beforeBytes === null || afterBytes === null) return [];
  return [labelled('Size', formatSize(beforeBytes, afterBytes), FIELD_MAX)];
}

function cleanProblems(problems: string[]): string[] {
  return problems.map((p) => p.trim()).filter((p) => p !== '');
}

export interface MessageInput {
  workflowName: string;
  path: string;
  outcome: string;
  beforeBytes: number | null;
  afterBytes: number | null;
  problems: string[];
  reason: string | null;
  jobUrl: string | null;
  /** Member or user group id to mention (only passed when the job needs attention). */
  mentionId?: string | undefined;
}

/** A finished (or failed) job: workflow, file, outcome, sizes, problems or reason, job link. */
export function buildMessage(input: MessageInput): SlackMessage {
  const title = input.workflowName.trim() === '' ? 'Transcoda' : input.workflowName;
  const mention = mentionMarkup(input.mentionId);
  const blocks: Block[] = [
    { type: 'header', text: plain(title, HEADER_MAX) },
    {
      type: 'section',
      text: fileText(input.path, mention),
      fields: [
        labelled('Result', input.outcome, FIELD_MAX),
        ...sizeField(input.beforeBytes, input.afterBytes),
      ],
    },
  ];
  const problems = cleanProblems(input.problems);
  if (problems.length > 0) {
    blocks.push({
      type: 'section',
      text: labelled('Needs attention', problems.join('\n'), SECTION_TEXT_MAX),
    });
  } else if (input.reason !== null && input.reason.trim() !== '') {
    blocks.push({ type: 'section', text: labelled('Reason', input.reason, SECTION_TEXT_MAX) });
  }
  const link = linkTarget(input.jobUrl);
  if (link !== null) {
    blocks.push({ type: 'context', elements: [md(`<${link}|Open the job in Transcoda>`)] });
  }
  return {
    text: fallback(mention, `${title}: ${input.outcome}, ${basename(input.path)}`),
    blocks,
  };
}

export interface WaitingMessageInput {
  workflowName: string;
  path: string;
  beforeBytes: number | null;
  afterBytes: number | null;
  problems: string[];
  /** When the parked result is rejected for want of an answer (ISO 8601); null when unknown. */
  expiresAt: string | null;
  /** True for the reminder a day before the result expires. */
  reminder: boolean;
  jobUrl: string | null;
  mentionId?: string | undefined;
}

/**
 * `<!date^…^{date_short_pretty} at {time}|… UTC>`: Slack shows the date in each reader's time
 * zone; the fallback, for clients that cannot, is in UTC.
 */
export function formatDeadline(expiresAt: string | null): string | null {
  if (expiresAt === null) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return null;
  const s = Math.floor(ms / 1000);
  const utc = `${new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  return `<!date^${s}^{date_short_pretty} at {time}|${utc}>`;
}

/** A result parked behind Approval's Waiting: what waits, how much it saves, until when, and where to answer. */
export function buildWaitingMessage(input: WaitingMessageInput): SlackMessage {
  const title = input.reminder ? 'Still waiting for your approval' : 'Waiting for your approval';
  const workflow = input.workflowName.trim() === '' ? 'Transcoda' : input.workflowName;
  const mention = mentionMarkup(input.mentionId);
  const fields = [
    labelled('Workflow', workflow, FIELD_MAX),
    ...sizeField(input.beforeBytes, input.afterBytes),
  ];
  const deadline = formatDeadline(input.expiresAt);
  if (deadline !== null) fields.push(md(`*Expires*\n${deadline}`));
  const blocks: Block[] = [
    { type: 'header', text: plain(title, HEADER_MAX) },
    { type: 'section', text: fileText(input.path, mention), fields },
  ];
  const problems = cleanProblems(input.problems);
  if (problems.length > 0) {
    blocks.push({
      type: 'section',
      text: labelled('Needs attention', problems.join('\n'), SECTION_TEXT_MAX),
    });
  }
  const link = linkTarget(input.jobUrl);
  const where =
    link === null
      ? 'Approve or reject it on its job page in Transcoda.'
      : `Approve or reject it on the <${link}|job page>.`;
  const expiry = deadline === null ? '' : ' With no answer by the deadline, the original is kept.';
  blocks.push({ type: 'context', elements: [md(`${where}${expiry}`)] });
  return { text: fallback(mention, `${title}: ${basename(input.path)}`), blocks };
}
