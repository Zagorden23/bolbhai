// Runs one program for the run_javascript tool, in a thread of its own (started by runSandboxedJs in tools.js).
// Nothing is freed at the end: freeing QuickJS after a huge promise chain can take forever, so the server throws the
// whole thread away instead.
import { parentPort, workerData } from 'node:worker_threads';
import { newQuickJSWASMModule } from 'quickjs-emscripten';

const TIMED_OUT = 'Execution timed out after 4 seconds. Check for infinite loops.';

function safeDump(ctx, handle) {
  try {
    const v = ctx.dump(handle);
    if (v === undefined) return 'undefined';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v);
    try {
      return JSON.stringify(v, (k, val) => (typeof val === 'bigint' ? `${val}n` : val), 2);
    } catch {
      return String(v);
    }
  } catch {
    return '[unserializable value]';
  }
}

async function run(source) {
  const QuickJS = await newQuickJSWASMModule();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(64 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = Date.now() + 4000;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const ctx = runtime.newContext();
  const logs = [];
  let logChars = 0;
  const pushLog = (level, args) => {
    if (logs.length >= 60 || logChars > 6000) return;
    const line = `[${level}] ${args.map((h) => safeDump(ctx, h)).join(' ')}`.slice(0, 1200);
    logs.push(line);
    logChars += line.length;
  };

  const consoleH = ctx.newObject();
  for (const level of ['log', 'info', 'warn', 'error']) {
    ctx.setProp(consoleH, level, ctx.newFunction(level, (...handles) => pushLog(level, handles)));
  }
  ctx.setProp(ctx.global, 'console', consoleH);
  ctx.setProp(ctx.global, 'print', ctx.newFunction('print', (...handles) => pushLog('log', handles)));

  let result = ctx.evalCode(source);
  if (result.error && /\bawait\b/.test(source) && ctx.getProp(result.error, 'name').consume(ctx.getString) === 'SyntaxError') {
    // await outside a function: run the code as the body of an async function (print results with console.log).
    result = ctx.evalCode(`(async () => {\n${source}\n})()`);
  }
  if (!result.error) {
    // Async code: run what is waiting, in small batches so an endless chain of promises stops at the deadline.
    // Then read the promise's value (or its error).
    let jobs = runtime.executePendingJobs(200);
    while (!jobs.error && runtime.hasPendingJob()) {
      if (Date.now() > deadline) return { error: TIMED_OUT, logs };
      jobs = runtime.executePendingJobs(200);
    }
    if (jobs.error) {
      result = jobs;
    } else {
      const state = ctx.getPromiseState(result.value);
      if (state.type === 'pending') {
        return { error: 'The code is still waiting for a promise that never finishes. Timers and network are not available here.', logs };
      }
      if (!state.notAPromise) result = state;
    }
  }
  if (result.error) {
    const err = ctx.dump(result.error);
    const msg = String(err?.message || 'JavaScript error');
    if (/interrupted/i.test(msg)) return { error: TIMED_OUT, logs };
    const name = err?.name ? `${err.name}: ` : '';
    const where = err?.stack ? `\n${String(err.stack).split('\n').slice(0, 4).join('\n')}` : '';
    return { error: `${name}${msg}${where}`, logs };
  }
  return { result: safeDump(ctx, result.value), logs };
}

parentPort.postMessage(await run(workerData));
