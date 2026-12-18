import type { TaskInterface } from '@doki/schema';
import { git, gitRaw } from '../git/git.ts';
import { existingPaths } from '../git/worktree.ts';

/** A declaration found in a source file. */
export interface Declaration {
  /** The name tests would use: a function, type or member name. */
  name: string;
  /** 1-based line where the declaration starts. */
  line: number;
  /** Declaration text without a body, e.g. `export function sum(a: number, b: number): number`. */
  text: string;
  /** A type-level declaration (interface, type alias, struct, ...) that may be pulled in by a signature using it. */
  isType?: boolean;
  /** For a member of an interface or class: the line of its owner's declaration. */
  owner?: number;
  /** The text already lists every member (an interface body), so members need not be shown separately. */
  whole?: boolean;
}

const MAX_BLOCK_LINES = 40;
const MAX_SIGNATURE_LINES = 15;
/** Upper bound per task, so a huge commit cannot flood the prompt. */
export const MAX_DECLARATIONS = 60;

const normalize = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/,\s*\)/g, ')')
    .trim();

/**
 * The signature starting at `start`: everything up to the body's opening brace (or a terminating `;`,
 * or a trailing `:` for Python), joined into one line. Braces inside parameter or return types are kept.
 */
function signature(lines: readonly string[], start: number, style: 'brace' | 'colon'): string {
  let text = '';
  let parens = 0;
  let braces = 0;
  for (let i = start; i < Math.min(lines.length, start + MAX_SIGNATURE_LINES); i++) {
    const line = lines[i]!;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === '(' || ch === '[') parens++;
      else if (ch === ')' || ch === ']') parens--;
      else if (style === 'brace' && parens === 0 && ch === '{') {
        const before = (text + line.slice(0, c)).trimEnd();
        // `{` right after `:`, `|`, `&`, `<`, `,` or `=>` opens a type, not the body.
        if (braces > 0 || /[:|&<,]$|=>$/.test(before)) braces++;
        else return normalize(before);
      } else if (style === 'brace' && ch === '}' && braces > 0) braces--;
      else if (parens === 0 && braces === 0 && ch === ';') return normalize(text + line.slice(0, c));
      else if (style === 'colon' && parens === 0 && ch === ':') return normalize(text + line.slice(0, c));
    }
    text += line + '\n';
  }
  return normalize(text);
}

/** Lines from `start` until the braces opened on them balance again, dedented; capped. */
function block(lines: readonly string[], start: number): { text: string; end: number } {
  let depth = 0;
  let opened = false;
  const taken: string[] = [];
  let end = start;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    taken.push(line);
    end = i;
    for (const ch of line) {
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}') depth--;
    }
    const next = lines[i + 1];
    // Done when the braces balance and neither this line nor the next continues the declaration.
    const continues = /[=|&,(<{:]\s*$/.test(line) || (next !== undefined && /^\s*[|&]/.test(next));
    if ((opened || !continues) && depth <= 0 && !continues) break;
  }
  const shown = taken.length > MAX_BLOCK_LINES ? [...taken.slice(0, MAX_BLOCK_LINES - 1), '  // ...'] : taken;
  const indent = Math.min(...shown.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length));
  return { text: shown.map((l) => l.slice(indent)).join('\n').trimEnd(), end };
}

/** End line (inclusive) of the brace block opened at `start`. */
function blockEnd(lines: readonly string[], start: number): number {
  return block(lines, start).end;
}

