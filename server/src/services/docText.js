import { runInThread } from '../utils/thread.js';

export const MAX_DOCUMENT = 25 * 1024 * 1024;
const DOCUMENT = /pdf|officedocument|opendocument/i;

/** Whether this is a document whose text can be taken out: a PDF or a newer Office file. */
export const isDocument = (bytes, mime = '') =>
  bytes.subarray(0, 1024).includes('%PDF-') || (bytes.toString('latin1', 0, 4) === 'PK\x03\x04' && (DOCUMENT.test(mime) || /(word|ppt|xl)\/|\[Content_Types\]\.xml/.test(bytes.toString('latin1', 0, 4000))));

/** The text of a PDF, Word, PowerPoint or Excel file: { text, pages, unit }. */
export async function readDocument(bytes, { maxChars = 50_000, user, signal } = {}) {
  const out = await runInThread(new URL('./docWorker.js', import.meta.url), { bytes, maxChars }, {
    user,
    signal,
    ms: 25_000,
    memoryMb: 192,
    tooLong: { error: 'This document is too big to read.' },
  });
  if (out.error) throw new Error(out.error);
  if (!out.text) throw new Error('This document holds no text, only pictures of pages.');
  return out;
}
