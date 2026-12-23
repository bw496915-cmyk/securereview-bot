/**
 * URLPattern native performance/behavior showcase.
 * Run with: bun run showcase:urlpattern
 */
export interface UrlPatternShowcaseResult {
  matched: boolean;
  nonMatch: boolean;
  groups: { id: string; postId: string };
  pathnameInput: string;
  execInput: string;
  stringPatternGroups: { id: string; postId: string };
  regexStateClean: boolean;
  benchmark: { iterations: number; testMs: number; execMs: number };
}

export function runUrlPatternShowcase(): UrlPatternShowcaseResult {
  const pattern = new URLPattern({ pathname: '/api/users/:id/posts/:postId' });
  const url = 'https://example.com/api/users/42/posts/123';
  const beforeLast = RegExp.lastMatch;
  const beforeOne = RegExp.$1;

  const matched = pattern.test(url);
  const nonMatch = pattern.test('https://example.com/api/users/42');
  const exec = pattern.exec(url);
  if (!exec) throw new Error('URLPattern.exec returned null for matching URL');
  const firstInput = exec.inputs[0];
  const execInput = typeof firstInput === 'string' ? firstInput : '';
  const groups = {
    id: exec.pathname.groups.id ?? '',
    postId: exec.pathname.groups.postId ?? '',
  };
  const stringPattern = new URLPattern('/api/users/:id/posts/:postId', 'https://example.com');
  const stringExec = stringPattern.exec(url);
  const stringGroups = {
    id: stringExec?.pathname.groups.id ?? '',
    postId: stringExec?.pathname.groups.postId ?? '',
  };

  // Bun 1.5 no longer leaks URLPattern's internal regex state into legacy RegExp statics.
  const regexStateClean = RegExp.lastMatch === beforeLast && RegExp.$1 === beforeOne;

  const iterations = 20_000;
  let hits = 0;
  const testStart = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    if (pattern.test(url)) hits += 1;
  }
  const testMs = performance.now() - testStart;
  const execStart = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    pattern.exec(url);
  }
  const execMs = performance.now() - execStart;
  if (hits !== iterations) throw new Error('URLPattern.test missed a matching URL');

  return {
    matched,
    nonMatch,
    groups,
    pathnameInput: String(exec.pathname.input),
    execInput,
    stringPatternGroups: stringGroups,
    regexStateClean,
    benchmark: {
      iterations,
      testMs: Math.round(testMs * 100) / 100,
      execMs: Math.round(execMs * 100) / 100,
    },
  };
}

export function printUrlPatternShowcase(result: UrlPatternShowcaseResult): void {
  console.log('=== Bun v' + Bun.version + ' URLPattern Showcase ===\n');
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  printUrlPatternShowcase(runUrlPatternShowcase());
}