const TS_FUNCTION = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/;
const TS_CLASS = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const TS_TYPE = /^export\s+(?:declare\s+)?(?:interface|type|enum|const\s+enum)\s+([A-Za-z_$][\w$]*)/;
const TS_INTERFACE = /^export\s+(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/;
const TS_CONST = /^export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/;
const TS_MEMBER = /^\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*(?:<[^>]*>)?\s*[(:]/;
const TS_METHOD = /^\s+(?:(?:public|static|async|override|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/;
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'catch', 'function', 'await', 'new', 'super', 'throw', 'typeof']);

function typescript(lines: readonly string[]): Declaration[] {
  const found: Declaration[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = TS_FUNCTION.exec(line))) {
      found.push({ name: m[1]!, line: i + 1, text: signature(lines, i, 'brace') });
    } else if ((m = TS_CLASS.exec(line))) {
      const cls = m[1]!;
      found.push({ name: cls, line: i + 1, text: signature(lines, i, 'brace'), isType: true });
      const end = blockEnd(lines, i);
      for (let j = i + 1; j < end; j++) {
        const member = TS_METHOD.exec(lines[j]!);
        // Only direct members (one level of indentation deeper than the class) that are not private.
        if (!member || KEYWORDS.has(member[1]!) || /\b(private|protected)\b|#/.test(lines[j]!)) continue;
        if (/^\s*/.exec(lines[j]!)![0].length > /^\s*/.exec(line)![0].length + 4) continue;
        found.push({
          name: member[1] === 'constructor' ? cls : member[1]!,
          line: j + 1,
          text: `class ${cls} { ${signature(lines, j, 'brace')} }`,
          owner: i + 1,
        });
      }
      i = end;
    } else if ((m = TS_TYPE.exec(line))) {
      const { text, end } = block(lines, i);
      const isInterface = TS_INTERFACE.test(line);
      found.push({ name: m[1]!, line: i + 1, text, isType: true, ...(isInterface ? { whole: true } : {}) });
      // Members added to an existing interface show up as their own declarations.
      if (isInterface) {
        for (let j = i + 1; j < end; j++) {
          const member = TS_MEMBER.exec(lines[j]!);
          if (member) found.push({ name: member[1]!, line: j + 1, text: `interface ${m[1]} { ${normalize(lines[j]!)} }`, owner: i + 1 });
        }
      }
      i = end;
    } else if ((m = TS_CONST.exec(line))) {
      const eq = line.indexOf(' = ');
      let text = line.replace(/\s*[{(]\s*$/, '').trim();
      if (eq >= 0) {
        const arrow = /^(async\s+)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*(:\s*[^=]+)?=>/.exec(line.slice(eq + 3));
        text = line.slice(0, eq).trim() + (arrow ? ` = ${arrow[0]}` : '');
      }
      found.push({ name: m[1]!, line: i + 1, text: normalize(text) });
    }
  }
  return found;
}

const PY_DEF = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
const PY_CLASS = /^(\s*)class\s+([A-Za-z_]\w*)/;

function python(lines: readonly string[]): Declaration[] {
  const found: Declaration[] = [];
  // Enclosing classes and functions, innermost last.
  const scopes: { indent: number; kind: 'class' | 'def'; name: string; line: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const indent = /^\s*/.exec(line)![0].length;
    let m: RegExpExecArray | null;
    const isClass = (m = PY_CLASS.exec(line)) !== null;
    if (!isClass) m = PY_DEF.exec(line);
    if (!m) continue;
    while (scopes.length > 0 && scopes[scopes.length - 1]!.indent >= indent) scopes.pop();
    const enclosing = scopes[scopes.length - 1];
    scopes.push({ indent, kind: isClass ? 'class' : 'def', name: m[2]!, line: i + 1 });
    // Anything inside a function is a local helper, not part of the interface.
    if (enclosing?.kind === 'def') continue;
    if (isClass) {
      if (!m[2]!.startsWith('_')) found.push({ name: m[2]!, line: i + 1, text: signature(lines, i, 'colon'), isType: true });
    } else {
      const name = m[2]!;
      const owner = enclosing;
      if (name.startsWith('_') && name !== '__init__' && name !== '__call__') continue;
      const sig = signature(lines, i, 'colon');
      found.push(
        owner
          ? { name: name === '__init__' ? owner.name : name, line: i + 1, text: `class ${owner.name}: ${sig}`, owner: owner.line }
          : { name, line: i + 1, text: sig },
      );
    }
  }
  return found;
}

const GO_FUNC = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/;
const GO_TYPE = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)?/;

function go(lines: readonly string[]): Declaration[] {
  const found: Declaration[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = GO_FUNC.exec(line))) found.push({ name: m[1]!, line: i + 1, text: signature(lines, i, 'brace') });
    else if ((m = GO_TYPE.exec(line))) {
      const { text, end } = m[2] && line.includes('{') ? block(lines, i) : { text: line.trim(), end: i };
      found.push({ name: m[1]!, line: i + 1, text, isType: true });
      i = end;
    }
  }
  return found;
}

const RS_FN = /^\s*pub(?:\([^)]*\))?\s+(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/;
const RS_TYPE = /^\s*pub(?:\([^)]*\))?\s+(?:struct|enum|trait|type)\s+([A-Za-z_]\w*)/;

