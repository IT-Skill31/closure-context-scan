const keep = [];
function make() {
  const cache = new Map(Array.from({ length: 2e5 }, (_, i) => [i, { i }]));
  const dump = () => cache.size;
  const obj = { cache: 1 };
  keep.push(() => obj.cache); // "cache" here is only a property
}
make();
globalThis.__keep = keep;
