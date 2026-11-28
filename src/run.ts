import type { GitHubApi } from './github';
import type { EventContext, PullRequestEvent } from './event';
import type { InputReader } from './inputs';
import type { ActionInputs, PRContext, ReviewResult } from './types';
import { resolvePullRequestEvent } from './event';
import { readInputs } from './inputs';
import { partitionInlineComments } from './diff';
import { buildCommentBody, verdictToEmoji } from './parser';
import { getBotCommentMarker } from './prompt';
import { sanitizeReviewMarkdown } from './sanitize';

/** The parts of @actions/core the action uses, so tests can replace them. */
export interface ActionIO {
  getInput: InputReader;
  setOutput(name: string, value: string): void;
  info(message: string): void;
  warning(message: string): void;
  setFailed(message: string): void;
  writeSummary(markdown: string): Promise<void>;
}

export interface RunDependencies {
  readonly io: ActionIO;
  readonly event: EventContext;
  createGitHubClient(token: string, owner: string, repo: string): GitHubApi;
  review(context: PRContext, inputs: ActionInputs): Promise<ReviewResult>;
}

export async function run(deps: RunDependencies): Promise<void> {
  const { io } = deps;

  let pr: PullRequestEvent;
  let inputs: ActionInputs;
  try {
    pr = resolvePullRequestEvent(deps.event);
    if (pr.isFork) {
      await skip(
        io,
        'Skipped: this pull request comes from a fork. GitHub does not give workflows ' +
          'triggered by forks access to secrets (such as the Anthropic API key) or a token ' +
          'that can post comments, so the review cannot run. See SECURITY.md.',
        'warning',
      );
      return;
    }
    if (pr.isDraft) {
      await skip(
        io,
        'Skipped: the pull request is a draft. It will be reviewed when marked ready.',
      );
      return;
    }
    inputs = readInputs(io.getInput);
  } catch (err) {
    io.setFailed(`PR Review Bot: ${errorMessage(err)}`);
    return;
  }

  const client = deps.createGitHubClient(inputs.githubToken, pr.owner, pr.repo);
  let statusSha = pr.headSha;

  try {
    await client.setCommitStatus(statusSha, 'pending', 'AI review in progress...');

    const context = await client.fetchPRContext(
      pr.pullNumber,
      inputs.maxFiles,
      inputs.maxDiffLines,
      inputs.ignoredPatterns,
    );
    statusSha = context.headSha;

    if (context.files.length === 0) {
      await client.setCommitStatus(statusSha, 'success', 'Skipped: no reviewable files');
      await skip(
        io,
        'Skipped: every changed file is ignored (lock files, binaries, build output or ignored-patterns).',
      );
      return;
    }

    const result = await deps.review(context, inputs);

    const commentBody = buildCommentBody(
      sanitizeReviewMarkdown(result.rawContent),
      getBotCommentMarker(),
    );
    await client.upsertBotComment(pr.pullNumber, commentBody);

    await postInlineComments(io, client, pr.pullNumber, context, result);

    const commitState = result.verdict === 'CHANGES_REQUESTED' ? 'failure' : 'success';
    await client.setCommitStatus(
      statusSha,
      commitState,
      buildStatusDescription(result.score, result.criticalIssuesCount),
    );

    io.setOutput('skipped', 'false');
    io.setOutput('verdict', result.verdict);
    io.setOutput('score', String(result.score));
    io.setOutput('critical-issues', String(result.criticalIssuesCount));
    io.setOutput('review-url', `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.pullNumber}`);

    const summary =
      `Review complete: ${verdictToEmoji(result.verdict)} | Score: ${result.score}/10 | ` +
      `Critical issues: ${result.criticalIssuesCount} | ` +
      `Duration: ${Math.round(result.durationMs / 1000)}s`;
    io.info(summary);
    await io.writeSummary(`## PR Review Bot\n\n${summary}\n`);
  } catch (err) {
    const message = errorMessage(err);
    await client
      .setCommitStatus(statusSha, 'error', `Review failed: ${message.slice(0, 100)}`)
      .catch(() => undefined);
    io.setFailed(`PR Review Bot failed: ${message}`);
  }
}

/**
 * Inline comments are a bonus on top of the main review comment, so a problem here is
 * a warning, never a failed job.
 */
async function postInlineComments(
  io: ActionIO,
  client: GitHubApi,
  pullNumber: number,
  context: PRContext,
  result: ReviewResult,
): Promise<void> {
  const { valid, dropped } = partitionInlineComments(result.inlineComments, context.files);
  if (dropped.length > 0) {
    io.info(
      `Dropped ${dropped.length} inline comment(s) that point outside the diff: ` +
        dropped.map((c) => `${c.path}:${c.line}`).join(', '),
    );
  }

  const comments = valid.map((c) => ({ ...c, body: sanitizeReviewMarkdown(c.body) }));
  try {
    await client.createInlineComments(pullNumber, context.headSha, comments);
  } catch (err) {
    io.warning(`Could not post inline comments: ${errorMessage(err)}`);
  }
}

/** Ends the run without a review. Forks get a warning; expected skips are plain info. */
async function skip(
  io: ActionIO,
  reason: string,
  level: 'info' | 'warning' = 'info',
): Promise<void> {
  if (level === 'warning') io.warning(reason);
  else io.info(reason);
  io.setOutput('skipped', 'true');
  await io.writeSummary(`## PR Review Bot\n\n${reason}\n`);
}

function buildStatusDescription(score: number, criticalIssues: number): string {
  if (criticalIssues > 0) {
    return `Score: ${score}/10 — ${criticalIssues} critical issue(s) found`;
  }
  return `Score: ${score}/10 — Review complete`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
