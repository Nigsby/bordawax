/**
 * @fileoverview Python string and regex semantics the importer port relies on, so
 * src/importer/*.js behaves like scripts/bordawax_import/*.py on the same input.
 */

// Python's str-pattern \w is Unicode (letters, numbers, underscore); JavaScript's is ASCII.
const WORD = "[\\p{L}\\p{N}_]";
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;

/**
 * Compiles a Python-style pattern: \b becomes a Unicode word boundary (as in Python 3),
 * and the "u" flag is always on.
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {RegExp}
 */
export function re(pattern, flags = "") {
  return new RegExp(pattern.replace(/\\b/g, BOUNDARY), flags.includes("u") ? flags : `${flags}u`);
}

/** str.strip(chars) / str.strip() when chars is omitted. */
export function strip(s, chars) {
  if (chars === undefined) return s.trim();
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

/** str.lstrip(chars). */
export function lstrip(s, chars) {
  let a = 0;
  while (a < s.length && chars.includes(s[a])) a++;
  return s.slice(a);
}

/** str.splitlines(): Python also breaks on \v, \f, \x1c-\x1e, \x85, \u2028 and \u2029. */
export function splitlines(s) {
  const lines = s.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** str.split() with no arguments: runs of whitespace, no empty strings. */
export function words(s) {
  return s.split(/\s+/).filter(Boolean);
}

/** s.split(sep, 1). */
export function splitOnce(s, sep) {
  const i = s.indexOf(sep);
  return i === -1 ? [s] : [s.slice(0, i), s.slice(i + sep.length)];
}

/** re.split(pattern, s, maxsplit=1) for patterns without capture groups. */
export function reSplitOnce(regex, s) {
  const m = new RegExp(regex.source, regex.flags.replace("g", "")).exec(s);
  return m ? [s.slice(0, m.index), s.slice(m.index + m[0].length)] : [s];
}

/** ", ".join(dict.fromkeys(items)): de-duplicates, keeping first occurrences in order. */
export function joinUnique(items, sep = ", ") {
  return [...new Set(items)].join(sep);
}

/** int(text) for decimal strings; throws like Python's ValueError otherwise. */
export function pyInt(text) {
  const s = String(text).trim();
  if (!/^[+-]?\d+$/.test(s)) throw new Error(`invalid literal for int(): '${text}'`);
  return Number.parseInt(s, 10);
}

/** len(s) in code points. */
export function pyLen(s) {
  return [...s].length;
}

/** Python's repr() of a str, as used in the validation messages ('...'). */
export function pyRepr(value) {
  if (value === null || value === undefined) return "None";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  const s = String(value);
  if (s.includes("'") && !s.includes('"')) return `"${s}"`;
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
