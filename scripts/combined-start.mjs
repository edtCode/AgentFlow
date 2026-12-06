import { spawn } from 'node:child_process';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const children = [
  spawn(process.execPath, ['dist/apps/api/src/server.js'], {
    stdio: 'inherit',
  }),
  spawn(process.execPath, ['dist/apps/worker/src/index.js'], {
    stdio: 'inherit',
  }),
];
let stopping = false;
let exitCode = 0;
let remaining = children.length;
let timer;
function stop(code) {
  exitCode ||= code;
  if (stopping) return;
  stopping = true;
  for (const child of children)
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGTERM');
  timer = setTimeout(() => {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
  }, 20000);
  timer.unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
for (const child of children) {
  child.on('error', () => stop(1));
  child.on('exit', (code, signal) => {
    remaining--;
    if (!stopping) stop(code || 1);
    else if (code && !signal) exitCode ||= code;
    if (!remaining) {
      clearTimeout(timer);
      process.exitCode = exitCode;
    }
  });
}
