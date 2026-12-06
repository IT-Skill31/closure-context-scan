// Meteor-style leak: each tick keeps the previous value through a shared context.
let theThing = null;
function replaceThing() {
  const originalThing = theThing;
  const unused = function () { if (originalThing) return 'hi'; };
  theThing = {
    longStr: Buffer.alloc(100 * 1024, 1),
    someMethod: function () { return 1; },
  };
}
setInterval(replaceThing, 5);
