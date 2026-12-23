import { readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { ROOT_DIR } from '../config.js';

/** A ZIP file of `files` ({ name: content }), without compression. */
export function zip(files) {
  const parts = [];
  const index = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const title = Buffer.from(name);
    // The part that both headers of a file share: version, flags, method, time, date, checksum, sizes, name, extra.
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(0x21, 8); // 1 January 1980, the earliest date there is
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(data.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(title.length, 22);
    const where = Buffer.alloc(14);
    where.writeUInt32LE(at, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, where, title);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), head, title, data);
    at += 30 + title.length + data.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(18);
  const count = Object.keys(files).length;
  end.writeUInt16LE(count, 4);
  end.writeUInt16LE(count, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, directory, Buffer.from('PK\x05\x06', 'latin1'), end]);
}

/** BolBhai for Chrome (bridge/chrome), ready to load: it knows this server and the token of one device. */
export function chromeBridge({ server, token, version }) {
  const file = (...where) => readFileSync(path.join(ROOT_DIR, ...where));
  const manifest = { ...JSON.parse(file('bridge', 'chrome', 'manifest.json')), version, host_permissions: [`${server}/*`] };
  return zip({
    'manifest.json': JSON.stringify(manifest, null, 2),
    'worker.js': file('bridge', 'chrome', 'worker.js'),
    'icon.png': file('client', 'public', 'icon-192.png'),
    'connection.json': JSON.stringify({ server, token }),
  });
}
