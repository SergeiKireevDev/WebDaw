// A small song that exercises every kind of track and device the UI draws.
import type { Device, DeviceSpec, Project, Registry, Track } from '../src/lib/types';
import registryJson from './fixtures/registry.json';

const PLUGIN: DeviceSpec = {
  kind: 'clap:org.test.plug', desc: 'A test plugin', instrument: false,
  params: [
    { name: 'drive', min: 0, max: 1, default: 0.5, unit: '' },
    { name: 'mode', min: 0, max: 2, default: 0, unit: '', options: ['soft', 'hard', 'fold'] },
    { name: 'freq', min: 20, max: 20000, default: 1000, unit: 'Hz' },
  ],
};

export function registry(): Registry {
  const r = structuredClone(registryJson) as unknown as Registry;
  r.devices.push(structuredClone(PLUGIN));
  return r;
}

const spec = (kind: string) => registry().devices.find((d) => d.kind === kind)!;
export function device(trackId: string, kind: string, extra: Partial<Device> = {}): Device {
  const params: Record<string, number> = {};
  for (const p of spec(kind).params) params[p.name] = p.default;
  return { id: `${trackId}/${kind.replace(/^clap:/, '')}`, kind, bypass: false, params, sample: null, sidechain: null, ...extra };
}

const base = (id: string, name: string, kind: Track['kind'], color: string): Track => ({
  id, name, kind, color, volume_db: 0, pan: 0, mute: false, solo: false, output: null, sends: [],
  instrument: null, effects: [], clips: [], automation: [],
});

export function project(): Project {
  const drums = base('drums', 'Drums', 'instrument', '#ff5fa2');
  drums.instrument = device('drums', 'drums');
  drums.effects = [device('drums', 'eq'), device('drums', 'compressor', { sidechain: 'bass' })];
  drums.clips = [{ id: 'drums/beat', name: 'beat', start: 0, length: 3840 * 4, loop_length: 3840, muted: false, audio: null,
    notes: [{ pitch: 36, start: 0, length: 240, velocity: 110 }, { pitch: 38, start: 960, length: 240, velocity: 100 }, { pitch: 42, start: 480, length: 120, velocity: 80 }] }];
  drums.sends = [{ target: 'space', gain_db: -12 }];

  const bass = base('bass', 'Bass', 'instrument', '#5fd4ff');
  bass.instrument = device('bass', 'synth');
  bass.effects = [device('bass', 'filter'), device('bass', 'saturator'), device('bass', 'delay'), device('bass', 'chorus')];
  bass.volume_db = -6; bass.pan = -0.2;
  bass.clips = [
    { id: 'bass/a', name: 'bass a', start: 3840, length: 3840 * 2, loop_length: null, muted: false, audio: null,
      notes: [{ pitch: 40, start: 0, length: 480, velocity: 100 }, { pitch: 43, start: 960, length: 480, velocity: 90 }, { pitch: 47, start: 1920, length: 960, velocity: 120 }, { pitch: 45, start: 3840, length: 480, velocity: 64 }] },
    { id: 'bass/b', name: 'bass b', start: 3840 * 4, length: 3840, loop_length: null, muted: true, audio: null, notes: [{ pitch: 40, start: 0, length: 240, velocity: 100 }] },
  ];
  bass.automation = [
    { target: 'volume', points: [{ time: 0, value: -12 }, { time: 7680, value: -3, hold: true }, { time: 15360, value: -6 }] },
    { target: 'bass/synth:cutoff', points: [{ time: 0, value: 300 }, { time: 11520, value: 4000 }] },
  ];

  const vox = base('vox', 'Vox', 'audio', '#ffb347');
  vox.effects = [device('vox', 'reverb'), device('vox', 'width'), device('vox', 'gain'), device('vox', 'limiter')];
  vox.clips = [{ id: 'vox/take', name: 'take', start: 7680, length: 7680, loop_length: null, muted: false, notes: [],
    audio: { path: 'audio/take.wav', offset: 0.5, gain_db: -3, transpose: 0, stretch: 1, fade_in: 0.1, fade_out: 0.2 } }];

  const keys = base('keys', 'Keys', 'instrument', '#5fffb0');
  keys.instrument = device('keys', 'sampler', { sample: 'samples/piano.wav' });
  const strings = base('strings', 'Strings', 'instrument', '#c9a0ff');
  strings.instrument = device('strings', 'sampler', { zones: [{ lo: 36, hi: 59, root: 48, vel_lo: 1, vel_hi: 127 }, { lo: 60, hi: 84, root: 72, vel_lo: 1, vel_hi: 64 }, { lo: 60, hi: 84, root: 72, vel_lo: 65, vel_hi: 127 }] });
  const plug = base('plug', 'Plug', 'instrument', '#ff6b6b');
  plug.instrument = device('plug', 'synth');
  plug.effects = [device('plug', 'clap:org.test.plug')];

  const space = base('space', 'Space', 'bus', '#8c7bff');
  space.effects = [device('space', 'reverb')];
  space.volume_db = -4;
  const master = base('master', 'Master', 'master', '#aaaaaa');
  master.effects = [device('master', 'limiter')];
  master.automation = [{ target: 'volume', points: [{ time: 0, value: 0 }, { time: 30720, value: -6 }] }];

  return { name: 'Test Song', revision: 7, tempo: 120, time_sig: [4, 4], length: 3840 * 8, sample_rate: 48000, tracks: [drums, bass, vox, keys, strings, plug, space, master] };
}
