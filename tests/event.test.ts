import { describe, it, expect } from 'vitest';
import { resolvePullRequestEvent } from '../src/event';
import type { EventContext, PullRequestPayload } from '../src/event';
import { ReviewBotError } from '../src/types';

function pullRequestPayload(
  overrides: {
    draft?: boolean;
    headRepo?: string | null;
  } = {},
): PullRequestPayload {
  return {
    pull_request: {
      number: 7,
      draft: overrides.draft ?? false,
      head: {
        sha: 'abc123',
        repo: overrides.headRepo === null ? null : { full_name: overrides.headRepo ?? 'acme/api' },
      },
      base: { repo: { full_name: 'acme/api' } },
    },
    repository: { name: 'api', owner: { login: 'acme' } },
  };
}

function event(payload: PullRequestPayload, eventName = 'pull_request'): EventContext {
  return { eventName, payload, repository: 'acme/api' };
}

describe('resolvePullRequestEvent', () => {
  it('reads a same-repository pull request', () => {
    expect(resolvePullRequestEvent(event(pullRequestPayload()))).toEqual({
      owner: 'acme',
      repo: 'api',
      pullNumber: 7,
      headSha: 'abc123',
      isDraft: false,
      isFork: false,
    });
  });

  it('flags pull requests from forks', () => {
    const result = resolvePullRequestEvent(event(pullRequestPayload({ headRepo: 'stranger/api' })));
    expect(result.isFork).toBe(true);
  });

  it('treats a deleted fork (head.repo null) as a fork', () => {
    const result = resolvePullRequestEvent(event(pullRequestPayload({ headRepo: null })));
    expect(result.isFork).toBe(true);
  });

  it('compares repository names case-insensitively', () => {
    const result = resolvePullRequestEvent(event(pullRequestPayload({ headRepo: 'ACME/API' })));
    expect(result.isFork).toBe(false);
  });

  it('flags drafts', () => {
    expect(resolvePullRequestEvent(event(pullRequestPayload({ draft: true }))).isDraft).toBe(true);
  });

  it('rejects pull_request_target and points to SECURITY.md', () => {
    const run = (): unknown =>
      resolvePullRequestEvent(event(pullRequestPayload(), 'pull_request_target'));
    expect(run).toThrow(ReviewBotError);
    expect(run).toThrow(/pull_request_target.*SECURITY\.md/s);
  });

  it('rejects other events', () => {
    expect(() => resolvePullRequestEvent(event({}, 'push'))).toThrow(/got: push/);
    expect(() =>
      resolvePullRequestEvent({ eventName: undefined, payload: {}, repository: undefined }),
    ).toThrow(/got: none/);
  });

  it('fails when the payload has no pull request data', () => {
    expect(() => resolvePullRequestEvent(event({}))).toThrow(/pull request number/);
  });

  it('falls back to GITHUB_REPOSITORY when the payload has no repository', () => {
    const payload = { ...pullRequestPayload(), repository: undefined };
    const result = resolvePullRequestEvent({
      eventName: 'pull_request',
      payload,
      repository: 'acme/api',
    });
    expect(result).toMatchObject({ owner: 'acme', repo: 'api', isFork: false });
  });

  it('fails when the repository cannot be determined', () => {
    const payload = { ...pullRequestPayload(), repository: undefined };
    expect(() =>
      resolvePullRequestEvent({ eventName: 'pull_request', payload, repository: undefined }),
    ).toThrow(/repository/);
  });
});
