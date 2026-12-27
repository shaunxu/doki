#!/usr/bin/env node
import { CommanderError } from 'commander';
import { ignoreClosedPipe } from './closed-pipe.ts';
import { run } from './program.ts';

ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);

try {
  await run(process.argv);
} catch (error) {
  // Commander has already printed usage errors, --help and --version output.
  if (error instanceof CommanderError) process.exitCode = error.exitCode;
  else {
    process.stderr.write(`doki: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
