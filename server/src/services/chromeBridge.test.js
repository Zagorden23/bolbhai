import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { chromeBridge } from './chromeBridge.js';

/** What a ZIP program finds in the file: it starts at the list of contents at the end. */
function unzip(file) {
  const end = file.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  const files = {};
  let at = file.readUInt32LE(end + 16);
  for (let left = file.readUInt16LE(end + 10); left; left -= 1) {
    assert.equal(file.toString('latin1', at, at + 4), 'PK\x01\x02');
    const [crc, size, , nameLength, where] = [file.readUInt32LE(at + 16), file.readUInt32LE(at + 20), 0, file.readUInt16LE(at + 28), file.readUInt32LE(at + 42)];
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    assert.equal(file.toString('latin1', where, where + 4), 'PK\x03\x04');
    assert.equal(file.toString('utf8', where + 30, where + 30 + nameLength), name);
    files[name] = file.subarray(where + 30 + nameLength, where + 30 + nameLength + size);
    assert.equal(crc32(files[name]), crc, name);
    at += 46 + nameLength;
  }
  return files;
}

test('BolBhai for Chrome comes ready to load: it may reach only this server and knows its own device', () => {
  const files = unzip(chromeBridge({ server: 'https://bolbhai.example', token: 'bb_abc', version: '2.1.0' }));
  assert.deepEqual(Object.keys(files), ['manifest.json', 'worker.js', 'icon.png', 'connection.json']);
  const manifest = JSON.parse(files['manifest.json']);
  assert.equal(manifest.version, '2.1.0');
  assert.deepEqual(manifest.host_permissions, ['https://bolbhai.example/*']);
  assert.deepEqual(JSON.parse(files['connection.json']), { server: 'https://bolbhai.example', token: 'bb_abc' });
  assert.ok(files['worker.js'].includes('chrome.debugger'));
  assert.equal(files['icon.png'].toString('latin1', 1, 4), 'PNG');
});
