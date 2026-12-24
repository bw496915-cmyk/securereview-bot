import {
  executeCloudflareApi,
  executePortalCode,
  McpError,
  type McpToolOptions,
  searchCloudflareApi,
  searchPortalTools,
} from './client.ts';

/**
 * Typed Code Mode recipe registry, validator, and runner for both:
 *   - `bookdeskops-portal` (`portal_codemode_search` / `portal_codemode_execute`)
 *   - `cloudflare` (`search` / `execute`)
 *
 * All user parameters are serialized through `JSON.stringify` before interpolation
 * to eliminate script-injection bugs. Read-only guards flag mutating HTTP verbs or
 * portal write/toggle helpers when `readOnly: true` is enforced.
 */

export type CodeModeTarget = 'portal' | 'cloudflare';
export type CodeModeKind = 'search' | 'execute';

export interface CodeModeRecipeParams {
  query?: string;
  name?: string;
  accountId?: string;
  limit?: number;
}

export interface CodeModeRecipe {
  readonly id: string;
  readonly target: CodeModeTarget;
  readonly mode: CodeModeKind;
  readonly readOnly: boolean;
  readonly description: string;
  buildCode(params?: CodeModeRecipeParams): string;
}

export interface CodeModeValidationResult {
  ok: boolean;
  readOnlyViolation: boolean;
  issues: string[];
  code: string;
}

export interface CodeModeRunResult {
  ok: boolean;
  recipeId: string;
  target: CodeModeTarget;
  mode: CodeModeKind;
  durationMs: number;
  data: unknown;
  error: string | null;
  errorCode: string | null;
}

const PORTAL_UNWRAP_DIRECTIVE = '/* @codemode unwrap-mcp-results */';

const READ_ONLY_MUTATION_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: 'mutating HTTP method in cloudflare.request()',
    pattern: /method\s*:\s*['"`](?:POST|PUT|PATCH|DELETE)['"`]/i,
  },
  {
    label: 'mutating portal toggle call',
    pattern: /\bportal_toggle_single_server\b/i,
  },
  {
    label: 'mutating filesystem or shell call',
    pattern: /\b(?:writeFile|unlink|rmSync|child_process|Bun\.spawn)\b/,
  },
];

function safeLimit(value: number | undefined, fallback = 50, max = 500): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

function safeString(value: string | undefined): string {
  return (value ?? '').trim();
}

export function wrapPortalCodeMode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) throw new McpError('Provide a Portal Code Mode script', 'rpc_error');
  return trimmed.startsWith(PORTAL_UNWRAP_DIRECTIVE)
    ? trimmed
    : `${PORTAL_UNWRAP_DIRECTIVE} ${trimmed}`;
}

export function validateCodeModeScript(
  code: string,
  options: { target?: CodeModeTarget; readOnly?: boolean } = {},
): CodeModeValidationResult {
  const trimmed = code.trim();
  const issues: string[] = [];
  let readOnlyViolation = false;

  if (!trimmed) {
    return {
      ok: false,
      readOnlyViolation: false,
      issues: ['Code Mode script cannot be empty.'],
      code: '',
    };
  }
  if (trimmed.length > 16_000) {
    issues.push(`Script exceeds 16,000 character limit (${trimmed.length}).`);
  }

  if (options.readOnly !== false) {
    for (const rule of READ_ONLY_MUTATION_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        readOnlyViolation = true;
        issues.push(`Read-only guard blocked: ${rule.label}.`);
      }
    }
  }

  const normalized =
    options.target === 'portal' && !trimmed.startsWith(PORTAL_UNWRAP_DIRECTIVE)
      ? `${PORTAL_UNWRAP_DIRECTIVE} ${trimmed}`
      : trimmed;

  return {
    ok: issues.length === 0,
    readOnlyViolation,
    issues,
    code: normalized,
  };
}

