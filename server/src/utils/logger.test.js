import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

test('the server goes on when nobody reads its log any more', async () => {
  const program = `
    import { log } from ${JSON.stringify(new URL('./logger.js', import.meta.url).href)};
    let uncaught = 0;
    process.on('uncaughtException', (err) => { // as in index.js: a failed log line that came back here was logged again, forever
      uncaught += 1;
      log.error('Uncaught exception', err.stack);
    });
    setTimeout(() => {
      setTimeout(() => process.exit(uncaught ? 1 : 42), 300);
      log.error('one');
      queueMicrotask(() => log.error('two'));
    }, 300);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.destroy();
  child.stderr.destroy();
  const stuck = setTimeout(() => child.kill('SIGKILL'), 8000);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(stuck);
  assert.equal(code, 42, 'a log line that fails is not an error of the server');
});
