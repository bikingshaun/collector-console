// One WebSocket to the server: tells open views when data changed. Reconnects on its own.

export const live = $state({
  connected: false,
  /** Bumped when plays, the collection or the want list change, so views reload. */
  libraryVersion: 0,
});

let retry = 0;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    live.connected = true;
    retry = 0;
  };
  ws.onclose = () => {
    live.connected = false;
    setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'library_changed') live.libraryVersion++;
  };
}

if (typeof window !== 'undefined') connect();
