import { ReviewBotError } from './types';

/** The subset of the webhook payload this action reads. */
export interface PullRequestPayload {
  readonly pull_request?: {
    readonly number?: number;
    readonly draft?: boolean;
    readonly head?: {
      readonly sha?: string;
      readonly repo?: { readonly full_name?: string } | null;
    };
    readonly base?: {
      readonly repo?: { readonly full_name?: string } | null;
    };
  };
  readonly repository?: {
    readonly name?: string;
    readonly owner?: { readonly login?: string };
  };
}

export interface EventContext {
  readonly eventName: string | undefined;
  readonly payload: PullRequestPayload;
  /** Value of GITHUB_REPOSITORY ("owner/repo"), used when the payload has no repository. */
  readonly repository: string | undefined;
}

export interface PullRequestEvent {
  readonly owner: string;
  readonly repo: string;
  readonly pullNumber: number;
  readonly headSha: string;
  readonly isDraft: boolean;
  /** True when the PR comes from another repository, where secrets are not available. */
  readonly isFork: boolean;
}

/**
 * Validates the triggering event and extracts what the action needs from it.
 *
 * Only `pull_request` is supported. `pull_request_target` is rejected on purpose: it
 * runs with secrets and a write token on code from forks (see SECURITY.md).
 */
export function resolvePullRequestEvent(event: EventContext): PullRequestEvent {
  if (event.eventName === 'pull_request_target') {
    throw new ReviewBotError(
      'unsupported_event',
      'The pull_request_target event is not supported because it exposes secrets and a ' +
        'write token to pull requests from forks. Use the pull_request event. See SECURITY.md.',
    );
  }

  if (event.eventName !== 'pull_request') {
    throw new ReviewBotError(
      'unsupported_event',
      `This action only runs on pull_request events (got: ${event.eventName ?? 'none'}).`,
    );
  }

  const pr = event.payload.pull_request;
  const pullNumber = pr?.number;
  const headSha = pr?.head?.sha;
  if (!pr || !pullNumber || !headSha) {
    throw new ReviewBotError(
      'unsupported_event',
      'Could not read the pull request number and head SHA from the event payload.',
    );
  }

  const { owner, repo } = resolveRepository(event);
  const baseRepo = pr.base?.repo?.full_name ?? `${owner}/${repo}`;
  // A deleted fork has head.repo === null: treat it as a fork too.
  const headRepo = pr.head?.repo?.full_name;

  return {
    owner,
    repo,
    pullNumber,
    headSha,
    isDraft: pr.draft === true,
    isFork: headRepo === undefined || headRepo.toLowerCase() !== baseRepo.toLowerCase(),
  };
}

function resolveRepository(event: EventContext): { owner: string; repo: string } {
  const owner = event.payload.repository?.owner?.login;
  const repo = event.payload.repository?.name;
  if (owner && repo) return { owner, repo };

  const [envOwner, envRepo] = (event.repository ?? '').split('/');
  if (envOwner && envRepo) return { owner: envOwner, repo: envRepo };

  throw new ReviewBotError(
    'unsupported_event',
    'Could not determine the repository from the event payload or GITHUB_REPOSITORY.',
  );
}
