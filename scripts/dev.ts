// Runs the app, restarting it when a file is saved or if it crashes.
// Not "node --watch": on Windows that also restarts when a file is only read,
// which cut off calls.
import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

function lastSaved(): string {
  const files = ['server', 'persona'].flatMap(dir => readdirSync(join(root, dir)).map(file => join(root, dir, file)));
  return [...files, join(root, '.env')].map(file => `${file}:${statSync(file, { throwIfNoEntry: false })?.mtimeMs}`).join('|');
}

let app: ChildProcess;
let restarting = false;
function start(): void {
  restarting = false;
  app = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.ts'], { cwd: root, stdio: 'inherit' });
  app.on('exit', code => {
    if (restarting) return start();
    console.log(`The app stopped (code ${code}). Starting it again in 3 seconds.`);
    setTimeout(start, 3000);
  });
}

let saved = lastSaved();
setInterval(() => {
  const now = lastSaved();
  if (now === saved) return;
  saved = now;
  console.log('A file was saved. Restarting.');
  restarting = true;
  // Already stopped after a crash: the 3-second timer starts it again.
  if (app.exitCode === null && app.signalCode === null) app.kill();
}, 1000);
start();
