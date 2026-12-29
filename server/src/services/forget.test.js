import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Memory } from '../models/Memory.js';
import { Message } from '../models/Message.js';
import { forgetUnused } from './forget.js';

const hasDb = await mongoose.connect('mongodb://127.0.0.1:27017/bolbhai_forget_test', { serverSelectionTimeoutMS: 1500 }).then(() => true, () => false);
after(async () => {
  if (hasDb) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('only old notes about passing things are forgotten, and never because the user was away', { skip: !hasDb && 'no local MongoDB' }, async () => {
  await mongoose.connection.dropDatabase();
  const now = new Date('2027-06-01T00:00:00Z');
  const daysAgo = (n) => new Date(now - n * 86_400_000);
  const [busy, away] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  const chat = new mongoose.Types.ObjectId();
  const said = (userId, count, days) => Message.collection.insertMany(Array.from({ length: count }, () => ({ userId, conversationId: chat, role: 'user', content: 'x', createdAt: daysAgo(days) })));
  await said(busy, 120, 10);
  await said(away, 120, 200);
  await said(away, 3, 1); // back after half a year
  const keep = (userId, content, days, more = {}) => Memory.collection.insertOne({ userId, content, category: 'context', source: 'agent', helpful: 0, createdAt: daysAgo(days), lastUsedAt: null, lastStimulatedAt: null, synapses: [], ...more });
  const { insertedId: gone } = await keep(busy, 'is making a poster for the fest', 150);
  await keep(busy, 'fact', 150, { category: 'fact' });
  await keep(busy, 'rule', 150, { category: 'instruction' });
  await keep(busy, 'typed by the user', 150, { source: 'user' });
  await keep(busy, 'was helpful', 150, { helpful: 1 });
  await keep(busy, 'used lately', 150, { lastUsedAt: daysAgo(20), synapses: [{ targetId: gone, weight: 0.4 }] });
  await keep(busy, 'new', 30);
  await keep(away, 'noted before the pause', 150);

  assert.equal(await forgetUnused(now), 1);
  const left = await Memory.find().lean();
  assert.deepEqual(left.map((m) => m.content).sort(), ['fact', 'new', 'noted before the pause', 'rule', 'typed by the user', 'used lately', 'was helpful']);
  assert.deepEqual(left.find((m) => m.content === 'used lately').synapses, [], 'and nothing points to it any more');
  assert.equal(await forgetUnused(now), 0);
});
