import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import RoonApi from 'node-roon-api';
import RoonApiBrowse from 'node-roon-api-browse';
import RoonApiImage from 'node-roon-api-image';
import RoonApiStatus from 'node-roon-api-status';
import RoonApiTransport from 'node-roon-api-transport';
import { config } from '../config.js';

/* ---------- Shapes sent to the page ---------- */

export interface Volume {
  type: 'number' | 'db' | 'incremental' | string;
  min?: number;
  max?: number;
  value?: number;
  step?: number;
  is_muted?: boolean;
}

export interface ZoneOutput {
  output_id: string;
  display_name: string;
  volume: Volume | null;
}

export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  image_key: string | null;
  length: number | null; // seconds
  seek_position: number | null;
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
  now_playing: NowPlaying | null;
  outputs: ZoneOutput[];
}

export type RoonStatus =
  | { state: 'searching' } // no paired core yet: waiting for discovery or for Enable in Roon settings
  | { state: 'paired'; core_name: string; core_version: string };

export type Control = 'play' | 'pause' | 'playpause' | 'stop' | 'previous' | 'next';

/* ---------- Service ---------- */

function shapeZone(z: any): Zone {
  const np = z.now_playing;
  return {
    zone_id: z.zone_id,
    display_name: z.display_name,
    state: z.state,
    is_play_allowed: !!z.is_play_allowed,
    is_pause_allowed: !!z.is_pause_allowed,
    is_next_allowed: !!z.is_next_allowed,
    is_previous_allowed: !!z.is_previous_allowed,
    is_seek_allowed: !!z.is_seek_allowed,
    now_playing: np
      ? {
          title: np.three_line?.line1 ?? np.one_line?.line1 ?? '',
          artist: np.three_line?.line2 ?? '',
          album: np.three_line?.line3 ?? '',
          image_key: np.image_key ?? null,
          length: np.length ?? null,
          seek_position: np.seek_position ?? null,
        }
      : null,
    outputs: (z.outputs ?? []).map((o: any) => ({
      output_id: o.output_id,
      display_name: o.display_name,
      volume: o.volume ?? null,
    })),
  };
}

class RoonService extends EventEmitter {
  private api: any;
  private core: any = null;
  private transport: any = null;
  private image: any = null;
  browse: any = null; // used from phase 3
  private zones = new Map<string, Zone>();
  status: RoonStatus = { state: 'searching' };
  private stateFile = path.join(config.dataDir, 'roon-state.json');

