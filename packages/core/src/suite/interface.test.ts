import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, type TempRepo } from '@doki/testkit';
import { addedLines, declarationsIn, extractInterface, selectInterface, tryExtractInterface } from './interface.ts';

const texts = (path: string, content: string) => declarationsIn(path, content).map((d) => [d.name, d.text]);

describe('declarationsIn', () => {
  it('reads exported TypeScript declarations without their bodies', () => {
    const source = [
      'import { x } from "./x.ts";',
      'export async function load<T>(',
      '  path: string,',
      '  parse: (raw: string) => T,',
      '): Promise<{ value: T; size: number }> {',
      '  return x;',
      '}',
      'function helper(): void {}',
      'export const double = (n: number): number => n * 2;',
      'export const LIMIT: number = 10;',
      'export type Mode =',
      "  | 'a'",
      "  | 'b';",
      'export interface Store {',
      '  get(id: string): string | undefined;',
      '  readonly size: number;',
      '}',
      'export class Cache extends Base {',
      '  constructor(limit: number) {',
      '    super();',
      '  }',
      '  async fetch(key: string): Promise<string> {',
      '    if (key) return key;',
      '  }',
      '  private drop(key: string) {}',
      '}',
    ].join('\n');
    expect(texts('src/a.ts', source)).toEqual([
      ['load', 'export async function load<T>(path: string, parse: (raw: string) => T): Promise<{ value: T; size: number }>'],
      ['double', 'export const double = (n: number): number =>'],
      ['LIMIT', 'export const LIMIT: number'],
      ['Mode', "export type Mode =\n  | 'a'\n  | 'b';"],
      ['Store', 'export interface Store {\n  get(id: string): string | undefined;\n  readonly size: number;\n}'],
      ['get', 'interface Store { get(id: string): string | undefined; }'],
      ['size', 'interface Store { readonly size: number; }'],
      ['Cache', 'export class Cache extends Base'],
      ['Cache', 'class Cache { constructor(limit: number) }'],
      ['fetch', 'class Cache { async fetch(key: string): Promise<string> }'],
    ]);
  });

  it('reads Python, Go and Rust declarations', () => {
    const py = ['class Parser(Base):', '    def __init__(self, strict=False):', '        pass', '    def parse(self, text):', '        def inner(): pass', '    def _private(self): pass', 'def tokenize(', '    text: str,', ') -> list[str]:', '    return []'].join('\n');
    expect(texts('lib/parse.py', py)).toEqual([
      ['Parser', 'class Parser(Base)'],
      ['Parser', 'class Parser: def __init__(self, strict=False)'],
      ['parse', 'class Parser: def parse(self, text)'],
      ['tokenize', 'def tokenize(text: str) -> list[str]'],
    ]);
    const go = ['type Point struct {', '\tX int', '}', 'func (p Point) Dist(q Point) float64 {', '\treturn 0', '}', 'func parse(s string) (int, error) {', '}'].join('\n');
    expect(texts('geo/point.go', go)).toEqual([
      ['Point', 'type Point struct {\n\tX int\n}'],
      ['Dist', 'func (p Point) Dist(q Point) float64'],
      ['parse', 'func parse(s string) (int, error)'],
    ]);
    const rs = ['pub struct Span {', '    pub start: usize,', '}', 'pub fn split(s: &str) -> Vec<Span> {', '    vec![]', '}', 'fn private() {}'].join('\n');
    expect(texts('src/span.rs', rs)).toEqual([
      ['Span', 'pub struct Span {\n    pub start: usize,\n}'],
      ['split', 'pub fn split(s: &str) -> Vec<Span>'],
    ]);
  });

  it('knows nothing about other languages', () => {
    expect(declarationsIn('src/Main.java', 'public class Main {}')).toEqual([]);
  });
});

describe('addedLines', () => {
  it('reads the new-side line ranges of a zero-context diff', () => {
    const diff = ['diff --git a/x b/x', '@@ -1,0 +1,2 @@', '+a', '+b', '@@ -10 +12 @@', '-c', '+d', '@@ -20,3 +22,0 @@'].join('\n');
    expect([...addedLines(diff)]).toEqual([1, 2, 12]);
  });
});

