import { describe, it, expect } from 'vitest';
import { commentableLines, partitionInlineComments } from '../src/diff';
import type { FileChange } from '../src/types';

const PATCH = [
  '@@ -10,4 +10,5 @@ function main() {',
  ' const a = 1;', // 10
  '-const b = 2;',
  '+const b = 3;', // 11
  '+const c = 4;', // 12
  ' return a;', // 13
  '@@ -40,2 +41,2 @@',
  ' x();', // 41
  '-y();',
  '+z();', // 42
  '\\ No newline at end of file',
].join('\n');

function file(filename: string, patch?: string): FileChange {
  return {
    filename,
    status: 'modified',
    additions: 1,
    deletions: 1,
    isTruncated: false,
    ...(patch ? { patch } : {}),
  };
}

describe('commentableLines', () => {
  it('returns added and context lines on the new side of every hunk', () => {
    expect([...commentableLines(PATCH)]).toEqual([10, 11, 12, 13, 41, 42]);
  });

  it('handles hunks without a line count', () => {
    expect([...commentableLines('@@ -1 +1 @@\n-a\n+b')]).toEqual([1]);
  });

  it('stops at the truncation notice', () => {
    const truncated = '@@ -1,3 +1,3 @@\n+a\n... (diff truncated)\n+b';
    expect([...commentableLines(truncated)]).toEqual([1]);
  });

  it('returns nothing for an empty patch', () => {
    expect(commentableLines('').size).toBe(0);
  });
});

describe('partitionInlineComments', () => {
  const files = [file('src/a.ts', PATCH), file('image.png')];

  it('keeps comments on commentable lines and drops the rest', () => {
    const comments = [
      { path: 'src/a.ts', line: 12, body: 'ok' },
      { path: 'src/a.ts', line: 30, body: 'outside any hunk' },
      { path: 'src/other.ts', line: 1, body: 'file not in the diff' },
      { path: 'image.png', line: 1, body: 'file without patch' },
    ];
    const { valid, dropped } = partitionInlineComments(comments, files);
    expect(valid).toEqual([{ path: 'src/a.ts', line: 12, body: 'ok' }]);
    expect(dropped.map((c) => `${c.path}:${c.line}`)).toEqual([
      'src/a.ts:30',
      'src/other.ts:1',
      'image.png:1',
    ]);
  });
});
