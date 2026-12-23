import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { renderAppIconImage } from '../src/audit/domain-art.ts';

export function buildBrandAvatarForm(bytes: Uint8Array): FormData {
  const form = new FormData();
  form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://icon' }));
  form.append(
    'icon',
    new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
    'securereview-icon.png',
  );
  return form;
}

export async function publishBrandAvatar(
  options: { dryRun?: boolean; token?: string } = {},
): Promise<{
  ok: boolean;
  dryRun: boolean;
  localPath: string;
  response?: Record<string, unknown>;
}> {
  const rendered = await renderAppIconImage({ format: 'png', size: 512 });
  const dir = join('data', 'brand');
  await mkdir(dir, { recursive: true });
  const localPath = join(dir, 'app-icon-512.png');
  await Bun.write(localPath, rendered.bytes);

  if (options.dryRun) return { ok: true, dryRun: true, localPath };

  const token = (options.token ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (!token) {
    return {
      ok: false,
      dryRun: false,
      localPath,
      response: { ok: false, description: 'TELEGRAM_BOT_TOKEN is not configured' },
    };
  }

  const form = buildBrandAvatarForm(rendered.bytes);
  const res = await fetch(`https://api.telegram.org/bot${token}/setMyProfilePhoto`, {
    method: 'POST',
    body: form,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { ok: json.ok === true, dryRun: false, localPath, response: json };
}

if (import.meta.main) {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  const result = await publishBrandAvatar({ dryRun });
  console.log(
    JSON.stringify(
      {
        ok: result.ok,
        dryRun: result.dryRun,
        localPath: result.localPath,
        description: (result.response?.description as string | undefined) ?? 'uploaded',
      },
      null,
      2,
    ),
  );
  if (!result.ok) process.exitCode = 1;
}
