import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createAuditOptions } from '../audit/config.ts';
import type { AuditOutputs } from '../audit/report.ts';
import { writeAuditOutputs } from '../audit/report.ts';
import { runAudit } from '../audit/run.ts';
import type { AuditOptions } from '../audit/types.ts';
import { ppmDirEnvWarning, resolvePpmDirEnv } from '../core/env-aliases.ts';

export interface BotAuditConfig {
  dataDir: string;
  outDir: string;
  gsBuilderDir?: string;
  ppmDir?: string;
  reportFrom?: number;
  reportTo?: number;
  minTicketsForPlayer: number;
  minTicketsForMarket: number;
  cacheTtlMs: number;
  autoRefreshMs: number;
  miniappUrl: string | null;
  alertChatIds: string[];
}

function parseOptionalUnix(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
    return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : Math.floor(numeric);
  }
  const millis = Date.parse(trimmed);
  if (!Number.isFinite(millis)) return undefined;
  return Math.floor(millis / 1000);
}

function defaultDataDir(): string {
  const fromEnv = process.env.AUDIT_DATA_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  return resolve(import.meta.dirname, '..', '..', 'data', 'raw');
}

function parseNonNegative(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseChatIds(...values: Array<string | undefined>): string[] {
  const ids: string[] = [];
  for (const value of values) {
    if (!value) continue;
    for (const part of value.split(',')) {
      const id = part.trim();
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function defaultGsBuilderDir(): string | undefined {
  const envWarning = ppmDirEnvWarning(process.env);
  if (envWarning) console.warn(`warning: ${envWarning}`);
  const fromEnv = resolvePpmDirEnv(process.env).dir;
  if (fromEnv) return resolve(fromEnv);
  const builderDefault = join(import.meta.dirname, '..', '..', 'data', 'gsbuilder');
  if (existsSync(builderDefault)) return resolve(builderDefault);
  const ppmDefault = join(import.meta.dirname, '..', '..', 'data', 'ppm');
  return existsSync(ppmDefault) ? resolve(ppmDefault) : undefined;
}

export function loadBotConfig(): BotAuditConfig {
  const gsBuilderDir = defaultGsBuilderDir();
  return {
    dataDir: defaultDataDir(),
    outDir: resolve(
      process.env.AUDIT_OUT_DIR ||
        join(import.meta.dirname, '..', '..', 'reports', 'audit', 'latest'),
    ),
    gsBuilderDir,
    ppmDir: gsBuilderDir,
    reportFrom: parseOptionalUnix(process.env.AUDIT_REPORT_FROM),
    reportTo: parseOptionalUnix(process.env.AUDIT_REPORT_TO),
    minTicketsForPlayer: Number(process.env.AUDIT_MIN_TICKETS_FOR_PLAYER ?? 10),
    minTicketsForMarket: Number(process.env.AUDIT_MIN_TICKETS_FOR_MARKET ?? 20),
    cacheTtlMs: Number(process.env.TELEGRAM_BOT_CACHE_TTL_MS ?? 5 * 60_000),
    autoRefreshMs: parseNonNegative(
      process.env.AUDIT_AUTO_REFRESH_MS ?? process.env.TELEGRAM_BOT_AUTO_REFRESH_MS,
      60_000,
    ),
    miniappUrl:
      (
        process.env.TELEGRAM_MINIAPP_URL?.trim() ||
        process.env.MINIAPP_PUBLIC_URL?.trim() ||
        process.env.MINIAPP_URL?.trim() ||
        process.env.TELEGRAM_WEBAPP_URL?.trim() ||
        null
      )?.replace(/\/+$/, '') ?? null,
    alertChatIds: parseChatIds(
      process.env.TELEGRAM_ALERT_CHAT_IDS,
      process.env.TELEGRAM_ALLOWED_CHAT_IDS,
    ),
  };
}

export type AuditRunner = (options: AuditOptions) => Promise<AuditOutputs>;

export class AuditWorkspace {
  readonly config: BotAuditConfig;
  private readonly runner: AuditRunner;
  private readonly persister: (outputs: AuditOutputs) => Promise<void>;
  private outputs: AuditOutputs | null = null;
  private loadedAt = 0;
  private refreshInFlight: Promise<AuditOutputs> | null = null;

  constructor(
    config: BotAuditConfig = loadBotConfig(),
    runner: AuditRunner = runAudit,
    persister: (outputs: AuditOutputs) => Promise<void> = writeAuditOutputs,
  ) {
    this.config = config;
    this.runner = runner;
    this.persister = persister;
  }

  private options(): AuditOptions {
    const builderDir = this.config.gsBuilderDir ?? this.config.ppmDir;
    return createAuditOptions({
      dataDir: this.config.dataDir,
      outDir: this.config.outDir,
      gsBuilderDir: builderDir,
      ppmDir: builderDir,
      reportFrom: this.config.reportFrom,
      reportTo: this.config.reportTo,
      minTicketsForPlayer: this.config.minTicketsForPlayer,
      minTicketsForMarket: this.config.minTicketsForMarket,
    });
  }

  async getOutputs(force = false): Promise<AuditOutputs> {
    const fresh =
      this.outputs !== null && Date.now() - this.loadedAt < this.config.cacheTtlMs && !force;
    if (fresh && this.outputs) return this.outputs;
    await this.refresh(false);
    if (!this.outputs) throw new Error('Audit did not return outputs');
    return this.outputs;
  }

  async refresh(persist = false): Promise<AuditOutputs> {
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = (async () => {
      const outputs = await this.runner(this.options());
      this.outputs = outputs;
      this.loadedAt = Date.now();
      if (persist) await this.persister(outputs);
      return outputs;
    })().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  getCacheInfo(): { loaded: boolean; loadedAt: string | null; ageMs: number | null } {
    return {
      loaded: this.outputs !== null,
      loadedAt: this.loadedAt > 0 ? new Date(this.loadedAt).toISOString() : null,
      ageMs: this.loadedAt > 0 ? Date.now() - this.loadedAt : null,
    };
  }

  async listFiles(): Promise<string[]> {
    try {
      const entries = await readdir(this.config.outDir, { withFileTypes: true });
      const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
      return files.sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  resolveArtifact(fileName: string): string | null {
    const clean = fileName.trim();
    if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) return null;
    return join(this.config.outDir, clean);
  }

  async artifactInfo(fileName: string): Promise<{ path: string; size: number } | null> {
    const path = this.resolveArtifact(fileName);
    if (!path) return null;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      return { path, size: info.size };
    } catch {
      return null;
    }
  }
}
