import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.js';
import { downloadsAllowed } from '../services/traffic.js';
import { isDownload } from '../services/webFiles.js';
import { asyncHandler, HttpError } from '../utils/validate.js';
import { safeFetch } from '../utils/web.js';

export const filesRouter = Router();

const MAX_BYTES = 25 * 1024 * 1024;

// The "Download" button of a file that BolBhai found. The browser would only show a PDF of another website, so the file
// comes through here with the word "attachment". What does not fit goes straight to its own website.
filesRouter.get(
  '/',
  requireAuth,
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, keyGenerator: (req) => String(req.user._id), message: { error: 'Too many downloads. Please wait a few minutes.' } }),
  asyncHandler(async (req, res) => {
    const [url, name, sign] = ['url', 'name', 'sign'].map((key) => String(req.query[key] || ''));
    if (!isDownload(url, name, sign)) throw new HttpError(400, 'This download link does not work any more. Ask BolBhai for the file again.');
    if (!downloadsAllowed()) return res.redirect(url);
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const file = await safeFetch(url, { signal: gone.signal, timeoutMs: 60_000, maxRedirects: 5, headers: { Accept: '*/*' } }).catch(() => null);
    if (gone.signal.aborted) {
      await file?.res.body?.cancel().catch(() => {});
      return;
    }
    const size = Number(file?.res.headers.get('content-length') || 0);
    if (!file?.res.ok || !file.res.body || !size || size > MAX_BYTES || /html/i.test(file.res.headers.get('content-type') || '')) {
      await file?.res.body?.cancel().catch(() => {});
      return res.redirect(url);
    }
    res.attachment(name);
    res.setHeader('Cache-Control', 'private, no-store');
    if (!file.res.headers.get('content-encoding')) res.setHeader('Content-Length', size);
    let sent = 0;
    const cap = new Transform({
      transform(chunk, _enc, cb) {
        sent += chunk.length;
        if (sent > MAX_BYTES) return cb(new Error('File exceeded size limit.'));
        return cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(file.res.body), cap, res).catch(() => res.destroy());
  }),
);
