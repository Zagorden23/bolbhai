import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkTitles } from './utils.js';

test('a title that the AI wrote without its link gets it from the card, once, and nothing else changes', () => {
  const papers = [
    { title: 'Goals of the United Nations: A midterm review', link: 'https://doi.org/10.1/(a)' },
    { title: 'Deep learning for crop disease detection', link: 'https://ieee.example/2' },
    { title: 'Solar cells', link: 'https://ieee.example/3' },
  ];
  const text = (t) => linkTitles([{ type: 'tool', display: { papers } }, { type: 'text', text: t }])[1].text;
  assert.equal(text('1. **Goals of the United Nations**, 2024'), '1. **[Goals of the United Nations](https://doi.org/10.1/%28a%29)**, 2024');
  assert.equal(text('deep learning for crop disease detection'), '[deep learning for crop disease detection](https://ieee.example/2)');
  const linked = '[Deep learning for crop disease detection](https://ieee.example/2) is about solar cells';
  assert.equal(text(linked), linked);
  const plain = [{ type: 'text', text: 'Hello' }];
  assert.equal(linkTitles(plain), plain);
  // Non-array display.files or display.papers must not throw.
  const weird = [{ type: 'tool', display: { files: 3, papers: null } }, { type: 'text', text: 'Done' }];
  assert.equal(linkTitles(weird), weird);
});
