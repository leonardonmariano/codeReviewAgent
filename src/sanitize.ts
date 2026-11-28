const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[^`]*?\1/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const MARKDOWN_IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const HTML_IMAGE = /<img\b[^>]*>/gi;
const MENTION = /(^|[^\w`@/.])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9_.-]+)?)/g;

/**
 * Makes model output safe to publish as a PR comment. The model reads text written by
 * the PR author, so its output may carry injected content. Outside code blocks this:
 * - removes HTML comments (hidden text, and fake copies of the bot's comment marker);
 * - removes images, which could load tracking pixels from external hosts;
 * - wraps @mentions and team mentions in inline code, so nobody gets notified.
 * Code blocks and inline code are left untouched.
 */
export function sanitizeReviewMarkdown(markdown: string): string {
  const withoutComments = markdown.replace(HTML_COMMENT, '');
  const lines = withoutComments.split('\n');
  const output: string[] = [];
  let openFence: string | null = null;

  for (const line of lines) {
    if (openFence !== null) {
      output.push(line);
      if (isClosingFence(line, openFence)) openFence = null;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence?.[1]) {
      openFence = fence[1];
      output.push(line);
      continue;
    }

    output.push(sanitizeProseLine(line));
  }

  return output.join('\n');
}

function isClosingFence(line: string, openFence: string): boolean {
  const trimmed = line.trim();
  const char = openFence.charAt(0);
  return trimmed.length >= openFence.length && [...trimmed].every((c) => c === char);
}

function sanitizeProseLine(line: string): string {
  let result = '';
  let lastIndex = 0;
  for (const match of line.matchAll(INLINE_CODE)) {
    const start = match.index ?? 0;
    result += sanitizeProse(line.slice(lastIndex, start)) + match[0];
    lastIndex = start + match[0].length;
  }
  return result + sanitizeProse(line.slice(lastIndex));
}

function sanitizeProse(text: string): string {
  return text
    .replace(MARKDOWN_IMAGE, (_match, alt: string) =>
      alt ? `[image removed: ${alt}]` : '[image removed]',
    )
    .replace(HTML_IMAGE, '[image removed]')
    .replace(MENTION, (_match, prefix: string, handle: string) => `${prefix}\`@${handle}\``);
}
