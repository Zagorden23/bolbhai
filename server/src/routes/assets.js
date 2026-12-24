import { Router } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { Asset } from '../models/Asset.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, HttpError, cleanString } from '../utils/validate.js';

export const assetsRouter = Router();
assetsRouter.use(requireAuth);

const MAX_BYTES = 12 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 4 },
  defParamCharset: 'utf8', // browsers send file names as UTF-8; the default (latin1) garbles Hindi and accents
});

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const TEXT_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/xml',
  'text/javascript',
  'text/html',
  'text/css',
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-yaml',
  'application/yaml',
]);
const ALLOWED_MIMES = new Set([
  ...IMAGE_MIMES,
  ...TEXT_MIMES,
  'application/pdf',
  'application/octet-stream',
]);

function getImageSize(buf, mime) {
  try {
    if (mime === 'image/png' && buf.length > 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mime === 'image/gif' && buf.length > 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i += 1;
          continue;
        }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        i += 2 + Math.max(2, len);
      }
    }
    if (mime === 'image/webp' && buf.length > 30) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
      if (chunk === 'VP8 ') {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
    }
  } catch {
    /* dimension parsing is best-effort */
  }
  return { width: 0, height: 0 };
}

function classifyAsset(mime, name) {
  if (IMAGE_MIMES.has(mime)) return 'image';
  if (TEXT_MIMES.has(mime)) return 'text';
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['txt', 'md', 'csv', 'json', 'js', 'jsx', 'ts', 'tsx', 'py', 'html', 'css', 'xml', 'yaml', 'yml', 'log'].includes(ext)) {
    return 'text';
  }
  return 'file';
}

function cleanFilename(name) {
  return (
    cleanString(String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_'), 140) || 'file'
  );
}

assetsRouter.post(
  '/',
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) return next(err);
      return next();
    });
  },
  asyncHandler(async (req, res) => {
    if (!req.file || !req.file.buffer?.length) throw new HttpError(400, 'Choose a file to upload.');
    // One account cannot fill storage: cap the number of stored files per user.
    const existing = await Asset.countDocuments({ userId: req.user._id });
    if (existing >= 300) throw new HttpError(409, 'You have too many uploaded files. Delete some and try again.');
    const name = cleanFilename(req.file.originalname);
    let mime = String(req.file.mimetype || 'application/octet-stream').toLowerCase().split(';')[0].trim();
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (!ALLOWED_MIMES.has(mime)) {
      // Unknown extensions are still accepted as opaque binary files (never rendered inline).
      mime = 'application/octet-stream';
    }
    const source = ['upload', 'screen', 'generated'].includes(req.body?.source) ? req.body.source : 'upload';
    const kind = source === 'screen' ? 'image' : classifyAsset(mime, name);
    const dims = kind === 'image' ? getImageSize(req.file.buffer, mime) : { width: 0, height: 0 };

    const asset = await Asset.create({
      userId: req.user._id,
      name,
      mime: kind === 'image' ? (IMAGE_MIMES.has(mime) ? mime : 'application/octet-stream') : mime,
      size: req.file.size,
      kind,
      data: req.file.buffer,
      width: dims.width,
      height: dims.height,
      source,
    });
    res.status(201).json({ asset: asset.toPublic() });
  }),
);

assetsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'File not found.');
    const asset = await Asset.findOne({ _id: req.params.id, userId: req.user._id }).select('+data');
    if (!asset) throw new HttpError(404, 'File not found.');

    const inline = asset.kind === 'image' || asset.kind === 'text';
    const asciiName = asset.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', inline ? asset.mime || 'application/octet-stream' : asset.mime || 'application/octet-stream');
    res.setHeader('Content-Length', asset.data.length);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fullName = encodeURIComponent(asset.name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    res.setHeader(
      'Content-Disposition',
      `${asset.kind === 'image' ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${fullName}`,
    );
    res.end(asset.data);
  }),
);

assetsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'File not found.');
    const deleted = await Asset.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!deleted) throw new HttpError(404, 'File not found.');
    res.json({ ok: true });
  }),
);
