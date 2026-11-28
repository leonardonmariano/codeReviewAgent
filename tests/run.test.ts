import { describe, it, expect, vi, beforeEach } from 'vitest';
import { run } from '../src/run';
import type { ActionIO, RunDependencies } from '../src/run';
import type { GitHubApi } from '../src/github';
import type { EventContext, PullRequestPayload } from '../src/event';
import type { PRContext, ReviewResult } from '../src/types';
import { ReviewBotError } from '../src/types';

const PATCH = '@@ -1,2 +1,3 @@\n a\n+b\n c';

function payload(overrides: { draft?: boolean; headRepo?: string } = {}): PullRequestPayload {
  return {
    pull_request: {
      number: 9,
      draft: overrides.draft ?? false,
      head: { sha: 'event-sha', repo: { full_name: overrides.headRepo ?? 'acme/api' } },
      base: { repo: { full_name: 'acme/api' } },
    },
    repository: { name: 'api', owner: { login: 'acme' } },
  };
}

function prContext(files: PRContext['files']): PRContext {
  return {
    owner: 'acme',
    repo: 'api',
    pullNumber: 9,
    headSha: 'head-sha',
    title: 'Change',
    description: '',
    baseBranch: 'main',
    headBranch: 'feat',
    author: 'dev',
    commits: [],
    files,
  };
}

const REVIEWABLE = prContext([
  {
    filename: 'src/a.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: PATCH,
    isTruncated: false,
  },
]);

function reviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    verdict: 'APPROVED',
    score: 9,
    criticalIssuesCount: 0,
    rawContent: '## Review\nLooks good, thanks @octocat',
    inlineComments: [],
    durationMs: 1200,
    ...overrides,
  };
}

interface Harness {
  deps: RunDependencies;
  io: { [K in keyof ActionIO]: ReturnType<typeof vi.fn> };
  client: { [K in keyof GitHubApi]: ReturnType<typeof vi.fn> };
  review: ReturnType<typeof vi.fn>;
  createGitHubClient: ReturnType<typeof vi.fn>;
  outputs: Record<string, string>;
}

function harness(
  options: {
    event?: Partial<EventContext>;
    inputs?: Record<string, string>;
    context?: PRContext;
  } = {},
): Harness {
  const outputs: Record<string, string> = {};
  const inputValues: Record<string, string> = {
    'github-token': 'ghs_token',
    'anthropic-api-key': 'sk-ant-key',
    ...options.inputs,
  };

  const io = {
    getInput: vi.fn((name: string, opts?: { required?: boolean }) => {
      const value = inputValues[name] ?? '';
      if (opts?.required && !value) throw new Error(`Input required and not supplied: ${name}`);
      return value;
    }),
    setOutput: vi.fn((name: string, value: string) => {
      outputs[name] = value;
    }),
    info: vi.fn(),
    warning: vi.fn(),
    setFailed: vi.fn(),
    writeSummary: vi.fn().mockResolvedValue(undefined),
  };

  const client = {
    fetchPRContext: vi.fn().mockResolvedValue(options.context ?? REVIEWABLE),
    upsertBotComment: vi.fn().mockResolvedValue(undefined),
    createInlineComments: vi.fn().mockResolvedValue(undefined),
    setCommitStatus: vi.fn().mockResolvedValue(undefined),
  };

  const review = vi.fn().mockResolvedValue(reviewResult());

  const createGitHubClient = vi.fn(() => client);

  const deps: RunDependencies = {
    io,
    event: {
      eventName: 'pull_request',
      payload: payload(),
      repository: 'acme/api',
      ...options.event,
    },
    createGitHubClient,
    review,
  };

  return { deps, io, client, review, createGitHubClient, outputs };
}

function statuses(h: Harness): string[] {
  return h.client.setCommitStatus.mock.calls.map((call) => `${String(call[0])}:${String(call[1])}`);
}

