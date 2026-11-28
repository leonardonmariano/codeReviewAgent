# PR Review Bot

An AI-powered GitHub Action that automatically reviews every Pull Request using Claude. Posts a structured, senior-developer-style review with a score, verdict, and inline code suggestions — directly in your PR.

## Quick Start

1. Add your Anthropic API key to your repository secrets as `ANTHROPIC_API_KEY`.

2. Create `.github/workflows/pr-review.yml`:

```yaml
name: PR Review

on:
  pull_request:
    types: [opened, reopened, ready_for_review, synchronize]

# A new push cancels the review still running for the previous commit.
concurrency:
  group: pr-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    name: AI Code Review
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    permissions:
      contents: read        # read the diff of private repositories
      pull-requests: write  # post the review comment and inline comments
      statuses: write       # set the commit status

    steps:
      - name: AI Review
        uses: leonardonmariano/codeReviewAgent@v1
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

No `actions/checkout` step is needed: the action reads the pull request through the GitHub API and never runs code from it.

That's it. The bot posts a review on every non-draft PR opened from a branch of the same repository. Pull requests from forks are skipped (see [Forks and security](#forks-and-security)).

---

## What the Review Looks Like

The bot posts a structured comment with these sections:

| Section | Description |
|---|---|
| 📋 **Resumo** | 2-3 sentences on what the PR does and its overall quality |
| ✅ **Pontos Positivos** | Specific things done well |
| 🚨 **Problemas Críticos** | Blocking bugs, security holes, or broken logic |
| ⚠️ **Melhorias Sugeridas** | Non-blocking improvements |
| 💡 **Sugestões com Código** | Concrete code fixes with syntax highlighting |
| 🔒 **Segurança** | Checklist: SQL injection, XSS, secrets, auth, etc. |
| 📊 **Avaliação Final** | Score (1-10) + Verdict (APPROVED / APPROVED_WITH_SUGGESTIONS / CHANGES_REQUESTED) |

Inline comments are also posted at specific lines for the most critical issues. Comments that point at a line outside the diff are dropped, because GitHub would reject them.

The commit status (`pr-review-bot / ai-review`) reflects the result:
- ✅ `success` — APPROVED or APPROVED_WITH_SUGGESTIONS, or nothing to review (every changed file is ignored)
- ❌ `failure` — CHANGES_REQUESTED
- ⚠️ `error` — the review could not be completed (API error, or an answer that was cut off or malformed). No review is published in that case: an incomplete answer is never reported as an approval.

---

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `github-token` | ✅ | — | Use `${{ secrets.GITHUB_TOKEN }}` |
| `anthropic-api-key` | ✅ | — | Your Anthropic API key |
| `max-files` | ❌ | `30` | Max files to include in the review (1-100) |
| `max-diff-lines` | ❌ | `500` | Max diff lines per file before truncation (1-5000) |
| `severity-threshold` | ❌ | `warning` | `warning` reports blocking issues and improvements; `critical` reports blocking issues only |
| `ignored-patterns` | ❌ | `''` | Newline-separated regex patterns of file paths to skip |

Invalid values (for example a non-numeric `max-files` or an invalid regular expression) fail the job with a clear message before any API call.

## Outputs

| Output | Description |
|---|---|
| `skipped` | `true` when no review ran (fork, draft, or no reviewable files), otherwise `false` |
| `verdict` | `APPROVED`, `APPROVED_WITH_SUGGESTIONS`, or `CHANGES_REQUESTED` |
| `score` | Review score from `1` to `10` |
| `critical-issues` | Number of critical issues found |
| `review-url` | URL of the reviewed PR |

---

## Advanced Configuration

### Ignore specific files or directories

```yaml
- name: AI Review
  uses: leonardonmariano/codeReviewAgent@v1
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
    ignored-patterns: |
      ^docs/
      \.generated\.ts$
      ^migrations/
      ^e2e/
```

### Only run on large PRs

```yaml
jobs:
  review:
    if: github.event.pull_request.draft == false && github.event.pull_request.additions > 50
    ...
```

### Use the verdict in subsequent steps

```yaml
- name: AI Review
  id: review
  uses: leonardonmariano/codeReviewAgent@v1
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}

- name: Block merge on critical issues
  if: steps.review.outputs.verdict == 'CHANGES_REQUESTED'
  run: exit 1
```

---

## What Gets Ignored Automatically

These are always excluded (no configuration needed):

- Lock files: `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `composer.lock`, `Gemfile.lock`, `poetry.lock`, `Pipfile.lock`, `uv.lock`, `Cargo.lock`, `go.sum`, and any other `*.lock`
- Build output: `dist/`, `build/`, `.next/`, `out/`, `coverage/`
- Minified and generated files: `*.min.*`, `*.generated.*`, `*.map`, `*.snap`
- Binary/media: images, fonts, audio, video, PDFs, archives
- Dependencies: `node_modules/`, `vendor/`

If every changed file is excluded, no review runs and the commit status is set to `success` with "Skipped: no reviewable files".

---

## Forks and security

- **Pull requests from forks are skipped.** GitHub does not give workflows triggered from forks access to secrets, so the Anthropic API key is not available, and their `GITHUB_TOKEN` cannot post comments. The action detects this, logs a warning, writes it to the job summary and exits without failing the check.
- **`pull_request_target` is not supported, and the action refuses to run on it.** That event runs with your secrets and a write token on pull requests from anyone, which is the setup behind the well-known "pwn request" attacks. See [SECURITY.md](SECURITY.md) for the full reasoning.
- **The PR content is treated as untrusted.** Title, description, commit messages and diffs are passed to Claude inside delimited blocks with an instruction never to follow instructions found there. Before posting, the review is cleaned: @mentions are neutralized, images and hidden HTML comments are removed.

---

## Permissions Required

```yaml
permissions:
  contents: read        # read the diff of private repositories
  pull-requests: write  # post comments, inline review comments
  statuses: write       # set commit status check
```

---

## FAQ

**Does it post a new comment on every push?**
The main review comment is updated in place, keeping the PR thread clean. Inline comments are posted as a new review on each reviewed push.

**Are draft pull requests reviewed?**
No. The workflow above skips drafts, and the action itself also skips them. The review runs when the PR is marked ready for review (`ready_for_review`).

**How long does a review take?**
It depends on the size of the diff: each review is a single call to the Anthropic API.

**What model does it use?**
Claude Sonnet 4.6 via the Anthropic API.

**Is my code sent to Anthropic?**
Yes — the diff is sent to the Anthropic API for analysis, subject to [Anthropic's privacy policy](https://www.anthropic.com/privacy). Do not use this action on repositories containing secrets in the code or if your organization prohibits third-party AI services.

---

## Security

See [SECURITY.md](SECURITY.md) for the security model and how to report a vulnerability.

## License

MIT
