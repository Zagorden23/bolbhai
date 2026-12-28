import { escapeRegex, truncate } from '../utils/validate.js';

// The text of documents that AI models write and change. What they send is not always clean or whole, and a long document
// must be changed without sending all of it again: that takes minutes, and some of it gets lost on the way.

const PAGE_END = /<\/body>\s*(<\/html>\s*)?$|<\/html>\s*$/i;

/** Takes off what does not belong to the document: a Markdown fence around all of it, stray text after the page. */
export function tidyContent(kind, text) {
  const [, tag, inner] = /^\s*```([\w-]*)[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text) || [];
  if (inner !== undefined && !/^\s*```/m.test(inner) && (kind !== 'markdown' || /^(md|markdown)$/i.test(tag))) text = inner;
  const end = kind === 'html' ? text.toLowerCase().lastIndexOf('</html>') : -1;
  return end >= 0 && text.length - end < 500 ? text.slice(0, end + 7) : text;
}

/** Changes single passages, one edit after the other. When one of them is not clear, it throws and nothing is changed. */
export function applyEdits(text, edits) {
  for (const [i, edit] of [].concat(edits).entries()) {
    const find = String(edit?.find ?? '');
    if (!find.trim()) throw new Error(`Edit ${i + 1} does not say what to find. Nothing was changed.`);
    const spots = [];
    for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) spots.push([at, find.length]);
    if (!spots.length) {
      const anySpaces = new RegExp(find.trim().split(/\s+/).map(escapeRegex).join('\\s+'), 'g');
      for (const m of text.matchAll(anySpaces)) spots.push([m.index, m[0].length]);
    }
    const quote = JSON.stringify(truncate(find, 80));
    if (!spots.length) throw new Error(`Edit ${i + 1}: the document has no passage ${quote}. Nothing was changed. Copy the passage exactly as read_artifact shows it.`);
    if (spots.length > 1 && !edit.all) throw new Error(`Edit ${i + 1}: ${quote} is there ${spots.length} times. Nothing was changed. Take a longer passage that is there only once, or set "all" to true.`);
    let changed = '';
    let from = 0;
    for (const [at, length] of spots) {
      changed += text.slice(from, at) + String(edit.replace ?? '');
      from = at + length;
    }
    text = changed + text.slice(from);
  }
  return text;
}

/** Adds a part at the end. In a page that was whole it goes before </body>. */
export function appendText(kind, text, more) {
  if (kind === 'html' && /^\s*(<!doctype|<html)/i.test(more)) {
    if (/<\/html>\s*$/i.test(more)) return more; // the whole page again
    throw new Error('This is the page from its beginning again. Send only what comes after the saved part.');
  }
  const end = kind === 'html' ? text.search(PAGE_END) : -1;
  if (end >= 0) return text.slice(0, end) + more + (PAGE_END.test(more) ? '' : text.slice(end));
  // Some models repeat the last words before they go on. Rows or cells that are all the same are no such repetition.
  if (text.length >= 20 && text.indexOf(text.slice(-20)) === text.length - 20) {
    for (let n = Math.min(400, text.length, more.length); n >= 20; n -= 1) if (text.endsWith(more.slice(0, n))) return text + more.slice(n);
  }
  return text + (kind === 'markdown' && /^#{1,6} /.test(more) && !text.endsWith('\n') ? '\n\n' : '') + more;
}

/** Reads the arguments of a tool call that broke off in the middle, as far as they came. null when that is not possible. */
export function closeJson(text) {
  const open = [];
  let quoted = false;
  let end = text.length;
  let lastPart = null; // the place of the last comma, for when the part after it is no use
  for (let i = 0; i < end; i += 1) {
    const c = text[i];
    if (quoted && c === '\\') {
      const size = text[i + 1] === 'u' ? 6 : 2;
      if (i + size > text.length) end = i;
      i += size - 1;
    } else if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '{' || c === '[') open.unshift(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') open.shift();
    else if (c === ',') lastPart = text.slice(0, i) + open.join('');
  }
  for (const attempt of [`${text.slice(0, end)}${quoted ? '"' : ''}${open.join('')}`, lastPart]) {
    try {
      const args = JSON.parse(attempt);
      if (args && typeof args === 'object') return args;
    } catch {
      /* the next one */
    }
  }
  return null;
}
