import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const actionYml = readFileSync(resolve(root, 'action.yml'), 'utf8');

/** Top-level keys of a YAML block such as `inputs:` (two-space indented names). */
function blockKeys(block: string): string[] {
  const match = new RegExp(`^${block}:\\n((?:(?: {2}.*)?\\n)*)`, 'm').exec(actionYml);
  return [...(match?.[1] ?? '').matchAll(/^ {2}([a-z0-9-]+):/gm)].map((m) => m[1] ?? '');
}

describe('action.yml', () => {
  // The runner evaluates ${{ }} while loading action metadata, even inside descriptions,
  // and refuses to load the action ("Unrecognized named-value: 'secrets'").
  it('contains no ${{ }} expressions', () => {
    const offending = actionYml
      .split('\n')
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(({ line }) => line.includes('${{'));
    expect(offending).toEqual([]);
  });

  it('declares every input the code reads', () => {
    const source = readFileSync(resolve(root, 'src/inputs.ts'), 'utf8');
    const read = [...source.matchAll(/getInput\('([a-z0-9-]+)'/g)].map((m) => m[1]);
    expect(read.length).toBeGreaterThan(0);
    expect(blockKeys('inputs').sort()).toEqual([...new Set(read)].sort());
  });

  it('declares every output the code sets', () => {
    const source = readFileSync(resolve(root, 'src/run.ts'), 'utf8');
    const set = [...source.matchAll(/setOutput\('([a-z0-9-]+)'/g)].map((m) => m[1]);
    expect(blockKeys('outputs').sort()).toEqual([...new Set(set)].sort());
  });

  it('points runs.main at the committed bundle', () => {
    const main = /^ {2}main: '([^']+)'/m.exec(actionYml)?.[1];
    expect(main).toBe('dist/index.js');
    expect(existsSync(resolve(root, main ?? ''))).toBe(true);
  });
});
