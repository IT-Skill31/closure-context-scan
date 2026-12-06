const handlers = [];
function setup() {
  const big = new Array(1e6).fill(0).map((_, i) => ({ i }));
  const small = 42;
  function unused() { return big.length; }
  handlers.push(() => small);
}
setup();
globalThis.__keep = handlers;
