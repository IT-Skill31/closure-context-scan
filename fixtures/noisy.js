// Same leak as leak.js, but the script writes to stdout.
const handlers = [];
function setup() {
  const big = new Array(5e5).fill(0).map((_, i) => ({ i }));
  function unused() { return big.length; }
  handlers.push(() => 1);
}
setup();
console.log('hello from the target script');
globalThis.__keep = handlers;
