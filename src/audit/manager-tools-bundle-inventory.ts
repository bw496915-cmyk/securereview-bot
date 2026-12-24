import { basename, dirname, join, relative, resolve } from 'node:path';

import { AUDIT_DOMAIN_LIST } from './domains.ts';
import { MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS } from './manager-tools-component-logic.ts';
import { MANAGER_TOOLS_COMPONENTS } from './manager-tools-contract.ts';

export interface ManagerToolsBundleInventoryRow {
  readonly component: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly sourceMapUrl: string | null;
  readonly sourceMapFile: string | null;
  readonly sourceMapPresent: boolean;
}

export interface ManagerToolsBundleInventory {
  readonly root: string;
  readonly generatedAt: string;
  readonly count: number;
  readonly bundles: readonly ManagerToolsBundleInventoryRow[];
  readonly missingSourceMaps: number;
}

export interface ExtractedManagerToolsBundleSignals {
  readonly modules: string[];
  readonly endpoints: string[];
  readonly actions: string[];
}

export interface ManagerToolsBundleAlignmentRow {
  readonly component: string;
  readonly bundleFile: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly sourceMapPresent: boolean;
  readonly inContract: boolean;
  readonly hasLogicContract: boolean;
  readonly bundleFileMatches: boolean;
  readonly missingEndpoints: string[];
  readonly missingActions: string[];
  readonly missingModules: string[];
}

export interface ManagerToolsBundleAlignmentReport {
  readonly inventory: ManagerToolsBundleInventory;
  readonly aligned: boolean;
  readonly driftedComponents: string[];
  readonly unmappedComponents: string[];
  readonly missingLogicContracts: string[];
  readonly bundleFilenameMismatches: string[];
  readonly domains: {
    readonly ganchrowShared: string[];
    readonly standalone: string[];
  };
  readonly rows: ManagerToolsBundleAlignmentRow[];
}

