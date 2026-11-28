import { describe, it, expect } from 'vitest';
import { sanitizeReviewMarkdown } from '../src/sanitize';

describe('sanitizeReviewMarkdown', () => {
  it('wraps user and team mentions in inline code', () => {
    expect(sanitizeReviewMarkdown('Ping @octocat and @acme/security now')).toBe(
      'Ping `@octocat` and `@acme/security` now',
    );
  });

  it('leaves e-mail addresses and URLs alone', () => {
    const text = 'Mail dev@example.com or see https://example.com/@user';
    expect(sanitizeReviewMarkdown(text)).toBe(text);
  });

  it('does not touch mentions inside inline code or code blocks', () => {
    const text = ['Use `@Decorator()` here', '```ts', '@Injectable()', 'class A {}', '```'].join(
      '\n',
    );
    expect(sanitizeReviewMarkdown(text)).toBe(text);
  });

  it('resumes sanitizing after a code block closes', () => {
    const text = ['```', '@inside', '```', '@outside'].join('\n');
    expect(sanitizeReviewMarkdown(text)).toBe(['```', '@inside', '```', '`@outside`'].join('\n'));
  });

  it('respects longer fences that contain shorter ones', () => {
    const text = ['````md', '```', '@inside', '```', '````', '@outside'].join('\n');
    expect(sanitizeReviewMarkdown(text).split('\n').at(-1)).toBe('`@outside`');
    expect(sanitizeReviewMarkdown(text)).toContain('\n@inside\n');
  });

  it('removes HTML comments, including forged bot markers', () => {
    expect(sanitizeReviewMarkdown('a <!-- pr-review-bot --> b <!-- hidden\ntext --> c')).toBe(
      'a  b  c',
    );
  });

  it('removes markdown and HTML images', () => {
    expect(sanitizeReviewMarkdown('![pixel](https://evil.example/t.gif) and <img src="x">')).toBe(
      '[image removed: pixel] and [image removed]',
    );
    expect(sanitizeReviewMarkdown('![](https://evil.example/t.gif)')).toBe('[image removed]');
  });

  it('keeps ordinary review markdown unchanged', () => {
    const text = '## 📋 Resumo\n- **Score:** 7/10\n[docs](https://example.com)';
    expect(sanitizeReviewMarkdown(text)).toBe(text);
  });
});
