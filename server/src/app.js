import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { CLIENT_DIST, APP_URL, isProd, PORT, publicConfig, APP_VERSION } from './config.js';
import { authRouter } from './routes/auth.js';
import { conversationsRouter } from './routes/conversations.js';
import { chatRouter } from './routes/chat.js';
import { assetsRouter } from './routes/assets.js';
import { filesRouter } from './routes/files.js';
import { artifactsRouter } from './routes/artifacts.js';
import { memoriesRouter } from './routes/memories.js';
import { schedulesRouter } from './routes/schedules.js';
import { accountRouter } from './routes/account.js';
import { metaRouter } from './routes/meta.js';
import { karjakRouter } from './routes/karjak.js';
import { bridgeRouter } from './routes/bridge.js';
import { cloudRouter } from './routes/cloud.js';
import { insightsRouter } from './routes/insights.js';
import { voiceRouter } from './routes/voice.js';
import { openRouterRouter } from './routes/openRouter.js';
import { ownAiRouter } from './routes/ownAi.js';
import { openIdConfiguration, publicKeys } from './services/cloudIdentity.js';
import { isDbReady } from './db.js';
import { log } from './utils/logger.js';
import { asyncHandler } from './utils/validate.js';

export function createApp() {
  const app = express();
  if (isProd) app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const allowedOrigins = new Set(
    [APP_URL, 'http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]
      .filter(Boolean)
      .map((u) => {
        try {
          return new URL(u).origin;
        } catch {
          return '';
        }
      })
      .filter(Boolean),
  );

  app.use(
    cors((req, cb) => {
      const origin = req.headers.origin;
      if (!origin || allowedOrigins.has(origin)) return cb(null, { origin: true, credentials: true });
      try {
        const u = new URL(origin);
        if (['http:', 'https:'].includes(u.protocol) && u.protocol === `${req.protocol}:` && u.host && u.host === (req.headers.host || '')) {
          return cb(null, { origin: true, credentials: true });
        }
      } catch {
        /* fall through */
      }
      return cb(null, { origin: false, credentials: true });
    }),
  );

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(self)');
    res.setHeader('X-BolBhai-Version', APP_VERSION);
    next();
  });

  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      db: isDbReady() ? 'connected' : 'disconnected',
      version: APP_VERSION,
      env: publicConfig().env,
      time: new Date().toISOString(),
    });
  });

  // Azure reads these to check that a request to start a cloud computer really comes from this server.
  app.get('/.well-known/openid-configuration', (req, res) => res.json(openIdConfiguration()));
  app.get('/.well-known/jwks.json', asyncHandler(async (req, res) => res.json(await publicKeys())));

  const apiLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 3000,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.path === '/health' || req.path === '/bridge/event',
    message: { error: 'Too many requests. Please slow down for a moment.' },
  });

  // Progress from an AI run on the user's computer arrives several times a second.
  const bridgeEventLimiter = rateLimit({ windowMs: 5 * 60 * 1000, limit: 3000, standardHeaders: 'draft-7', legacyHeaders: false });

  app.use('/api', apiLimiter);
  app.use('/api/bridge/event', bridgeEventLimiter);
  app.use('/api/auth', authRouter);
  app.use('/api/conversations', conversationsRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/assets', assetsRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/artifacts', artifactsRouter);
  app.use('/api/memories', memoriesRouter);
  app.use('/api/schedules', schedulesRouter);
  app.use('/api/account', accountRouter);
  app.use('/api/meta', metaRouter);
  app.use('/api/karjak', karjakRouter);
  app.use('/api/bridge', bridgeRouter);
  app.use('/api/cloud', cloudRouter);
  app.use('/api/insights', insightsRouter);
  app.use('/api/voice', voiceRouter);
  app.use('/api/openrouter', openRouterRouter);
  app.use('/api/own-ai', ownAiRouter);

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Serve the built React client when available (production single-service deploy).
  if (fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
    app.use(
      express.static(CLIENT_DIST, {
        index: false,
        setHeaders(res, filePath) {
          if (/[\\/]assets[\\/]/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(path.join(CLIENT_DIST, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => {
      res.json({ name: 'BolBhai API', version: APP_VERSION, hint: 'Run the client dev server on :5173 or build the client.' });
    });
  }

  // Central error handler.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.end();

    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File is too large. Maximum size is 12 MB.' });
    }
    if (err?.code === 'LIMIT_FILE_COUNT' || err?.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Only one file can be attached at a time.' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body is too large.' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body was not valid JSON.' });
    }
    if (err?.name === 'CastError') {
      return res.status(404).json({ error: 'Resource not found.' });
    }
    if (err?.name === 'ValidationError') {
      const first = Object.values(err.errors || {})[0];
      return res.status(400).json({ error: first?.message || 'Validation failed.' });
    }
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'That value already exists.' });
    }
    if (err?.status || err?.statusCode) {
      const status = err.status || err.statusCode;
      return res.status(status).json({ error: err.message || 'Request failed.', ...(err.code ? { code: err.code } : {}) });
    }

    log.error('Unhandled request error', `${req.method} ${req.path}: ${err?.stack || err}`);
    return res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  });

  return app;
}