function rust(lines: readonly string[]): Declaration[] {
  const found: Declaration[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = RS_FN.exec(line))) found.push({ name: m[1]!, line: i + 1, text: signature(lines, i, 'brace') });
    else if ((m = RS_TYPE.exec(line))) {
      const isTrait = /\btrait\b/.test(line);
      const { text, end } = line.includes('{') && !isTrait ? block(lines, i) : { text: signature(lines, i, 'brace'), end: i };
      found.push({ name: m[1]!, line: i + 1, text, isType: true });
      if (!isTrait) i = end;
    }
  }
  return found;
}

const PARSERS: [RegExp, (lines: readonly string[]) => Declaration[]][] = [
  [/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, typescript],
  [/\.pyi?$/, python],
  [/\.go$/, go],
  [/\.rs$/, rust],
];

/** Declarations in a source file. Languages without a parser yield none. */
export function declarationsIn(path: string, content: string): Declaration[] {
  const parser = PARSERS.find(([pattern]) => pattern.test(path))?.[1];
  return parser ? parser(content.split('\n')) : [];
}

/** Line numbers (1-based) added or changed in the new version of a file, from `git diff -U0` output. */
export function addedLines(diff: string): Set<number> {
  const added = new Set<number>();
  for (const match of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let n = 0; n < count; n++) added.add(start + n);
  }
  return added;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, name: string) => new RegExp(`(^|[^\\w$])${escapeRegExp(name)}([^\\w$]|$)`).test(text);

export interface SourceChange {
  path: string;
  content: string;
  /** Lines added or changed by the reference commit. */
  added: ReadonlySet<number>;
  newFile: boolean;
}

/**
 * Of the declarations the reference commit added or changed, those the tests use by name,
 * plus new types that appear in a selected declaration. A used member of a new interface or class
 * selects the whole owner instead, so it is shown once and in full.
 */
export function selectInterface(changes: readonly SourceChange[], testText: string): TaskInterface[] {
  const perFile = changes.map((change) => {
    const touched = declarationsIn(change.path, change.content).filter((d) => change.added.has(d.line));
    // Owners added by this commit whose text already lists all their members.
    const wholes = new Map(touched.filter((d) => d.whole).map((d) => [d.line, d]));
    const picked = new Set<Declaration>();
    for (const d of touched) {
      if (!mentions(testText, d.name)) continue;
      const owner = d.owner === undefined ? undefined : wholes.get(d.owner);
      picked.add(owner ?? d);
    }
    const shown = touched.filter((d) => d.owner === undefined || !wholes.has(d.owner));
    return { change, touched: shown, picked };
  });
  const pickedText = perFile.flatMap((f) => [...f.picked].map((d) => d.text)).join('\n');
  const result: TaskInterface[] = [];
  let total = 0;
  for (const { change, touched, picked } of perFile) {
    const declarations = touched
      .filter((d) => picked.has(d) || (d.isType && mentions(pickedText, d.name)))
      .map((d) => d.text);
    const kept = declarations.slice(0, Math.max(0, MAX_DECLARATIONS - total));
    total += kept.length;
    if (kept.length > 0) result.push({ path: change.path, ...(change.newFile ? { newFile: true } : {}), declarations: kept });
  }
  return result;
}

export interface InterfaceSource {
  commit: string;
  parent: string;
  /** Source files the commit changed. */
  sourceFiles: readonly string[];
  /** Acceptance test files, as of `commit`. */
  testFiles: readonly string[];
}

/** The interface the acceptance tests of `commit` rely on, read from git. */
export async function extractInterface(repo: string, source: InterfaceSource): Promise<TaskInterface[]> {
  const tests = await existingPaths(repo, source.commit, source.testFiles);
  const testText = (await Promise.all(tests.map((p) => git(repo, ['show', `${source.commit}:${p}`])))).join('\n');
  if (!testText.trim()) return [];
  const files = (await existingPaths(repo, source.commit, source.sourceFiles)).filter((p) => PARSERS.some(([re]) => re.test(p)));
  const inParent = new Set(await existingPaths(repo, source.parent, files));
  const changes = await Promise.all(
    files.map(async (path) => ({
      path,
      content: await gitRaw(repo, ['show', `${source.commit}:${path}`]),
      added: addedLines(await git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', source.parent, source.commit, '--', path])),
      newFile: !inParent.has(path),
    })),
  );
  return selectInterface(changes, testText);
}

/** Like `extractInterface`, but an interface is only a hint: any failure to read it yields none instead of failing the draft. */
export async function tryExtractInterface(repo: string, source: InterfaceSource): Promise<TaskInterface[]> {
  try {
    return await extractInterface(repo, source);
  } catch {
    return [];
  }
}
