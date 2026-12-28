import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Artifact } from '../models/Artifact.js';
import { appendText, applyEdits, closeJson, tidyContent } from './artifactText.js';
import { executeTool } from './tools.js';

afterEach(() => mock.restoreAll());

test('what does not belong to a document is taken off: a fence around it, stray text after the page', () => {
  const page = '<!DOCTYPE html>\n<html><body><p>Hi</p></body></html>';
  for (const written of [page, `${page}\n`, `${page}"}</parameter>`, `\`\`\`html\n${page}\n\`\`\``]) assert.equal(tidyContent('html', written).trim(), page);
  assert.equal(tidyContent('csv', '```csv\na,b\n1,2\n```'), 'a,b\n1,2');
  assert.equal(tidyContent('markdown', '```markdown\n# Title\n```'), '# Title');
  const long = `${page}${'<p>more</p>'.repeat(60)}`;
  for (const [kind, text] of [['html', long], ['markdown', '```js\na()\n```'], ['markdown', '```md\n# a\n```\ntext\n```js\nb()\n```'], ['code', 'const a = `x`;'], ['html', '<p>part one']]) assert.equal(tidyContent(kind, text), text, 'left as it is');
});

test('single passages are changed, and when one is not clear nothing is changed at all', () => {
  const page = '<h1>Quiz</h1>\n<button>Show</button>\n<button>Show</button>\n  <p>\n    The price is $5.\n  </p>';
  assert.equal(applyEdits(page, [{ find: '<h1>Quiz</h1>', replace: '<h1>Test $& $1</h1>' }]).slice(0, 23), '<h1>Test $& $1</h1>\n<bu');
  assert.equal(applyEdits(page, [{ find: 'Show', replace: 'See', all: true }]).match(/See/g).length, 2);
  assert.match(applyEdits(page, [{ find: '<p> The price is $5. </p>', replace: '<p>$6</p>' }]), /\n {2}<p>\$6<\/p>$/, 'other line breaks than in the document');
  assert.equal(applyEdits('a b', [{ find: 'a', replace: 'c' }, { find: 'c b', replace: 'd' }]), 'd', 'one after the other');
  assert.equal(applyEdits('a b', { find: ' b', replace: '' }), 'a');
  assert.throws(() => applyEdits(page, [{ find: 'Quiz', replace: 'x' }, { find: 'Hello', replace: 'y' }]), /Edit 2.*"Hello".*Nothing was changed/s);
  assert.throws(() => applyEdits(page, [{ find: 'Show', replace: 'See' }]), /2 times.*Nothing was changed/s);
  assert.throws(() => applyEdits(page, [{ replace: 'See' }]), /Nothing was changed/);
});

test('a part is added at the end, once, and inside the page when the page was whole', () => {
  assert.equal(appendText('markdown', '# A\ntext.', '## B\nmore'), '# A\ntext.\n\n## B\nmore');
  assert.equal(appendText('html', '<p>The sea is de', 'ep.</p></body></html>'), '<p>The sea is deep.</p></body></html>');
  assert.equal(appendText('html', '<p>The great blue sea is very de', 'great blue sea is very deep.</p>'), '<p>The great blue sea is very deep.</p>', 'some begin a little before the end');
  const cells = '<td class="day"></td>'.repeat(3);
  assert.equal(appendText('html', `<tr>${cells}`, `${cells}</tr>`), `<tr>${cells}${cells}</tr>`, 'the same cell again is no repetition');
  const page = '<!DOCTYPE html><html><body><p>1</p></body></html>\n';
  assert.equal(appendText('html', page, '<p>2</p>'), '<!DOCTYPE html><html><body><p>1</p><p>2</p></body></html>\n');
  assert.equal(appendText('html', page, '<p>2</p></body></html>'), '<!DOCTYPE html><html><body><p>1</p><p>2</p></body></html>');
  assert.equal(appendText('html', '<!DOCTYPE html><html><body><p>1', page), page, 'the whole page again');
  assert.throws(() => appendText('html', '<!DOCTYPE html><html><body><p>1', '<!DOCTYPE html><html><body><p>1</p>'), /only what comes after/);
});

test('a tool call that broke off is closed where that is possible', () => {
  assert.deepEqual(closeJson('{"title":"Book","content":"one\\ntw'), { title: 'Book', content: 'one\ntw' });
  assert.deepEqual(closeJson('{"title":"Book","content":"one\\'), { title: 'Book', content: 'one' });
  assert.deepEqual(closeJson('{"title":"Book","content":"one\\u00e'), { title: 'Book', content: 'one' });
  assert.deepEqual(closeJson('{"content":"one, two","ki'), { content: 'one, two' });
  assert.deepEqual(closeJson('{"content":"one","kind":'), { content: 'one' });
  assert.deepEqual(closeJson('{"id":"1","edits":[{"find":"a","replace":"b"},{"find":"c'), { id: '1', edits: [{ find: 'a', replace: 'b' }, { find: 'c' }] });
  assert.equal(closeJson('no json'), null);
});

/** One document of the user in place of the database. */
function library(fields) {
  const doc = new Artifact({ userId: new mongoose.Types.ObjectId(), title: 'Quiz', kind: 'html', ...fields });
  doc.save = async () => doc;
  mock.method(Artifact, 'findOne', async () => doc);
  const use = async (name, args) => {
    const out = await executeTool(name, { id: String(doc._id), ...args }, { mode: 'agent', user: { _id: doc.userId } });
    return { isError: out.isError, ...JSON.parse(out.content) };
  };
  return { doc, use };
}

test('a long document is read in parts and nothing of it is lost', async () => {
  const content = Array.from({ length: 4000 }, (_, i) => `<p class="line">Line "${i}"</p>\n`).join('');
  const { use } = library({ content });
  let all = '';
  let next = 0;
  for (let i = 0; i < 9 && next !== undefined; i += 1) {
    const part = await use('read_artifact', { offset: next });
    assert.equal(part.chars, content.length);
    all += part.content;
    next = part.next_offset;
  }
  assert.equal(all, content);
});

test('a document is changed in place: edits, more at the end, or all of it new', async () => {
  const { doc, use } = library({ content: '<html><body><h1>Quiz</h1></body></html>' });
  assert.equal((await use('update_artifact', { edits: [{ find: 'Quiz', replace: 'Test' }], append: '<p>1</p>' })).ok, true);
  assert.equal(doc.content, '<html><body><h1>Test</h1><p>1</p></body></html>');
  assert.equal((await use('update_artifact', { edits: '[{"find":"Test","replace":"Exam"}]' })).ok, true, 'some models send the list as text');
  assert.match(doc.content, /Exam/);
  const before = doc.content;
  const failed = await use('update_artifact', { edits: [{ find: 'Exam', replace: 'x' }, { find: 'gone', replace: 'y' }] });
  assert.deepEqual([failed.isError, doc.content], [true, before]);
  assert.match((await use('update_artifact', {})).error, /nothing to change/i);
  mock.method(Artifact, 'create', async (fields) => new Artifact(fields));
  assert.equal((await use('create_artifact', { content: '<!DOCTYPE html><p>1' })).artifact.kind, 'html', 'a call can break off before it says what it is');
  await use('update_artifact', { content: '```html\n<html>new</html>\n```' });
  assert.equal(doc.content, '<html>new</html>');
});
