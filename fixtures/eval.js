const keep = [];
function f() {
  const big = new Array(5e5).fill(1).map(String);
  keep.push(() => eval('1'));
}
f();
globalThis.__keep = keep;
