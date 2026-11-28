import * as core from '@actions/core';
import * as github from '@actions/github';
import { GitHubClient } from './github';
import { runReview } from './reviewer';
import { run } from './run';

run({
  io: {
    getInput: (name, options) => core.getInput(name, options),
    setOutput: (name, value) => core.setOutput(name, value),
    info: (message) => core.info(message),
    warning: (message) => core.warning(message),
    setFailed: (message) => core.setFailed(message),
    writeSummary: async (markdown) => {
      // GITHUB_STEP_SUMMARY is missing outside GitHub Actions; the summary is optional.
      if (!process.env['GITHUB_STEP_SUMMARY']) return;
      await core.summary.addRaw(markdown).write();
    },
  },
  event: {
    eventName: github.context.eventName,
    payload: github.context.payload,
    repository: process.env['GITHUB_REPOSITORY'],
  },
  createGitHubClient: (token, owner, repo) => new GitHubClient(token, owner, repo),
  review: runReview,
}).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  core.setFailed(`Unexpected error: ${message}`);
});
