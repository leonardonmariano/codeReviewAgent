import Anthropic from '@anthropic-ai/sdk';
import type { ActionInputs, PRContext, ReviewResult } from './types';
import { ReviewBotError } from './types';
import { buildSystemPrompt, buildUserPrompt } from './prompt';
import { parseReview } from './parser';

const MODEL = 'claude-sonnet-4-6';
export const MAX_TOKENS = 16000;
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

export async function runReview(context: PRContext, inputs: ActionInputs): Promise<ReviewResult> {
  if (context.files.length === 0) {
    throw new ReviewBotError('no_diff', 'No reviewable files found in this PR');
  }

  const client = new Anthropic({ apiKey: inputs.anthropicApiKey });
  const startMs = Date.now();
  const rawContent = await callClaudeWithRetry(client, context, inputs);
  const durationMs = Date.now() - startMs;

  return parseReview(rawContent, durationMs);
}

async function callClaudeWithRetry(
  client: Anthropic,
  context: PRContext,
  inputs: ActionInputs,
): Promise<string> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
      await sleep(delay);
    }

    try {
      return await callClaude(client, context, inputs);
    } catch (err) {
      // Our own errors describe a complete answer that cannot be used (cut off, refused,
      // empty). Asking again would cost the same and very likely fail the same way.
      if (err instanceof ReviewBotError) throw err;

      lastError = err instanceof Error ? err : new Error(String(err));

      if (isRateLimitError(err)) {
        const retryAfter = extractRetryAfter(err);
        await sleep(retryAfter ?? BASE_DELAY_MS * Math.pow(2, attempt));
        continue;
      }

      if (isNonRetryableError(err)) {
        throw new ReviewBotError('api_error', lastError.message);
      }
    }
  }

  throw new ReviewBotError(
    'api_error',
    `Claude API failed after ${MAX_RETRIES} attempts: ${lastError?.message ?? 'unknown error'}`,
  );
}

async function callClaude(
  client: Anthropic,
  context: PRContext,
  inputs: ActionInputs,
): Promise<string> {
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: buildSystemPrompt(),
    messages: [
      {
        role: 'user',
        content: buildUserPrompt(context, inputs),
      },
    ],
  });

  if (message.stop_reason === 'max_tokens') {
    throw new ReviewBotError(
      'truncated_response',
      `Claude's answer was cut off at the ${MAX_TOKENS}-token limit, so the review was not ` +
        'published. Try lowering max-files or max-diff-lines.',
    );
  }

  // `refusal` is newer than this SDK's type definitions, so compare it as a plain string.
  if ((message.stop_reason as string | null) === 'refusal') {
    throw new ReviewBotError('api_error', 'Claude declined to review this pull request.');
  }

  const textBlock = message.content.find((b) => b.type === 'text');
  if (!textBlock || textBlock.type !== 'text') {
    throw new ReviewBotError('parse_error', 'Claude returned no text content');
  }

  return textBlock.text;
}

function isRateLimitError(err: unknown): boolean {
  if (err instanceof Anthropic.RateLimitError) return true;
  if (err instanceof Error && err.message.toLowerCase().includes('rate limit')) return true;
  return false;
}

function isNonRetryableError(err: unknown): boolean {
  if (err instanceof Anthropic.AuthenticationError) return true;
  if (err instanceof Anthropic.PermissionDeniedError) return true;
  if (err instanceof Anthropic.NotFoundError) return true;
  if (err instanceof Anthropic.BadRequestError) return true;
  return false;
}

function extractRetryAfter(err: unknown): number | null {
  if (err instanceof Anthropic.RateLimitError) {
    const header = (err as { headers?: Record<string, string> }).headers?.['retry-after'];
    if (header) {
      const seconds = parseInt(header, 10);
      if (!isNaN(seconds)) return seconds * 1000;
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
