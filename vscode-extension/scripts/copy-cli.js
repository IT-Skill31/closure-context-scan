'use strict';
// Copies the CLI from the repository root into ./cli so it ships inside the .vsix.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const dest = path.join(__dirname, '..', 'cli');
fs.rmSync(dest, { recursive: true, force: true });
for (const dir of ['bin', 'src']) {
  fs.cpSync(path.join(root, dir), path.join(dest, dir), { recursive: true });
}
console.log(`CLI copied to ${dest}`);
