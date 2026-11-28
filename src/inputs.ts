import type { ActionInputs, SeverityThreshold } from './types';
import { ReviewBotError } from './types';

export type InputReader = (name: string, options?: { required?: boolean }) => string;

const MAX_PATTERN_LENGTH = 256;
const SEVERITY_THRESHOLDS: readonly SeverityThreshold[] = ['critical', 'warning'];

/**
 * Reads and validates every action input. Invalid configuration fails fast with a
 * `config_error`, before any call to the GitHub or Anthropic APIs.
 */
export function readInputs(getInput: InputReader): ActionInputs {
  return {
    githubToken: getInput('github-token', { required: true }),
    anthropicApiKey: getInput('anthropic-api-key', { required: true }),
    maxFiles: parseIntegerInput('max-files', getInput('max-files'), 30, 1, 100),
    maxDiffLines: parseIntegerInput('max-diff-lines', getInput('max-diff-lines'), 500, 1, 5000),
    severityThreshold: parseSeverityThreshold(getInput('severity-threshold')),
    ignoredPatterns: compileIgnoredPatterns(getInput('ignored-patterns')),
  };
}

export function parseIntegerInput(
  name: string,
  raw: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const value = raw.trim();
  if (value === '') return defaultValue;

  if (!/^\d+$/.test(value)) {
    throw new ReviewBotError('config_error', `Input "${name}" must be an integer, got "${value}".`);
  }

  const parsed = Number(value);
  if (parsed < min || parsed > max) {
    throw new ReviewBotError(
      'config_error',
      `Input "${name}" must be between ${min} and ${max}, got ${parsed}.`,
    );
  }
  return parsed;
}

export function parseSeverityThreshold(raw: string): SeverityThreshold {
  const value = raw.trim().toLowerCase();
  if (value === '') return 'warning';
  if ((SEVERITY_THRESHOLDS as readonly string[]).includes(value)) {
    return value as SeverityThreshold;
  }
  throw new ReviewBotError(
    'config_error',
    `Input "severity-threshold" must be one of: ${SEVERITY_THRESHOLDS.join(', ')}. Got "${raw}".`,
  );
}

export function compileIgnoredPatterns(raw: string): readonly RegExp[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((pattern) => {
      if (pattern.length > MAX_PATTERN_LENGTH) {
        throw new ReviewBotError(
          'config_error',
          `Pattern in "ignored-patterns" is longer than ${MAX_PATTERN_LENGTH} characters.`,
        );
      }
      try {
        return new RegExp(pattern);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new ReviewBotError(
          'config_error',
          `Invalid regular expression in "ignored-patterns": ${pattern} (${reason})`,
        );
      }
    });
}
