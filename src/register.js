'use strict';
// Preloaded into the target process (node --require): writes the heap snapshot.
//   CCS_OUT    path of the .heapsnapshot file
//   CCS_DELAY  ms before the snapshot (then the process exits); otherwise at program end
// SIGUSR2 also triggers an on-demand snapshot (not available on Windows).

const v8 = require('v8');

const out = process.env.CCS_OUT || `closure-scan-${process.pid}.heapsnapshot`;
let done = false;

function snapshot(reason) {
  if (done) return;
  done = true;
  const file = v8.writeHeapSnapshot(out);
  process.stderr.write(`[closure-context-scan] snapshot written (${reason}): ${file}\n`);
}

const delay = Number(process.env.CCS_DELAY);
if (delay > 0) {
  setTimeout(() => { snapshot(`after ${delay} ms`); process.exit(0); }, delay).unref();
}
process.on('beforeExit', () => snapshot('program end'));
process.on('exit', () => snapshot('exit'));
process.on('SIGUSR2', () => { done = false; snapshot('SIGUSR2'); });
