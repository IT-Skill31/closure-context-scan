const listeners = [];
function register(id) {
  const payload = Buffer.alloc(16 * 1024, id);   // 16 KB per call
  const log = () => payload.length;               // never kept
  listeners.push({ id, onEvent: () => id });      // kept, does not use payload
}
for (let i = 0; i < 300; i++) register(i);
globalThis.__keep = listeners;
