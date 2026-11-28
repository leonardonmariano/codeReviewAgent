import { describe, it, expect } from 'vitest';
import {
  readInputs,
  parseIntegerInput,
  parseSeverityThreshold,
  compileIgnoredPatterns,
} from '../src/inputs';
import type { InputReader } from '../src/inputs';
import { ReviewBotError } from '../src/types';

function reader(values: Record<string, string>): InputReader {
  return (name, options) => {
    const value = values[name] ?? '';
    if (options?.required && !value) throw new Error(`Input required and not supplied: ${name}`);
    return value;
  };
}

const REQUIRED = { 'github-token': 'ghs_token', 'anthropic-api-key': 'sk-ant-key' };

describe('readInputs', () => {
  it('applies defaults when optional inputs are empty', () => {
    const inputs = readInputs(reader(REQUIRED));
    expect(inputs).toEqual({
      githubToken: 'ghs_token',
      anthropicApiKey: 'sk-ant-key',
      maxFiles: 30,
      maxDiffLines: 500,
      severityThreshold: 'warning',
      ignoredPatterns: [],
    });
  });

  it('reads every optional input', () => {
    const inputs = readInputs(
      reader({
        ...REQUIRED,
        'max-files': '10',
        'max-diff-lines': '200',
        'severity-threshold': 'Critical',
        'ignored-patterns': '^docs/\n\n  \\.snap$  \n',
      }),
    );
    expect(inputs.maxFiles).toBe(10);
    expect(inputs.maxDiffLines).toBe(200);
    expect(inputs.severityThreshold).toBe('critical');
    expect(inputs.ignoredPatterns.map((p) => p.source)).toEqual(['^docs\\/', '\\.snap$']);
  });

  it('fails when a required input is missing', () => {
    expect(() => readInputs(reader({ 'github-token': 'x' }))).toThrow(/anthropic-api-key/);
  });
});

describe('parseIntegerInput', () => {
  it('returns the default for an empty value', () => {
    expect(parseIntegerInput('max-files', '  ', 30, 1, 100)).toBe(30);
  });

  it.each(['abc', '1.5', '-3', '10files'])('rejects non-integer value %s', (raw) => {
    expect(() => parseIntegerInput('max-files', raw, 30, 1, 100)).toThrow(ReviewBotError);
    expect(() => parseIntegerInput('max-files', raw, 30, 1, 100)).toThrow(/must be an integer/);
  });

  it('rejects values out of range', () => {
    expect(() => parseIntegerInput('max-files', '0', 30, 1, 100)).toThrow(/between 1 and 100/);
    expect(() => parseIntegerInput('max-files', '101', 30, 1, 100)).toThrow(/between 1 and 100/);
  });
});

describe('parseSeverityThreshold', () => {
  it('defaults to warning', () => {
    expect(parseSeverityThreshold('')).toBe('warning');
  });

  it('rejects unknown values', () => {
    expect(() => parseSeverityThreshold('info')).toThrow(/critical, warning/);
  });
});

describe('compileIgnoredPatterns', () => {
  it('reports an invalid regular expression as a config error', () => {
    let error: unknown;
    try {
      compileIgnoredPatterns('^docs/\n[a-z');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ReviewBotError);
    expect(error).toMatchObject({ type: 'config_error' });
    expect((error as Error).message).toContain('[a-z');
  });

  it('rejects overly long patterns', () => {
    expect(() => compileIgnoredPatterns('a'.repeat(257))).toThrow(/longer than 256/);
  });
});
