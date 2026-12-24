#!/usr/bin/env node
import { runCli } from './index.js';

const controller = new AbortController();
let interrupted = false;

process.once('SIGINT', () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  controller.abort(new Error('Interrupted'));
});

const code = await runCli(process.argv.slice(2), {
  signal: controller.signal,
  isTTY: process.stdin.isTTY,
});

if (interrupted) process.exit(130);
process.exitCode = code;
