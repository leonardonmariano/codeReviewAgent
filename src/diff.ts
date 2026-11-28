import type { FileChange, InlineComment } from './types';

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Returns the line numbers on the new (RIGHT) side of a unified diff patch that GitHub
 * accepts review comments on: added lines and unchanged context lines inside a hunk.
 */
export function commentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let nextLine: number | null = null;

  for (const line of patch.split('\n')) {
    const header = HUNK_HEADER.exec(line);
    if (header?.[1]) {
      nextLine = Number(header[1]);
      continue;
    }
    if (nextLine === null) continue;

    if (line.startsWith('+') || line.startsWith(' ')) {
      lines.add(nextLine);
      nextLine++;
    } else if (line.startsWith('-') || line.startsWith('\\')) {
      // Removed lines exist only on the LEFT side; "\ No newline at end of file" is metadata.
      continue;
    } else {
      // Anything else (such as the truncation notice) ends the hunk.
      nextLine = null;
    }
  }

  return lines;
}

export interface InlineCommentPartition {
  readonly valid: readonly InlineComment[];
  readonly dropped: readonly InlineComment[];
}

/**
 * Keeps only comments that point at a commentable line of a file in the reviewed diff.
 * GitHub rejects the whole review (HTTP 422) if a single comment points elsewhere.
 */
export function partitionInlineComments(
  comments: readonly InlineComment[],
  files: readonly FileChange[],
): InlineCommentPartition {
  const linesByFile = new Map<string, Set<number>>();
  for (const file of files) {
    if (file.patch) linesByFile.set(file.filename, commentableLines(file.patch));
  }

  const valid: InlineComment[] = [];
  const dropped: InlineComment[] = [];
  for (const comment of comments) {
    if (linesByFile.get(comment.path)?.has(comment.line)) {
      valid.push(comment);
    } else {
      dropped.push(comment);
    }
  }
  return { valid, dropped };
}