describe('selectInterface', () => {
  const file = (content: string, added: number[], newFile = false) => ({ path: 'src/store.ts', content, added: new Set(added), newFile });

  it('keeps added declarations the tests use, plus new types they mention', () => {
    const content = [
      'export interface Options {', '  strict: boolean;', '}',
      'export function open(opts: Options): Store {', '}',
      'export function unused(): void {', '}',
      'export function old(): void {', '}',
    ].join('\n');
    expect(selectInterface([file(content, [1, 2, 3, 4, 5, 6, 7], true)], 'open({ strict: true }); old();')).toEqual([
      { path: 'src/store.ts', newFile: true, declarations: ['export interface Options {\n  strict: boolean;\n}', 'export function open(opts: Options): Store'] },
    ]);
  });

  it('shows a member added to an existing interface on its own, and a new interface whole', () => {
    const content = ['export interface Ledger {', '  getRun(id: string): Run;', '  saveBaseline(b: Baseline): void;', '}'].join('\n');
    expect(selectInterface([file(content, [3])], 'ledger.saveBaseline(b)')[0]?.declarations).toEqual([
      'interface Ledger { saveBaseline(b: Baseline): void; }',
    ]);
    expect(selectInterface([file(content, [1, 2, 3, 4], true)], 'ledger.getRun(id)')[0]?.declarations).toEqual([content]);
  });

  it('lists the used members of a new class next to its header', () => {
    const content = ['export class Cache {', '  get(key: string): string {', '  }', '  clear(): void {', '  }', '}'].join('\n');
    expect(selectInterface([file(content, [1, 2, 3, 4, 5, 6], true)], 'new Cache().get("k")')[0]?.declarations).toEqual([
      'export class Cache',
      'class Cache { get(key: string): string }',
    ]);
  });

  it('returns nothing when the tests use none of the changes', () => {
    expect(selectInterface([file('export function a() {}', [1])], 'b()')).toEqual([]);
  });
});

describe('extractInterface', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());

  it('yields no interface instead of failing when git cannot be read', async () => {
    const source = { commit: 'abc1234', parent: 'abc1233', sourceFiles: ['src/a.ts'], testFiles: ['src/a.test.ts'] };
    await expect(extractInterface('/nonexistent/doki-repo', source)).rejects.toThrow();
    expect(await tryExtractInterface('/nonexistent/doki-repo', source)).toEqual([]);
  });

  it('reads the interface the tests of a commit rely on from git', async () => {
    repo = await createTempRepo([
      {
        message: 'feat: ledger',
        files: { 'src/ledger.ts': '\n\nexport interface Ledger {\n  getRun(id: string): Run;\n}\nexport function existing(): void {}\n' },
      },
    ]);
    const parent = await repo.git('rev-parse', 'HEAD');
    const commit = await repo.commit({
      message: 'feat: store records as files',
      files: {
        'src/ledger.ts': '\n\nexport interface Ledger {\n  getRun(id: string): Run;\n  save(record: Item): void;\n}\nexport function existing(): void {}\n',
        'src/files.ts': 'export interface Item {\n  id: string;\n}\nexport async function writeRecord(path: string, item: Item): Promise<void> {\n  await helper();\n}\nfunction helper() {}\n',
        'src/files.test.ts': 'import { writeRecord } from "./files.ts";\nawait writeRecord("a", { id: "x" });\nledger.save(item); existing();\n',
      },
    });
    const result = await extractInterface(repo.path, {
      commit,
      parent,
      sourceFiles: ['src/ledger.ts', 'src/files.ts', 'README.md'],
      testFiles: ['src/files.test.ts'],
    });
    expect(result).toEqual([
      { path: 'src/ledger.ts', declarations: ['interface Ledger { save(record: Item): void; }'] },
      {
        path: 'src/files.ts',
        newFile: true,
        declarations: ['export interface Item {\n  id: string;\n}', 'export async function writeRecord(path: string, item: Item): Promise<void>'],
      },
    ]);
  });
});
