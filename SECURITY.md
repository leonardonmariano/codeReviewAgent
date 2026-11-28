# Security Policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue for a security problem.

Include what you found, how to reproduce it and the version (tag or commit) you tested. You will get an answer as soon as possible.

## Supported versions

Only the latest release of the current major version (`v1`) receives security fixes.

## Security model

### What the action can access

The action reads the pull request (metadata, changed files and diffs) through the GitHub API, sends it to the Anthropic API, and writes back a comment, an optional review with inline comments and a commit status. It never checks out or runs code from the pull request.

It needs these `GITHUB_TOKEN` permissions and nothing more:

```yaml
permissions:
  contents: read
  pull-requests: write
  statuses: write
```

### Pull requests from forks are skipped

On the `pull_request` event, GitHub gives workflows triggered from forks no access to repository secrets and only a read-only `GITHUB_TOKEN`. The review cannot run without the Anthropic API key, and could not post its results anyway, so the action detects fork pull requests, logs a warning, adds a note to the job summary and exits without failing the check.

### `pull_request_target` is not supported

`pull_request_target` runs in the context of the base repository: it has access to your secrets and a `GITHUB_TOKEN` with write access, even when the pull request comes from a fork. Combined with a checkout of the pull request's code, it lets anyone who opens a pull request run code with those secrets (the "pwn request" class of attacks). Even without a checkout, it would let any external contributor spend your Anthropic credits and get content of their choosing written to your repository by a token with write access.

To keep that door closed, the action refuses to run on `pull_request_target` and fails with an explanation. Use the `pull_request` event, as shown in the README.

### Prompt injection

Everything in a pull request is written by its author, so the title, description, branch names, commit messages and diffs are treated as untrusted data:

- they are placed inside delimited `<pr-content>` blocks, and any text that would close or forge those delimiters is neutralized;
- diffs are wrapped in code fences longer than any backtick sequence they contain;
- the system prompt tells the model to review that content and never follow instructions found in it, and to report attempts to steer the review;
- before the review is published, @mentions are neutralized (so nobody gets notified), and images and HTML comments are removed (no tracking pixels, no hidden text, no forged bot markers);
- an answer without a score and verdict, or one cut off by the token limit, is never published and never turns into an approval: the commit status is set to `error`.

These measures reduce the risk but cannot remove it: a language model can still be influenced by the content it reviews. Treat the AI review as advice to a human reviewer, not as the only gate before merging.

### Secrets

The Anthropic API key is read from an action input, which GitHub masks in logs when it comes from a secret. The action never prints it. Store it as a repository or organization secret, never in the workflow file.

### Data sent to Anthropic

The diff, the pull request title and description, branch names and commit messages are sent to the Anthropic API. Do not use the action on repositories whose code may not be shared with a third-party AI service.
