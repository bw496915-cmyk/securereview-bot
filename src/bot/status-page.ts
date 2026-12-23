interface DomEl {
  textContent: string | null;
}

interface DomLinkEl {
  rel: string;
  href: string;
  type: string;
  sizes: string;
}

interface DomHeadEl {
  appendChild(node: DomLinkEl): void;
}

declare const document: {
  readonly head?: DomHeadEl | null;
  getElementById(id: string): DomEl | null;
  createElement(tag: 'link'): DomLinkEl;
};

declare const location: {
  readonly protocol: string;
  readonly host: string;
  readonly search: string;
};

// Attach runtime-served brand icons & manifest dynamically so Bun's HTML bundler
// doesn't try to resolve runtime Bun.serve routes (/brand/icon.png, /favicon.ico) on disk.
if (document.head) {
  const links: ReadonlyArray<{ rel: string; href: string; type?: string; sizes?: string }> = [
    { rel: 'icon', href: '/brand/icon.png?size=64', type: 'image/png' },
    { rel: 'shortcut icon', href: '/favicon.ico' },
    { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '192x192' },
    { rel: 'manifest', href: '/manifest.webmanifest' },
  ];
  for (const spec of links) {
    const el = document.createElement('link');
    el.rel = spec.rel;
    el.href = spec.href;
    if (spec.type) el.type = spec.type;
    if (spec.sizes) el.sizes = spec.sizes;
    document.head.appendChild(el);
  }
}

const badge = document.getElementById('ws-badge');
const logEl = document.getElementById('ws-log');
const envBadge = document.getElementById('env-badge');

if (envBadge) {
  envBadge.textContent = `mode: ${process.env.NODE_ENV ?? 'production'}`;
}

const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsUrl = `${proto}//${location.host}/ws${location.search}`;
const events: string[] = [];
let retryDelayMs = 1000;

function appendLog(line: string): void {
  events.push(line);
  if (logEl) logEl.textContent = events.slice(-12).join('\n');
}

function connectWs(): void {
  const ws = new WebSocket(wsUrl);
  ws.addEventListener('open', () => {
    retryDelayMs = 1000;
    if (badge) badge.textContent = 'WebSocket Online';
    appendLog(`[open] connected to ${wsUrl}`);
    ws.send(JSON.stringify({ type: 'status' }));
  });
  ws.addEventListener('message', (ev) => {
    appendLog(`[msg] ${String(ev.data)}`);
  });
  ws.addEventListener('close', () => {
    const waitSec = Math.round(retryDelayMs / 1000);
    if (badge) badge.textContent = `Reconnecting (${waitSec}s)…`;
    appendLog(`[close] disconnected; reconnecting in ${waitSec}s`);
    setTimeout(connectWs, retryDelayMs);
    retryDelayMs = Math.min(15_000, retryDelayMs * 2);
  });
}

connectWs();
