import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { askYesNo } from './confirm.ts';

describe('askYesNo', () => {
  async function answer(text: string | undefined) {
    const input = new PassThrough();
    const output = new PassThrough();
    const result = askYesNo('Start?', input, output);
    input.end(text);
    return { result: await result, shown: String(output.read()) };
  }

  it('takes Enter and yes as yes, anything else as no', async () => {
    expect(await answer('\n')).toEqual({ result: true, shown: 'Start? [Y/n] ' });
    for (const yes of ['y\n', 'YES\n', ' y \n']) expect((await answer(yes)).result).toBe(true);
    for (const no of ['n\n', 'no\n', 'what\n']) expect((await answer(no)).result).toBe(false);
  });

  it('takes a closed input as no', async () => {
    expect((await answer(undefined)).result).toBe(false);
  });
});
