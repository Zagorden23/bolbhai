// Takes the text out of one PDF, Word, PowerPoint or Excel file, in a thread of its own (started by readDocument).
import { parentPort, workerData } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';
import { getDocumentProxy } from 'unpdf';
import { truncate } from '../utils/validate.js';

const MAX_PART = 40 * 1024 * 1024; // unpacked: a small file can hold gigabytes on purpose

/** The parts of a zip file, which every newer Office file is: name -> function that unpacks it. */
function unzip(buf) {
  const end = buf.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0) throw new Error('This file is damaged.');
  const parts = new Map();
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n -= 1) {
    const [method, packed, nameLength, extra, comment, start] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20), buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    parts.set(buf.toString('utf8', at + 46, at + 46 + nameLength), () => {
      const from = start + 30 + buf.readUInt16LE(start + 26) + buf.readUInt16LE(start + 28);
      const data = buf.subarray(from, from + packed);
      return (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_PART }) : data).toString('utf8');
    });
    at += 46 + nameLength + extra + comment;
  }
  return parts;
}

const SIGNS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const bare = (xml) =>
  xml
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (name ? (SIGNS[name] ?? all) : String.fromCodePoint(Math.min(0x10ffff, parseInt(hex || dec, hex ? 16 : 10)))));
const lines = (xml) => bare(xml.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<(?:w:tab|w:br|a:br)\b[^>]*>/g, ' ').replace(/<\/(?:w:p|a:p|text:p|text:h)>/g, '\n'));

function officeText(parts, maxChars) {
  const numbered = (pattern) => [...parts.keys()].filter((n) => pattern.test(n)).sort((a, b) => parseInt(a.match(/(\d+)\.xml$/)[1], 10) - parseInt(b.match(/(\d+)\.xml$/)[1], 10));
  const collect = (names, label, read) => {
    let text = '';
    for (const [i, name] of names.entries()) {
      if (text.length > maxChars) break;
      text += `${text ? '\n\n' : ''}[${label} ${i + 1}]\n${read(parts.get(name)()).trim()}`;
    }
    return { text, pages: names.length, unit: label.toLowerCase() };
  };
  if (parts.has('word/document.xml')) return { text: lines(parts.get('word/document.xml')()) };
  const slides = numbered(/^ppt\/slides\/slide\d+\.xml$/);
  if (slides.length) return collect(slides, 'Slide', lines);
  const sheets = numbered(/^xl\/worksheets\/sheet\d+\.xml$/);
  if (sheets.length) {
    const shared = [...(parts.get('xl/sharedStrings.xml')?.() || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => bare(m[1]));
    return collect(sheets, 'Sheet', (xml) =>
      [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)]
        .map((row) => [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, kind, cell = '']) => (/\bt="s"/.test(kind) ? shared[Number(bare(cell))] || '' : bare(cell))).join('\t'))
        .join('\n'),
    );
  }
  if (parts.has('content.xml')) return { text: lines(parts.get('content.xml')()) };
  throw new Error('This kind of file cannot be read.');
}

async function pdfText(bytes, maxChars) {
  const pdf = await getDocumentProxy(bytes, { isEvalSupported: false });
  let text = '';
  for (let n = 1; n <= pdf.numPages && text.length <= maxChars; n += 1) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    text += `${text ? '\n\n' : ''}${items.map((i) => (i.str || '') + (i.hasEOL ? '\n' : '')).join('')}`;
  }
  return { text, pages: pdf.numPages, unit: 'page' };
}

const { bytes, maxChars } = workerData;
const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
try {
  let out;
  if (buf.subarray(0, 1024).includes('%PDF-')) out = await pdfText(bytes, maxChars);
  else if (buf.toString('latin1', 0, 2) === 'PK') out = officeText(unzip(buf), maxChars);
  else throw new Error('Only PDF and the newer Office files (docx, pptx, xlsx) can be read.');
  parentPort.postMessage({ ...out, text: truncate(out.text.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), maxChars) });
} catch (err) {
  parentPort.postMessage({ error: err?.name === 'PasswordException' ? 'This file is locked with a password.' : String(err?.message || 'This file cannot be read.') });
}
