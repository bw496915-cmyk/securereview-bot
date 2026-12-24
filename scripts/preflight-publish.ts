#!/usr/bin/env bun
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface PublishPreflightResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface PublishPreflightOptions {
  /** Override candidate .npmrc paths (tests pass [] to keep the environment deterministic). */
  readonly npmrcPaths?: readonly string[];
}

function defaultNpmrcPaths(env: Readonly<Record<string, string | undefined>>): string[] {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const expandHome = (path: string): string =>
    path === '~'
      ? home
      : path.startsWith('~/') || path.startsWith('~\\')
        ? join(home, path.slice(2))
        : path;
  const paths = new Set<string>();
  // Same resolution order as Bun/.npmrc: NPM_CONFIG_USERCONFIG, else XDG_CONFIG_HOME/.npmrc
  // when it exists, else $HOME/.npmrc; then the project .npmrc.
  const configured = env.NPM_CONFIG_USERCONFIG?.trim();
  if (configured) {
    const expanded = expandHome(configured);
    paths.add(isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded));
  } else {
    const xdg = env.XDG_CONFIG_HOME?.trim();
    const xdgNpmrc = xdg ? join(expandHome(xdg), '.npmrc') : null;
    if (xdgNpmrc && existsSync(xdgNpmrc)) paths.add(xdgNpmrc);
    else paths.add(join(home, '.npmrc'));
  }
  paths.add(join(process.cwd(), '.npmrc'));
  return [...paths];
}

/**
 * Fail before `bun publish` hits the network when the registry token is missing or was left as
 * the literal bunfig placeholder. Bun warns and drops an unset `$GITHUB_TOKEN`, but the publish
 * error that follows is easy to misread as a scope problem. Bun also supports `.npmrc` registry
 * credentials; if an .npmrc exists we allow the run without reading or printing its contents.
 */
export function checkGithubPublishToken(
  env?: Readonly<Record<string, string | undefined>>,
  options: PublishPreflightOptions = {},
): PublishPreflightResult {
  const resolvedEnv = env ?? process.env;
  for (const name of ['GITHUB_TOKEN', 'NPM_CONFIG_TOKEN'] as const) {
    const token = resolvedEnv[name]?.trim() ?? '';
    if (token && token !== `$${name}` && !token.startsWith('$') && token.length >= 10) {
      return { ok: true, message: `preflight: ${name} is present` };
    }
  }
  const authMode = resolvedEnv.PUBLISH_AUTH_MODE?.trim().toLowerCase();
  if (authMode === 'basic' || authMode === 'npmrc') {
    return {
      ok: true,
      message: `preflight: PUBLISH_AUTH_MODE=${authMode}; relying on registry credentials configured in bunfig/.npmrc`,
    };
  }
  const npmrc = (options.npmrcPaths ?? defaultNpmrcPaths(resolvedEnv)).find((path) =>
    existsSync(path),
  );
  if (npmrc) {
    return {
      ok: true,
      message:
        'preflight: GITHUB_TOKEN is unset; .npmrc exists, relying on its registry credentials (not inspected).' +
        ' If .npmrc references ${GITHUB_TOKEN}, export it — .npmrc leaves unset variables unresolved.',
    };
  }
  return {
    ok: false,
    message:
      'error: GITHUB_TOKEN and NPM_CONFIG_TOKEN are unset or literal placeholders, and no .npmrc credential fallback was found.\n' +
      '  Run: gh auth refresh -h github.com -s write:packages\n' +
      '  Then: $env:GITHUB_TOKEN = (gh auth token)   # PowerShell\n' +
      '  Or:   export GITHUB_TOKEN=$(gh auth token)  # bash\n' +
      '  Or:   export NPM_CONFIG_TOKEN=...            # registry-agnostic token variable\n' +
      '  Or use a .npmrc with //npm.pkg.github.com/:_authToken=...\n' +
      '  Or set PUBLISH_AUTH_MODE=basic when using [install.scopes] username/password in bunfig.\n' +
      '  Confirm the token includes the write:packages scope before publishing.',
  };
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
