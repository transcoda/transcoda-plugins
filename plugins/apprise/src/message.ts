/** Drops trailing slashes in linear time (a `/\/+$/` regex is quadratic on many slashes). */
function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}
export interface MessageInput {
  workflowName: string;
  path: string;
  outcome: string;
  beforeBytes: number | null;
  afterBytes: number | null;
  problems: string[];
  reason: string | null;
  /** The job page; added as its own line, since Apprise has no tap action. */
  jobUrl: string | null;
}

/** Largest message body we send; Apprise splits or cuts it further for services with a smaller limit. */
export const MAX_MESSAGE_BYTES = 4000;

export function basename(path: string): string {
  const trimmed = stripTrailingSlashes(path);
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || path;
}

/** Both sizes share one unit (GB when either is a gigabyte or more) so they read side by side. */
function formatPair(before: number, after: number): string {
  const [div, unit] = Math.max(before, after) >= 1e9 ? [1e9, 'GB'] : [1e6, 'MB'];
  return `${(before / div).toFixed(1)} ${unit} → ${(after / div).toFixed(1)} ${unit}`;
}

function formatChange(before: number, after: number): string {
  if (before <= 0) return '';
  const pct = Math.round(((after - before) / before) * 100);
  const sign = pct < 0 ? '−' : pct > 0 ? '+' : '';
  return ` (${sign}${Math.abs(pct)} %)`;
}

export interface WaitingMessageInput {
  path: string;
  beforeBytes: number | null;
  afterBytes: number | null;
  problems: string[];
  /** When the parked result is rejected for want of an answer (ISO 8601); null when unknown. */
  expiresAt: string | null;
  /** True for the reminder a day before the result expires. */
  reminder: boolean;
  /** The job page, where a person approves or rejects. */
  jobUrl: string | null;
}

const HOUR_MS = 3_600_000;

/** `2026-01-08 00:00 UTC (in 7 days)`; null for a date that does not parse. */
export function formatDeadline(expiresAt: string | null, now: number): string | null {
  if (expiresAt === null) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return null;
  const absolute = `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const hours = Math.round((ms - now) / HOUR_MS);
  let relative: string;
  if (ms <= now) relative = 'now';
  else if (hours >= 48) relative = `in ${Math.round(hours / 24)} days`;
  else if (hours >= 2) relative = `in ${hours} hours`;
  else if (hours === 1) relative = 'in an hour';
  else relative = 'in less than an hour';
  return `${absolute} (${relative})`;
}

/** A result parked behind Approval's Waiting: what waits, how much it saves, until when, and where to answer. */
export function buildWaitingMessage(input: WaitingMessageInput, now = Date.now()): string {
  const lines = [
    input.reminder ? 'Still waiting for your approval' : 'Waiting for your approval',
    basename(input.path),
  ];
  if (input.beforeBytes !== null && input.afterBytes !== null) {
    lines.push(
      `${formatPair(input.beforeBytes, input.afterBytes)}${formatChange(input.beforeBytes, input.afterBytes)}`,
    );
  }
  const deadline = formatDeadline(input.expiresAt, now);
  if (deadline !== null) {
    lines.push(`Expires ${deadline}; with no answer by then, the original is kept.`);
  }
  lines.push(
    input.jobUrl === null
      ? 'Approve or reject it on its job page in Transcoda.'
      : `Approve or reject it on the job page: ${input.jobUrl}`,
  );
  // Last, so a long problem list is what gets cut, never where to answer.
  if (input.problems.length > 0) lines.push('Problems:', ...input.problems);
  return truncateBytes(lines.join('\n'), MAX_MESSAGE_BYTES);
}

export function buildMessage(input: MessageInput): string {
  const lines = [basename(input.path)];
  if (input.beforeBytes !== null && input.afterBytes !== null) {
    lines.push(
      `${input.outcome} · ${formatPair(input.beforeBytes, input.afterBytes)}${formatChange(input.beforeBytes, input.afterBytes)}`,
    );
  } else {
    lines.push(input.outcome);
  }
  if (input.problems.length > 0) lines.push('Problems:', ...input.problems);
  if (input.reason !== null && input.reason !== '') lines.push(`Reason: ${input.reason}`);
  // The link is added after the cut, so a long problem list never cuts it.
  const link = input.jobUrl === null ? '' : `\n${input.jobUrl}`;
  return truncateBytes(lines.join('\n'), MAX_MESSAGE_BYTES - Buffer.byteLength(link)) + link;
}

/** At most `max` UTF-8 bytes; when it cuts, it cuts between characters and ends with `…`. */
export function truncateBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  const ellipsis = '…';
  const budget = max - Buffer.byteLength(ellipsis);
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return out + ellipsis;
}

export const MAX_TITLE_CHARS = 250;

/** At most `max` characters (code points, never splitting a surrogate pair); ends with `…` when it cuts. */
export function truncateChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

export function renderTitle(
  template: string,
  vars: { workflow: string; file: string; outcome: string },
): string {
  return truncateChars(
    template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) =>
      key === 'workflow' || key === 'file' || key === 'outcome' ? vars[key] : whole,
    ),
    MAX_TITLE_CHARS,
  );
}
