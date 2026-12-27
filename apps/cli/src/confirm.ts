import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** Asks a yes/no question. Enter means yes; closing the input (Ctrl+D) or Ctrl+C means no. */
export function askYesNo(question: string, input: Readable, output: Writable): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output });
    let answer = false;
    rl.on('close', () => resolve(answer));
    rl.on('SIGINT', () => {
      output.write('\n');
      rl.close();
    });
    rl.question(`${question} [Y/n] `, (text) => {
      answer = /^(y|yes)?$/i.test(text.trim());
      rl.close();
    });
  });
}
