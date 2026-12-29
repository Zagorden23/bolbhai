import { createApp } from './app.js';
import { connectDB, disconnectDB } from './db.js';
import { PORT, MONGODB_URI, isProd } from './config.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';
import { startCloudSweeper, stopCloudSweeper } from './services/cloudComputer.js';
import { startTraffic, stopTraffic } from './services/traffic.js';
import { loadRecords } from './services/modelRecords.js';
import { tryNewModels } from './services/newModels.js';
import { keepFreeModelsFresh } from './services/providers.js';
import { baseNet } from './services/understand.js';
import { getWikiPool } from './services/wikiMemory.js';
import { WikiKnowledge } from './models/WikiKnowledge.js';
import { log } from './utils/logger.js';

async function connectWithRetry(attempts = 5) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await connectDB();
      return;
    } catch (err) {
      lastErr = err;
      log.warn(`MongoDB connection attempt ${i}/${attempts} failed: ${err?.message || err}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, Math.min(5000, 1000 * i)));
    }
  }
  throw lastErr;
}

async function main() {
  const safeUri = MONGODB_URI.replace(/\/\/([^@/]+)@/, '//***@');
  log.info(`Starting BolBhai server (${isProd ? 'production' : 'development'})`);
  await connectWithRetry();
  log.info(`MongoDB connected: ${safeUri}`);
  WikiKnowledge.createIndexes().catch(() => {});

  const app = createApp();
  baseNet(); // warm UnderstandNet v3 into RAM at startup so first user turn skips 115ms binary unpack
  getWikiPool(); // warm 12-domain long-term Wikipedia Knowledge Pool + inverted index into RAM at startup
  const server = app.listen(PORT, '0.0.0.0', () => {
    log.info(`BolBhai listening on http://0.0.0.0:${PORT}`);
  });
  startScheduler();
  startCloudSweeper();
  await startTraffic(server);
  await loadRecords().catch((err) => log.warn(`The records of the AI models were not read: ${err?.message}`));
  keepFreeModelsFresh(tryNewModels);

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    log.info(`Received ${signal}. Shutting down gracefully…`);
    stopScheduler();
    stopCloudSweeper();
    setTimeout(() => process.exit(0), 8000).unref();
    await stopTraffic();
    server.close(async () => {
      await disconnectDB().catch(() => {});
      process.exit(0);
    });
    // Close idle/long-poll connections so server.close finishes and disconnects MongoDB cleanly before the hard timeout.
    setTimeout(() => server.closeAllConnections?.(), 1500).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => {
  log.error('Unhandled rejection', err?.stack || err?.message || String(err));
});
process.on('uncaughtException', (err) => {
  log.error('Uncaught exception', err?.stack || err?.message || String(err));
});

main().catch((err) => {
  log.error('Fatal startup error', err?.message || String(err));
  process.exit(1);
});