/** Pure extractor for `gsDefine`, route literals, and action verbs inside a component bundle. */
export function extractManagerToolsBundleSignals(
  sourceText: string,
): ExtractedManagerToolsBundleSignals {
  const modules = [
    ...new Set([...sourceText.matchAll(/gsDefine\("([^"]+)"/g)].map((m) => m[1]!)),
  ].sort((a, b) => a.localeCompare(b));
  const endpoints = [
    ...new Set(
      [...sourceText.matchAll(/["'](\/(?:manager-tools|api|betLobbyV2|live)\/[^"'?]+)["']/g)].map(
        (m) => m[1]!,
      ),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const objActions = [...sourceText.matchAll(/action:\s*["']([^"']+)["']/g)].map((m) => m[1]!);
  const bindActions = [...sourceText.matchAll(/\.bind\(null,\s*["']([^"']+)["']\)/g)].map(
    (m) => m[1]!,
  );
  const actions = [...new Set([...objActions, ...bindActions])].sort((a, b) => a.localeCompare(b));
  return { modules, endpoints, actions };
}

/** Inspects one minified component bundle using Bun's native file hashing APIs. */
export async function inspectManagerToolsBundle(
  filePath: string,
): Promise<ManagerToolsBundleInventoryRow> {
  const absolute = resolve(filePath);
  const file = Bun.file(absolute);
  const bytes = await file.arrayBuffer();
  const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  const text = new TextDecoder().decode(bytes);
  const mapMatch = /\/\/# sourceMappingURL=([^\s*]+)/.exec(text);
  const sourceMapUrl = mapMatch?.[1] ?? null;
  const sourceMapFile = sourceMapUrl ? resolve(dirname(absolute), sourceMapUrl) : null;
  const sourceMapPresent = sourceMapFile ? await Bun.file(sourceMapFile).exists() : false;
  return {
    component: relative(dirname(dirname(absolute)), absolute).split(/[\\/]/)[0] ?? '',
    file: absolute,
    bytes: bytes.byteLength,
    sha256,
    sourceMapUrl,
    sourceMapFile,
    sourceMapPresent,
  };
}

/** Scans component bundles with Bun.Glob and reports source-map coverage. */
export async function scanManagerToolsComponentBundles(
  rootDir: string,
): Promise<ManagerToolsBundleInventory> {
  const root = resolve(rootDir);
  const glob = new Bun.Glob('*/*.min.js');
  const files: string[] = [];
  for await (const relativePath of glob.scan({ cwd: root, onlyFiles: true })) {
    files.push(join(root, relativePath));
  }
  const bundles = await Promise.all(
    files.sort((a, b) => a.localeCompare(b)).map((file) => inspectManagerToolsBundle(file)),
  );
  return {
    root,
    generatedAt: new Date().toISOString(),
    count: bundles.length,
    bundles,
    missingSourceMaps: bundles.filter((row) => !row.sourceMapPresent).length,
  };
}

/**
 * Audits every minified component bundle on disk against `MANAGER_TOOLS_COMPONENTS`,
 * `MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS`, and registered platform domains.
 */
export async function auditManagerToolsBundleAlignment(
  rootDir: string,
): Promise<ManagerToolsBundleAlignmentReport> {
  const inventory = await scanManagerToolsComponentBundles(rootDir);
  const contractByName = new Map(MANAGER_TOOLS_COMPONENTS.map((entry) => [entry.name, entry]));
  const logicByName = new Map(
    MANAGER_TOOLS_COMPONENT_LOGIC_CONTRACTS.map((entry) => [entry.component, entry]),
  );

  const grouped = new Map<string, ManagerToolsBundleInventoryRow[]>();
  for (const bundle of inventory.bundles) {
    const existing = grouped.get(bundle.component);
    if (existing) existing.push(bundle);
    else grouped.set(bundle.component, [bundle]);
  }

  const rows: ManagerToolsBundleAlignmentRow[] = [];
  const driftedComponents: string[] = [];
  const unmappedComponents: string[] = [];
  const missingLogicContracts: string[] = [];
  const bundleFilenameMismatches: string[] = [];

  for (const [component, bundles] of [...grouped.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const primary = bundles[0]!;
    const bundleFile = basename(primary.file);
    const texts = await Promise.all(bundles.map((bundle) => Bun.file(bundle.file).text()));
    const combined = texts.join('\n') + '\n';
    const signals = extractManagerToolsBundleSignals(combined);
    const contract = contractByName.get(component);
    const logic = logicByName.get(component);
    const inContract = Boolean(contract);
    const hasLogicContract = Boolean(logic);
    const bundleFileMatches = logic
      ? bundles.some((b) => basename(b.file) === logic.bundleFile)
      : false;

    const endpointSet = contract ? new Set(contract.endpoints) : null;
    const actionSet = contract ? new Set(contract.actions) : null;
    const moduleSet = contract ? new Set(contract.modules) : null;
    const missingEndpoints = endpointSet
      ? signals.endpoints.filter((endpoint) => !endpointSet.has(endpoint))
      : signals.endpoints;
    const missingActions = actionSet
      ? signals.actions.filter((action) => !actionSet.has(action))
      : signals.actions;
    const missingModules = moduleSet
      ? signals.modules.filter((mod) => !moduleSet.has(mod))
      : signals.modules;

    if (!inContract) unmappedComponents.push(component);
    if (!hasLogicContract) missingLogicContracts.push(component);
    if (hasLogicContract && !bundleFileMatches) bundleFilenameMismatches.push(component);
    if (
      inContract &&
      (missingEndpoints.length > 0 || missingActions.length > 0 || missingModules.length > 0)
    ) {
      driftedComponents.push(component);
    }

    rows.push({
      component,
      bundleFile,
      bytes: bundles.reduce((sum, b) => sum + b.bytes, 0),
      sha256: primary.sha256,
      sourceMapPresent: bundles.every((b) => b.sourceMapPresent),
      inContract,
      hasLogicContract,
      bundleFileMatches,
      missingEndpoints,
      missingActions,
      missingModules,
    });
  }

  const ganchrowShared = AUDIT_DOMAIN_LIST.filter((spec) => spec.platform === 'ganchrow').map(
    (spec) => spec.id,
  );
  const standalone = AUDIT_DOMAIN_LIST.filter((spec) => spec.platform !== 'ganchrow').map(
    (spec) => spec.id,
  );

  return {
    inventory,
    aligned:
      driftedComponents.length === 0 &&
      unmappedComponents.length === 0 &&
      missingLogicContracts.length === 0 &&
      bundleFilenameMismatches.length === 0,
    driftedComponents,
    unmappedComponents,
    missingLogicContracts,
    bundleFilenameMismatches,
    domains: { ganchrowShared, standalone },
    rows,
  };
}