describe('run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('publishes the review, sets the status and the outputs', async () => {
    const h = harness();
    await run(h.deps);

    expect(statuses(h)).toEqual(['event-sha:pending', 'head-sha:success']);
    expect(h.client.upsertBotComment).toHaveBeenCalledTimes(1);
    expect(h.outputs).toEqual({
      skipped: 'false',
      verdict: 'APPROVED',
      score: '9',
      'critical-issues': '0',
      'review-url': 'https://github.com/acme/api/pull/9',
    });
    expect(h.io.setFailed).not.toHaveBeenCalled();
    expect(h.io.writeSummary).toHaveBeenCalledWith(expect.stringContaining('Score: 9/10'));
  });

  it('sanitizes the model output before publishing it', async () => {
    const h = harness();
    await run(h.deps);
    const body = h.client.upsertBotComment.mock.calls[0]?.[1] as string;
    expect(body).toContain('`@octocat`');
  });

  it('sets a failure status when changes are requested', async () => {
    const h = harness();
    h.review.mockResolvedValue(
      reviewResult({ verdict: 'CHANGES_REQUESTED', criticalIssuesCount: 2 }),
    );
    await run(h.deps);
    expect(statuses(h)).toContain('head-sha:failure');
    expect(h.client.setCommitStatus).toHaveBeenLastCalledWith(
      'head-sha',
      'failure',
      'Score: 9/10 — 2 critical issue(s) found',
    );
  });

  describe('fork pull requests (D09)', () => {
    it('are skipped with a warning before reading secrets or calling any API', async () => {
      const h = harness({
        event: { payload: payload({ headRepo: 'stranger/api' }) },
        inputs: { 'anthropic-api-key': '' },
      });
      await run(h.deps);

      expect(h.io.warning).toHaveBeenCalledWith(expect.stringContaining('fork'));
      expect(h.io.writeSummary).toHaveBeenCalledWith(expect.stringContaining('SECURITY.md'));
      expect(h.outputs['skipped']).toBe('true');
      expect(h.io.getInput).not.toHaveBeenCalled();
      expect(h.createGitHubClient).not.toHaveBeenCalled();
      expect(h.io.setFailed).not.toHaveBeenCalled();
    });
  });

  it('skips drafts without calling any API', async () => {
    const h = harness({ event: { payload: payload({ draft: true }) } });
    await run(h.deps);
    expect(h.outputs['skipped']).toBe('true');
    expect(h.io.info).toHaveBeenCalledWith(expect.stringContaining('draft'));
    expect(h.createGitHubClient).not.toHaveBeenCalled();
    expect(h.io.setFailed).not.toHaveBeenCalled();
  });

  it('fails clearly on pull_request_target', async () => {
    const h = harness({ event: { eventName: 'pull_request_target' } });
    await run(h.deps);
    expect(h.io.setFailed).toHaveBeenCalledWith(expect.stringContaining('pull_request_target'));
    expect(h.createGitHubClient).not.toHaveBeenCalled();
  });

  it('fails on invalid configuration before calling any API (D10)', async () => {
    const h = harness({ inputs: { 'ignored-patterns': '[a-z' } });
    await run(h.deps);
    expect(h.io.setFailed).toHaveBeenCalledWith(
      expect.stringContaining('Invalid regular expression'),
    );
    expect(h.createGitHubClient).not.toHaveBeenCalled();
  });

  it('marks a PR with only ignored files as success, not error (D05)', async () => {
    const h = harness({ context: prContext([]) });
    await run(h.deps);

    expect(statuses(h)).toEqual(['event-sha:pending', 'head-sha:success']);
    expect(h.client.setCommitStatus).toHaveBeenLastCalledWith(
      'head-sha',
      'success',
      'Skipped: no reviewable files',
    );
    expect(h.review).not.toHaveBeenCalled();
    expect(h.outputs['skipped']).toBe('true');
    expect(h.io.setFailed).not.toHaveBeenCalled();
  });

  describe('inline comments (D06)', () => {
    it('drops comments outside the diff and posts the rest', async () => {
      const h = harness();
      h.review.mockResolvedValue(
        reviewResult({
          inlineComments: [
            { path: 'src/a.ts', line: 2, body: 'cc @octocat' },
            { path: 'src/a.ts', line: 99, body: 'not in the diff' },
          ],
        }),
      );
      await run(h.deps);

      expect(h.client.createInlineComments).toHaveBeenCalledWith(9, 'head-sha', [
        { path: 'src/a.ts', line: 2, body: 'cc `@octocat`' },
      ]);
      expect(h.io.info).toHaveBeenCalledWith(expect.stringContaining('src/a.ts:99'));
    });

    it('turns a rejected review into a warning, keeping the job green', async () => {
      const h = harness();
      h.review.mockResolvedValue(
        reviewResult({ inlineComments: [{ path: 'src/a.ts', line: 2, body: 'x' }] }),
      );
      h.client.createInlineComments.mockRejectedValue(new Error('Unprocessable Entity'));
      await run(h.deps);

      expect(h.io.warning).toHaveBeenCalledWith(expect.stringContaining('Unprocessable Entity'));
      expect(statuses(h)).toContain('head-sha:success');
      expect(h.io.setFailed).not.toHaveBeenCalled();
    });
  });

  it('reports a failed review with an error status (D07)', async () => {
    const h = harness();
    h.review.mockRejectedValue(new ReviewBotError('truncated_response', 'answer was cut off'));
    await run(h.deps);

    expect(h.client.upsertBotComment).not.toHaveBeenCalled();
    expect(h.client.setCommitStatus).toHaveBeenLastCalledWith(
      'head-sha',
      'error',
      'Review failed: answer was cut off',
    );
    expect(h.io.setFailed).toHaveBeenCalledWith('PR Review Bot failed: answer was cut off');
  });

  it('still fails the job when the error status cannot be written', async () => {
    const h = harness();
    h.client.fetchPRContext.mockRejectedValue(new Error('Bad credentials'));
    h.client.setCommitStatus
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Resource not accessible'));
    await run(h.deps);

    expect(h.client.setCommitStatus).toHaveBeenLastCalledWith(
      'event-sha',
      'error',
      'Review failed: Bad credentials',
    );
    expect(h.io.setFailed).toHaveBeenCalledWith('PR Review Bot failed: Bad credentials');
  });

  it('reads the head SHA from the event instead of fetching the PR twice (D14)', async () => {
    const h = harness();
    await run(h.deps);
    expect(h.client.fetchPRContext).toHaveBeenCalledTimes(1);
    expect(h.client.setCommitStatus.mock.calls[0]?.[0]).toBe('event-sha');
  });
});
