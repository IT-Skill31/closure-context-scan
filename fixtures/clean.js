const handlers = [];
function setup() {
  const big = new Array(1e6).fill(0).map((_, i) => ({ i }));
  handlers.push(() => big.length); // the live closure really uses big
}
setup();
globalThis.__keep = handlers;
