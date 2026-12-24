#!/usr/bin/env bun
export interface PublishPreflightResult {
  readonly ok: boolean;
  readonly message: string;
}

/**
 * Fail before `bun publish` hits the network when the registry token is missing or was left as
 * the literal bunfig placeholder. Bun warns and drops an unset `$GITHUB_TOKEN`, but the publish
 * error that follows is easy to misread as a scope problem.
 */
export function checkGithubPublishToken(
  env?: Readonly<Record<string, string | undefined>>,
): PublishPreflightResult {
  const token = (env ?? process.env).GITHUB_TOKEN?.trim() ?? '';
  if (!token || token === '$GITHUB_TOKEN' || token.startsWith('$') || token.length < 10) {
    return {
      ok: false,
      message:
        'error: GITHUB_TOKEN is unset or is a literal $GITHUB_TOKEN.\n' +
        '  Run: gh auth refresh -h github.com -s write:packages\n' +
        '  Then: $env:GITHUB_TOKEN = (gh auth token)   # PowerShell\n' +
        '  Or:   export GITHUB_TOKEN=$(gh auth token)  # bash\n' +
        '  Confirm the token includes the write:packages scope before publishing.',
    };
  }
  return { ok: true, message: 'preflight: GITHUB_TOKEN is present' };
}

if (import.meta.main) {
  const result = checkGithubPublishToken();
  if (result.ok) {
    console.log(result.message);
    process.exitCode = 0;
  } else {
    console.error(result.message);
    process.exitCode = 1;
  }
}
