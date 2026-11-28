import * as github from '@actions/github';
import type { PRContext, FileChange, CommitInfo, InlineComment, CommitState } from './types';
import { BOT_COMMENT_MARKER } from './prompt';

type Octokit = ReturnType<typeof github.getOctokit>;

export const COMMIT_STATUS_CONTEXT = 'pr-review-bot / ai-review';

const IGNORED_FILE_NAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'composer.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'uv.lock',
  'cargo.lock',
  'go.sum',
]);

const IGNORED_EXTENSIONS = new Set([
  'lock',
  'snap',
  'map',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'ico',
  'webp',
  'bmp',
  'ttf',
  'woff',
  'woff2',
  'eot',
  'otf',
  'pdf',
  'zip',
  'tar',
  'gz',
  'rar',
  'mp3',
  'mp4',
  'wav',
  'avi',
  'mov',
]);

const IGNORED_PATH_PATTERNS = [
  /^dist\//,
  /^build\//,
  /^\.next\//,
  /^out\//,
  /^coverage\//,
  /node_modules\//,
  /^vendor\//,
  /^public\/assets\//,
  /\.generated\./,
  /\.min\./,
];

/** The GitHub operations the action performs; implemented by GitHubClient. */
export interface GitHubApi {
  fetchPRContext(
    pullNumber: number,
    maxFiles: number,
    maxDiffLines: number,
    ignoredPatterns: readonly RegExp[],
  ): Promise<PRContext>;
  upsertBotComment(pullNumber: number, body: string): Promise<void>;
  createInlineComments(
    pullNumber: number,
    headSha: string,
    comments: readonly InlineComment[],
  ): Promise<void>;
  setCommitStatus(sha: string, state: CommitState, description: string): Promise<void>;
}

export class GitHubClient implements GitHubApi {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;

  constructor(token: string, owner: string, repo: string) {
    this.octokit = github.getOctokit(token);
    this.owner = owner;
    this.repo = repo;
  }

  async fetchPRContext(
    pullNumber: number,
    maxFiles: number,
    maxDiffLines: number,
    ignoredPatterns: readonly RegExp[],
  ): Promise<PRContext> {
    const [prData, filesData, commitsData] = await Promise.all([
      this.octokit.rest.pulls.get({ owner: this.owner, repo: this.repo, pull_number: pullNumber }),
      this.octokit.rest.pulls.listFiles({
        owner: this.owner,
        repo: this.repo,
        pull_number: pullNumber,
        per_page: 100,
      }),
      this.octokit.rest.pulls.listCommits({
        owner: this.owner,
        repo: this.repo,
        pull_number: pullNumber,
        per_page: 10,
      }),
    ]);

    const pr = prData.data;

    const allFiles: FileChange[] = filesData.data
      .filter((f) => !isIgnoredFile(f.filename, ignoredPatterns))
      .map((f) => {
        const rawPatch = f.patch ?? '';
        const lines = rawPatch.split('\n');
        const isTruncated = lines.length > maxDiffLines;
        const patch = isTruncated
          ? lines.slice(0, maxDiffLines).join('\n') + '\n... (diff truncated)'
          : rawPatch;

        return {
          filename: f.filename,
          status: f.status as FileChange['status'],
          additions: f.additions,
          deletions: f.deletions,
          isTruncated,
          ...(patch ? { patch } : {}),
          ...(f.previous_filename ? { previousFilename: f.previous_filename } : {}),
        } as FileChange;
      })
      .slice(0, maxFiles);

    const commits: CommitInfo[] = commitsData.data.map((c) => ({
      sha: c.sha,
      message: c.commit.message,
      author: c.commit.author?.name ?? c.author?.login ?? 'unknown',
    }));

    return {
      owner: this.owner,
      repo: this.repo,
      pullNumber,
      headSha: pr.head.sha,
      title: pr.title,
      description: pr.body ?? '',
      baseBranch: pr.base.ref,
      headBranch: pr.head.ref,
      author: pr.user?.login ?? 'unknown',
      commits,
      files: allFiles,
    };
  }

  async findBotComment(pullNumber: number): Promise<number | null> {
    const { data: comments } = await this.octokit.rest.issues.listComments({
      owner: this.owner,
      repo: this.repo,
      issue_number: pullNumber,
      per_page: 100,
    });

    const botComment = comments.find((c) => c.body?.includes(BOT_COMMENT_MARKER));
    return botComment?.id ?? null;
  }

  async upsertBotComment(pullNumber: number, body: string): Promise<void> {
    const existingId = await this.findBotComment(pullNumber);

    if (existingId !== null) {
      await this.octokit.rest.issues.updateComment({
        owner: this.owner,
        repo: this.repo,
        comment_id: existingId,
        body,
      });
    } else {
      await this.octokit.rest.issues.createComment({
        owner: this.owner,
        repo: this.repo,
        issue_number: pullNumber,
        body,
      });
    }
  }

  async createInlineComments(
    pullNumber: number,
    headSha: string,
    comments: readonly InlineComment[],
  ): Promise<void> {
    if (comments.length === 0) return;

    await this.octokit.rest.pulls.createReview({
      owner: this.owner,
      repo: this.repo,
      pull_number: pullNumber,
      commit_id: headSha,
      event: 'COMMENT',
      comments: comments.map((c) => ({
        path: c.path,
        line: c.line,
        side: 'RIGHT' as const,
        body: c.body,
      })),
    });
  }

  async setCommitStatus(sha: string, state: CommitState, description: string): Promise<void> {
    await this.octokit.rest.repos.createCommitStatus({
      owner: this.owner,
      repo: this.repo,
      sha,
      state,
      description: description.slice(0, 140),
      context: COMMIT_STATUS_CONTEXT,
    });
  }
}

/**
 * Decides whether a changed file is left out of the review: lock files, binaries and
 * media, build output, minified or generated files, and the user's own patterns.
 */
export function isIgnoredFile(filename: string, customPatterns: readonly RegExp[]): boolean {
  const basename = (filename.split('/').pop() ?? filename).toLowerCase();
  if (IGNORED_FILE_NAMES.has(basename)) return true;

  const dot = basename.lastIndexOf('.');
  const extension = dot > 0 ? basename.slice(dot + 1) : '';
  if (IGNORED_EXTENSIONS.has(extension)) return true;

  if (IGNORED_PATH_PATTERNS.some((pattern) => pattern.test(filename))) return true;
  return customPatterns.some((pattern) => pattern.test(filename));
}
