// Reads web pages for readHtml in pageText.js, in a thread of its own that stays open for the next one.
import { parentPort } from 'node:worker_threads';
import { READERS } from './pageText.js';

parentPort.on('message', ({ what, html, base }) => {
  try {
    parentPort.postMessage({ found: READERS[what](html, base) });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
});