  start(log: (m: string) => void) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.api = new RoonApi({
      extension_id: 'local.collector-console',
      display_name: 'Collector Console',
      display_version: '0.2.0',
      publisher: 'Collector Console (self-hosted)',
      email: 'noreply@localhost',
      website: 'https://github.com/RoonLabs/node-roon-api',
      log_level: 'none',
      // Keep the pairing token in data/ (git-ignored) instead of ./config.json.
      get_persisted_state: () => {
        try {
          return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        } catch {
          return {};
        }
      },
      set_persisted_state: (state: unknown) => fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2)),
      core_paired: (core: any) => {
        this.core = core;
        this.transport = core.services.RoonApiTransport;
        this.image = core.services.RoonApiImage;
        this.browse = core.services.RoonApiBrowse;
        this.status = { state: 'paired', core_name: core.display_name, core_version: core.display_version };
        log(`[roon] paired with ${core.display_name} (${core.display_version})`);
        this.emit('status', this.status);
        this.transport.subscribe_zones((response: string, msg: any) => this.onZones(response, msg));
      },
      core_unpaired: (core: any) => {
        log(`[roon] lost ${core?.display_name ?? 'core'}; waiting to reconnect`);
        this.core = this.transport = this.image = this.browse = null;
        this.zones.clear();
        this.status = { state: 'searching' };
        this.emit('status', this.status);
        this.emit('zones', []);
      },
    });
    const statusSvc = new RoonApiStatus(this.api);
    this.api.init_services({
      required_services: [RoonApiTransport, RoonApiImage, RoonApiBrowse],
      provided_services: [statusSvc],
    });
    statusSvc.set_status('Connected to Collector Console', false);
    this.api.start_discovery();
    log('[roon] searching for Roon Core; enable "Collector Console" in Roon Settings > Extensions');
  }

  private onZones(response: string, msg: any) {
    if (response === 'Subscribed') {
      this.zones = new Map(msg.zones.map((z: any) => [z.zone_id, shapeZone(z)]));
      this.emit('zones', this.list());
      return;
    }
    if (response !== 'Changed') return;
    let structural = false;
    for (const id of msg.zones_removed ?? []) {
      this.zones.delete(id);
      structural = true;
    }
    for (const z of [...(msg.zones_added ?? []), ...(msg.zones_changed ?? [])]) {
      this.zones.set(z.zone_id, shapeZone(z));
      structural = true;
    }
    if (structural) this.emit('zones', this.list());
    // Seek ticks arrive about once a second per playing zone; send them small.
    for (const s of msg.zones_seek_changed ?? []) {
      const z = this.zones.get(s.zone_id);
      if (z?.now_playing) z.now_playing.seek_position = s.seek_position;
      this.emit('seek', { zone_id: s.zone_id, seek_position: s.seek_position });
    }
  }

  list(): Zone[] {
    return [...this.zones.values()].sort((a, b) => a.display_name.localeCompare(b.display_name));
  }

  private need() {
    if (!this.transport) throw new Error('Roon is not connected');
    return this.transport;
  }

  private call(fn: (cb: (err: string | false) => void) => void): Promise<void> {
    return new Promise((resolve, reject) => fn((err) => (err ? reject(new Error(`Roon: ${err}`)) : resolve())));
  }

  control(zone_id: string, control: Control) {
    const t = this.need();
    return this.call((cb) => t.control(zone_id, control, cb));
  }

  seek(zone_id: string, seconds: number) {
    const t = this.need();
    return this.call((cb) => t.seek(zone_id, 'absolute', Math.max(0, Math.round(seconds)), cb));
  }

  /**
   * Set a zone's volume from the knob. The first output with volume control is
   * the reference; grouped outputs move by the same amount so their balance holds.
   * Values snap to the output's own step.
   */
  async setZoneVolume(zone_id: string, value: number) {
    const t = this.need();
    const zone = this.zones.get(zone_id);
    if (!zone) throw new Error('Unknown zone');
    const outs = zone.outputs.filter((o) => o.volume);
    const ref = outs[0];
    if (!ref?.volume) throw new Error('This zone has no volume control');
    const v = ref.volume;

    if (v.type === 'incremental') {
      // Up/down only (e.g. some receivers): treat the knob as a nudge.
      const dir = value > 0 ? 1 : -1;
      await Promise.all(outs.map((o) => this.call((cb) => t.change_volume(o.output_id, 'relative_step', dir, cb))));
      return;
    }
    const step = v.step || 1;
    const snapped = Math.min(v.max ?? Infinity, Math.max(v.min ?? -Infinity, Math.round(value / step) * step));
    const delta = snapped - (v.value ?? snapped);
    await Promise.all(
      outs.map((o, i) =>
        i === 0
          ? this.call((cb) => t.change_volume(o.output_id, 'absolute', snapped, cb))
          : delta !== 0
            ? this.call((cb) => t.change_volume(o.output_id, 'relative', delta, cb))
            : Promise.resolve(),
      ),
    );
  }

  mute(zone_id: string, mute: boolean) {
    const t = this.need();
    const zone = this.zones.get(zone_id);
    const outs = zone?.outputs.filter((o) => o.volume) ?? [];
    return Promise.all(outs.map((o) => this.call((cb) => t.mute(o.output_id, mute ? 'mute' : 'unmute', cb))));
  }

  /** Resolve once paired (or after timeoutMs), so requests made during start-up don't fail. */
  waitForPair(timeoutMs = 8000): Promise<boolean> {
    if (this.status.state === 'paired') return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (s: RoonStatus) => {
        if (s.state !== 'paired') return;
        clearTimeout(t);
        this.off('status', done);
        resolve(true);
      };
      const t = setTimeout(() => {
        this.off('status', done);
        resolve(false);
      }, timeoutMs);
      this.on('status', done);
    });
  }

  async getImage(image_key: string, size: number): Promise<{ contentType: string; body: Buffer }> {
    await this.waitForPair();
    if (!this.image) throw new Error('Roon is not connected');
    return new Promise<{ contentType: string; body: Buffer }>((resolve, reject) =>
      this.image.get_image(
        image_key,
        { scale: 'fit', width: size, height: size, format: 'image/jpeg' },
        (err: string | false, contentType: string, body: Buffer) =>
          err ? reject(new Error(`Roon image: ${err}`)) : resolve({ contentType, body }),
      ),
    );
  }
}

export const roon = new RoonService();
