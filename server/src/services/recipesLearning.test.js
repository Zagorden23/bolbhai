import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doneBefore, ordersIn } from './recipes.js';

const every = () => true;
const said = (content, more) => ({ conversationId: 'c', role: 'user', content, ...more });
const did = (blocks, more) => ({ conversationId: 'c', role: 'assistant', status: 'done', blocks, ...more });
const step = (name, args = {}, status = 'done') => ({ name, args, status });
const orders = (...messages) => ordersIn(messages.reverse());

test('remembers the kind of the wrong way after a complaint or a bad mark', () => {
  const complained = orders(
    said('5 ieee papers on crop disease detection'),
    did([step('web_search', { query: 'crop disease blogs' })]),
    said('wrong, I asked for IEEE papers, not blogs'),
  );
  assert.equal(complained.length, 1);
  assert.equal(complained[0].kind, '');
  assert.equal(complained[0].wrongKind, 'web');
  assert.match(complained[0].wrong.steps[0], /web_search/);

  const marked = orders(said('find a pdf book on physics'), did([step('web_search', { query: 'physics book' })], { rating: -1 }));
  assert.equal(marked.length, 1);
  assert.equal(marked[0].wrongKind, 'web');
  assert.deepEqual(marked[0].wrong.steps, ['web_search (query physics book)']);
});

test('semantic doneBefore finds the same kind of order in other words, only when the kind is known', () => {
  const past = orders(
    said('find 5 ieee papers on rice disease detection'),
    did([step('find_papers', { topic: 'rice disease detection' })]),
  );
  const next = 'get scholarly articles about crop pathogens';
  assert.equal(doneBefore(past, next, every), '', 'no words in common, no kind given');
  assert.match(
    doneBefore(past, next, every, 'papers'),
    /^\[An earlier order, "find 5 ieee papers on rice disease detection", went well with these steps: find_papers/,
  );
  assert.equal(doneBefore(past, next, every, 'play'), '', 'a different kind does not borrow the steps');
  assert.equal(doneBefore(past, next, () => false, 'papers'), '', 'no usable tool right now');
});
