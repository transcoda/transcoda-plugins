/**
 * The separator of a path a media server reports: `\` for a Windows path (`D:\Movies`,
 * `\\server\share`), which has no `/`; otherwise `/`, and a `\` is a character of a file or
 * folder name.
 */
function separatorOf(path: string): '/' | '\\' {
  return path.includes('/') || !path.includes('\\') ? '/' : '\\';
}

/** True when `path` is `dir` itself or lies inside it, for / and \ separated paths alike. */
export function isWithin(path: string, dir: string): boolean {
  if (path === dir) return true;
  const sep = separatorOf(dir);
  return path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
}

/** The folder part of a / or \\ separated path. */
export function parentDir(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf(separatorOf(path))));
}

/** Drops trailing slashes in linear time (a `/\/+$/` regex is quadratic on many slashes). */
export function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}
