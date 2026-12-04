// One WebSocket to the server: Roon state in, controls out. Reconnects on its own.

export interface Volume {
  type: string;
  min?: number;
  max?: number;
  value?: number;
  step?: number;
  is_muted?: boolean;
}
export interface Zone {
  zone_id: string;
  display_name: string;
  state: 'playing' | 'paused' | 'loading' | 'stopped';
  is_play_allowed: boolean;
  is_pause_allowed: boolean;
  is_next_allowed: boolean;
  is_previous_allowed: boolean;
  is_seek_allowed: boolean;
  now_playing: {
    title: string;
    artist: string;
    album: string;
    image_key: string | null;
    length: number | null;
    seek_position: number | null;
  } | null;
  outputs: { output_id: string; display_name: string; volume: Volume | null }[];
}
export type RoonStatus = { state: 'searching' } | { state: 'paired'; core_name: string; core_version: string };

export const live = $state({
  connected: false,
  roon: { state: 'searching' } as RoonStatus,
  zones: [] as Zone[],
  /** Local clock time when each zone's seek_position was last reported, for smooth progress. */
  seekAt: {} as Record<string, number>,
  lastError: '' as string,
  /** Zone picked in the now playing strip; also where Play in Roon goes. */
  zoneId: null as string | null,
  /** Bumped when matches, plays or the collection change, so views reload. */
  libraryVersion: 0,
});

try {
  live.zoneId = localStorage.getItem('cc.zone');
} catch {}

export function selectZone(id: string) {
  live.zoneId = id;
  try {
    localStorage.setItem('cc.zone', id);
  } catch {}
}

/** The chosen zone if it still exists, else whichever is playing, else the first. */
export function currentZone(): Zone | undefined {
  return (
    live.zones.find((z) => z.zone_id === live.zoneId) ??
    live.zones.find((z) => z.state === 'playing') ??
    live.zones[0]
  );
}

let ws: WebSocket | null = null;
let retry = 0;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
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
    const now = performance.now();
    switch (msg.type) {
      case 'roon_status':
        live.roon = msg.status;
        break;
      case 'zones':
        live.zones = msg.zones;
        for (const z of msg.zones as Zone[]) live.seekAt[z.zone_id] = now;
        break;
      case 'seek': {
        const z = live.zones.find((z) => z.zone_id === msg.zone_id);
        if (z?.now_playing) z.now_playing.seek_position = msg.seek_position;
        live.seekAt[msg.zone_id] = now;
        break;
      }
      case 'library_changed':
        live.libraryVersion++;
        break;
      case 'error':
        live.lastError = msg.message;
        setTimeout(() => (live.lastError = ''), 4000);
        break;
    }
  };
}

export function send(msg: Record<string, unknown>) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

if (typeof window !== 'undefined') connect();
