const fs = require('node:fs');
const path = require('node:path');

const [output, shellRoot = process.cwd()] = process.argv.slice(2);
const anchor = JSON.stringify(path.resolve(shellRoot, 'package.json'));
fs.writeFileSync(output, `
const fromShell = require('node:module').createRequire(${anchor});
fromShell('graceful-fs').gracefulify(require('node:fs'));
const fromSign = require('node:module').createRequire(fromShell.resolve('@electron/osx-sign'));
const binary = fromSign('isbinaryfile');
const limitModule = fromShell('p-limit');
const limit = (limitModule.default || limitModule)(32);
const original = binary.isBinaryFile;
binary.isBinaryFile = (...args) => limit(() => original(...args));
`);
