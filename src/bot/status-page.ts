interface DomEl {
  textContent: string | null;
}

declare const document: {
  getElementById(id: string): DomEl | null;
};

declare const location: {
  readonly protocol: string;
  readonly host: string;
  readonly search: string;
};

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