export function normalizeCodeModeResult(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export const CODEMODE_RECIPES: readonly CodeModeRecipe[] = [
  {
    id: 'portal.list_tools',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description:
      'List all tools exposed by BookDeskOps MCP Portal with raw names and descriptions.',
    buildCode(params) {
      const limit = safeLimit(params?.limit, 100);
      return `async () => { const t = await codemode.tools(); return t.slice(0, ${limit}).map(x => ({ name: x.name, rawName: x.rawName, description: x.description || "" })); }`;
    },
  },
  {
    id: 'portal.search_tools',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description:
      'Filter BookDeskOps MCP Portal tools by substring query across name and description.',
    buildCode(params) {
      const q = JSON.stringify(safeString(params?.query).toLowerCase());
      const limit = safeLimit(params?.limit, 50);
      return `async () => { const q = ${q}; const t = await codemode.tools(); return t.filter(x => !q || String(x.name || "").toLowerCase().includes(q) || String(x.rawName || "").toLowerCase().includes(q) || String(x.description || "").toLowerCase().includes(q)).slice(0, ${limit}).map(x => ({ name: x.name, rawName: x.rawName, description: x.description || "" })); }`;
    },
  },
  {
    id: 'portal.describe_tool',
    target: 'portal',
    mode: 'search',
    readOnly: true,
    description: 'Return full metadata and inputSchema for one BookDeskOps MCP Portal tool.',
    buildCode(params) {
      const name = safeString(params?.name);
      if (!name) throw new McpError('portal.describe_tool requires params.name', 'rpc_error');
      const target = JSON.stringify(name);
      return `async () => { const name = ${target}; const t = await codemode.tools(); return t.find(x => x.name === name || x.rawName === name) || null; }`;
    },
  },
  {
    id: 'cf.search_api',
    target: 'cloudflare',
    mode: 'search',
    readOnly: true,
    description: 'Search the Cloudflare OpenAPI spec by keyword across path and summary.',
    buildCode(params) {
      const q = JSON.stringify(safeString(params?.query).toLowerCase());
      const limit = safeLimit(params?.limit, 25);
      return `async () => { const q = ${q}; const out = []; for (const [path, methods] of Object.entries(spec.paths)) { for (const [method, op] of Object.entries(methods)) { const hay = (path + " " + (op.summary || "")).toLowerCase(); if (!q || hay.includes(q)) { out.push({ method: method.toUpperCase(), path, summary: op.summary || "" }); if (out.length >= ${limit}) return out; } } } return out; }`;
    },
  },
  {
    id: 'cf.list_zones',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare zones (id, name, status).',
    buildCode(params) {
      const limit = safeLimit(params?.limit, 50);
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/zones", query: { per_page: ${limit} } }); return (res.result || []).map(z => ({ id: z.id, name: z.name, status: z.status })); }`;
    },
  },
  {
    id: 'cf.list_tunnels',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare Tunnels for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/cfd_tunnel" }); return (res.result || []).map(t => ({ id: t.id, name: t.name, status: t.status, deleted_at: t.deleted_at || null })); }`;
    },
  },
  {
    id: 'cf.list_r2_buckets',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare R2 buckets for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/r2/buckets" }); const list = res.result?.buckets || res.result || []; return list.map(b => ({ name: b.name, creation_date: b.creation_date || null, location: b.location || null })); }`;
    },
  },
  {
    id: 'cf.list_access_apps',
    target: 'cloudflare',
    mode: 'execute',
    readOnly: true,
    description: 'Read-only list of Cloudflare Access applications for the configured account.',
    buildCode(params) {
      const acct = safeString(params?.accountId);
      const acctExpr = acct ? JSON.stringify(acct) : 'accountId';
      return `async () => { const res = await cloudflare.request({ method: "GET", path: "/accounts/" + ${acctExpr} + "/access/apps" }); return (res.result || []).map(a => ({ id: a.id, name: a.name, domain: a.domain, type: a.type, aud: a.aud })); }`;
    },
  },
];

export function listCodeModeRecipes(target?: CodeModeTarget): readonly CodeModeRecipe[] {
  return target ? CODEMODE_RECIPES.filter((r) => r.target === target) : CODEMODE_RECIPES;
}

export function findCodeModeRecipe(id: string): CodeModeRecipe | undefined {
  const key = id.trim().toLowerCase();
  return CODEMODE_RECIPES.find((r) => r.id.toLowerCase() === key);
}

export async function runCodeModeRecipe(
  id: string,
  params: CodeModeRecipeParams = {},
  options: McpToolOptions = {},
): Promise<CodeModeRunResult> {
  const start = performance.now();
  const recipe = findCodeModeRecipe(id);
  if (!recipe) {
    return {
      ok: false,
      recipeId: id,
      target: 'portal',
      mode: 'search',
      durationMs: Math.round(performance.now() - start),
      data: null,
      error: `Unknown Code Mode recipe "${id}". Available: ${CODEMODE_RECIPES.map((r) => r.id).join(', ')}`,
      errorCode: 'unknown_recipe',
    };
  }

  try {
    const code = recipe.buildCode(params);
    const validation = validateCodeModeScript(code, {
      target: recipe.target,
      readOnly: recipe.readOnly,
    });
    if (!validation.ok) {
      return {
        ok: false,
        recipeId: recipe.id,
        target: recipe.target,
        mode: recipe.mode,
        durationMs: Math.round(performance.now() - start),
        data: null,
        error: validation.issues.join(' '),
        errorCode: validation.readOnlyViolation ? 'read_only_violation' : 'invalid_script',
      };
    }

    let raw: unknown;
    if (recipe.target === 'portal') {
      raw =
        recipe.mode === 'search'
          ? await searchPortalTools(code, options)
          : await executePortalCode(validation.code, options);
    } else {
      raw =
        recipe.mode === 'search'
          ? await searchCloudflareApi(code, options)
          : await executeCloudflareApi(code, { ...options, accountId: params.accountId });
    }

    return {
      ok: true,
      recipeId: recipe.id,
      target: recipe.target,
      mode: recipe.mode,
      durationMs: Math.round(performance.now() - start),
      data: normalizeCodeModeResult(raw),
      error: null,
      errorCode: null,
    };
  } catch (error) {
    return {
      ok: false,
      recipeId: recipe.id,
      target: recipe.target,
      mode: recipe.mode,
      durationMs: Math.round(performance.now() - start),
      data: null,
      error: error instanceof Error ? error.message : String(error),
      errorCode: error instanceof McpError ? error.code : 'runtime_error',
    };
  }
}
