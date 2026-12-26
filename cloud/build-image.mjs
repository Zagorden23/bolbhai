// Builds the master copy that every BolBhai cloud computer starts from, and prints its id for CLOUD_IMAGE_ID.
// Run it from the repo root on a PC signed in with `az login`:
//   AZURE_USE_CLI=1 AZURE_SANDBOX_ENDPOINT=… AZURE_SANDBOX_GROUP=… node cloud/build-image.mjs
import fs from 'node:fs';
import { azure, runIn } from '../server/src/services/azureSandbox.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const setup = fs.readFileSync(new URL('./image-setup.sh', import.meta.url), 'utf8').replace(/\r/g, '');

const box = await azure('POST', '/sandboxes', {
  labels: { app: 'bolbhai', use: 'image-build' },
  sourcesRef: { diskImage: { name: 'node-24', isPublic: true } },
  // Storage is billed by disk size, so the disk is only as big as a cloud computer needs.
  resources: { cpu: '2000m', memory: '4096Mi', disk: '8192Mi' },
  lifecycle: {
    autoSuspendPolicy: { enabled: true, interval: 900, mode: 'Disk' },
    autoDeletePolicy: { enabled: true, deleteIntervalInSeconds: 7200, trigger: 'AfterCreation' },
  },
});
console.log('Building in', box.id, box.resources);
try {
  const b64 = Buffer.from(setup).toString('base64');
  await runIn(box.id, 'sh', ['-c', `echo ${b64} | base64 -d > /root/s.sh && nohup bash /root/s.sh > /root/s.log 2>&1 & echo $! > /root/s.pid && echo ok`], { user: 'root' });
  for (let i = 0; ; i += 1) {
    await sleep(10_000);
    const state = await runIn(box.id, 'sh', ['-c', 'tail -n 1 /root/s.log; grep -qx BOLBHAI_IMAGE_READY /root/s.log && echo BOLBHAI_IMAGE_READY || (kill -0 "$(cat /root/s.pid 2>/dev/null)" 2>/dev/null && echo BUSY || echo STOPPED)'], { user: 'root' });
    if (state.includes('BOLBHAI_IMAGE_READY')) break;
    if (state.includes('STOPPED') || i > 60) throw new Error(`Setup failed: ${await runIn(box.id, 'tail', ['-n', '15', '/root/s.log'], { user: 'root' })}`);
    if (i % 3 === 0) console.log('…', state.split('\n')[0].slice(0, 100));
  }
  await runIn(box.id, 'rm', ['-f', '/root/s.sh', '/root/s.log', '/root/s.pid'], { user: 'root' });
  const { diskImage } = await azure('POST', `/sandboxes/${box.id}/commit`, { labels: { app: 'bolbhai', name: 'desk' } }, { timeoutMs: 180_000 });
  // Azure deletes saved images after 30 days unless told otherwise.
  const kept = await azure('POST', `/diskimages/${diskImage.id}/lifecycle`, { lifecycle: { autoDeletePolicy: { enabled: false } } });
  console.log(`CLOUD_IMAGE_ID=${diskImage.id}`, `${diskImage.sizeInMB} MB`, JSON.stringify(kept.lifecycle ?? kept));
} finally {
  await azure('DELETE', `/sandboxes/${box.id}`).catch(() => {});
}
process.exit(0);
