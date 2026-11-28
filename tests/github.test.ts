import { describe, it, expect, vi, beforeEach } from 'vitest';

const rest = vi.hoisted(() => ({
  pulls: {
    get: vi.fn(),
    listFiles: vi.fn(),
    listCommits: vi.fn(),
    createReview: vi.fn(),
  },
  issues: {
    listComments: vi.fn(),
    updateComment: vi.fn(),
    createComment: vi.fn(),
  },
  repos: {
    createCommitStatus: vi.fn(),
  },
}));

vi.mock('@actions/github', () => ({
  getOctokit: vi.fn(() => ({ rest })),
}));

import { GitHubClient, isIgnoredFile, COMMIT_STATUS_CONTEXT } from '../src/github';
import { BOT_COMMENT_MARKER } from '../src/prompt';

function apiFile(filename: string, patch?: string): Record<string, unknown> {
  return { filename, status: 'modified', additions: 1, deletions: 1, patch };
}

describe('isIgnoredFile', () => {
  it.each([
    'package-lock.json',
    'frontend/pnpm-lock.yaml',
    'yarn.lock',
    'Cargo.lock',
    'go.sum',
    'assets/v1.2/logo.png',
    'logo.dark.png',
    'Fonts/Inter.WOFF2',
    'dist/index.js',
    'vendor/lib.js',
    'public/jquery.min.js',
    'src/api.generated.ts',
    'packages/app/node_modules/x/index.js',
  ])('ignores %s', (filename) => {
    expect(isIgnoredFile(filename, [])).toBe(true);
  });

  it.each([
    'src/index.ts',
    'src/app.test.ts',
    'README.md',
    'config/v1.2/settings.json',
    'Makefile',
  ])('reviews %s', (filename) => {
    expect(isIgnoredFile(filename, [])).toBe(false);
  });

  it('applies custom patterns', () => {
    expect(isIgnoredFile('docs/intro.md', [/^docs\//])).toBe(true);
    expect(isIgnoredFile('src/docs.ts', [/^docs\//])).toBe(false);
  });
});

describe('GitHubClient', () => {
  let client: GitHubClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new GitHubClient('token', 'acme', 'api');
  });

  describe('fetchPRContext', () => {
    beforeEach(() => {
      rest.pulls.get.mockResolvedValue({
        data: {
          title: 'Add feature',
          body: null,
          head: { sha: 'head-sha', ref: 'feat/x' },
          base: { ref: 'main' },
          user: { login: 'dev' },
        },
      });
      rest.pulls.listCommits.mockResolvedValue({
        data: [
          { sha: 'c1', commit: { message: 'feat: x', author: { name: 'Dev' } }, author: null },
        ],
      });
    });

    it('maps the pull request, skips ignored files and truncates long diffs', async () => {
      rest.pulls.listFiles.mockResolvedValue({
        data: [
          apiFile('package-lock.json', '@@ -1 +1 @@\n-a\n+b'),
          apiFile('src/a.ts', '@@ -1,3 +1,3 @@\n a\n-b\n+c'),
          apiFile('src/skip-me.ts', '@@ -1 +1 @@\n+x'),
          apiFile('image.bin'),
        ],
      });

      const context = await client.fetchPRContext(1, 10, 2, [/skip-me/]);

      expect(context).toMatchObject({
        owner: 'acme',
        repo: 'api',
        pullNumber: 1,
        headSha: 'head-sha',
        title: 'Add feature',
        description: '',
        baseBranch: 'main',
        headBranch: 'feat/x',
        author: 'dev',
        commits: [{ sha: 'c1', message: 'feat: x', author: 'Dev' }],
      });
      expect(context.files.map((f) => f.filename)).toEqual(['src/a.ts', 'image.bin']);
      expect(context.files[0]).toMatchObject({
        isTruncated: true,
        patch: '@@ -1,3 +1,3 @@\n a\n... (diff truncated)',
      });
      expect(context.files[1]).not.toHaveProperty('patch');
    });

    it('limits the number of files', async () => {
      rest.pulls.listFiles.mockResolvedValue({
        data: [apiFile('a.ts', '+a'), apiFile('b.ts', '+b'), apiFile('c.ts', '+c')],
      });
      const context = await client.fetchPRContext(1, 2, 100, []);
      expect(context.files.map((f) => f.filename)).toEqual(['a.ts', 'b.ts']);
    });
  });

  describe('upsertBotComment', () => {
    it('updates the existing bot comment', async () => {
      rest.issues.listComments.mockResolvedValue({
        data: [
          { id: 1, body: 'unrelated' },
          { id: 2, body: `${BOT_COMMENT_MARKER}\nold review` },
        ],
      });
      await client.upsertBotComment(5, 'new body');
      expect(rest.issues.updateComment).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'api',
        comment_id: 2,
        body: 'new body',
      });
      expect(rest.issues.createComment).not.toHaveBeenCalled();
    });

    it('creates a comment when none exists', async () => {
      rest.issues.listComments.mockResolvedValue({ data: [{ id: 1, body: null }] });
      await client.upsertBotComment(5, 'new body');
      expect(rest.issues.createComment).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'api',
        issue_number: 5,
        body: 'new body',
      });
    });
  });

  describe('createInlineComments', () => {
    it('does nothing without comments', async () => {
      await client.createInlineComments(5, 'sha', []);
      expect(rest.pulls.createReview).not.toHaveBeenCalled();
    });

    it('posts one review with comments on the RIGHT side', async () => {
      await client.createInlineComments(5, 'sha', [{ path: 'a.ts', line: 3, body: 'fix' }]);
      expect(rest.pulls.createReview).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'api',
        pull_number: 5,
        commit_id: 'sha',
        event: 'COMMENT',
        comments: [{ path: 'a.ts', line: 3, side: 'RIGHT', body: 'fix' }],
      });
    });
  });

  describe('setCommitStatus', () => {
    it('uses the bot context and caps the description at 140 characters', async () => {
      await client.setCommitStatus('sha', 'success', 'x'.repeat(200));
      expect(rest.repos.createCommitStatus).toHaveBeenCalledWith({
        owner: 'acme',
        repo: 'api',
        sha: 'sha',
        state: 'success',
        description: 'x'.repeat(140),
        context: COMMIT_STATUS_CONTEXT,
      });
    });
  });
});
