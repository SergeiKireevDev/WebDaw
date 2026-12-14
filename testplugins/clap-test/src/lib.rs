//! Two tiny CLAP plugins used to test the DAW's plugin host against the real CLAP ABI:
//!   dev.webdaw.test-gain  effect: gain, with a fixed 32-sample delay reported as latency
//!   dev.webdaw.test-sine  instrument: one sine voice per held note. Like some real synths it
//!                         declares a param default (0) that is not the value it starts with
//!                         (0.5), and it has patches: preset files "<level> <octave>" with the
//!                         extension .tsp in the folder named by $CLAP_TEST_PRESETS. The
//!                         octave shift is not a param; only a patch or saved state sets it.
//!   dev.webdaw.test-crash effect: passes audio through, and aborts the process when its
//!                         "crash" parameter is above 0.5 (to test host crash isolation)
#![allow(clippy::missing_safety_doc)]

use clap_sys::entry::clap_plugin_entry;
use clap_sys::events::*;
use clap_sys::ext::audio_ports::*;
use clap_sys::ext::latency::*;
use clap_sys::ext::note_ports::*;
use clap_sys::ext::params::*;
use clap_sys::ext::preset_load::*;
use clap_sys::ext::state::*;
use clap_sys::factory::plugin_factory::*;
use clap_sys::factory::preset_discovery::*;
use clap_sys::host::clap_host;
use clap_sys::plugin::*;
use clap_sys::process::*;
use clap_sys::stream::*;
use clap_sys::version::CLAP_VERSION;
use std::ffi::{c_char, c_void, CStr, CString};
use std::ptr;

const GAIN_ID: &CStr = c"dev.webdaw.test-gain";
const SINE_ID: &CStr = c"dev.webdaw.test-sine";
const CRASH_ID: &CStr = c"dev.webdaw.test-crash";
pub const DELAY: usize = 32;

struct Sync<T>(T);
unsafe impl<T> std::marker::Sync for Sync<T> {}

static GAIN_FEATURES: Sync<[*const c_char; 3]> = Sync([c"audio-effect".as_ptr(), c"utility".as_ptr(), ptr::null()]);
static SINE_FEATURES: Sync<[*const c_char; 3]> = Sync([c"instrument".as_ptr(), c"synthesizer".as_ptr(), ptr::null()]);

static GAIN_DESC: Sync<clap_plugin_descriptor> = Sync(clap_plugin_descriptor {
    clap_version: CLAP_VERSION,
    id: GAIN_ID.as_ptr(),
    name: c"Test Gain".as_ptr(),
    vendor: c"Web DAW".as_ptr(),
    url: c"".as_ptr(),
    manual_url: c"".as_ptr(),
    support_url: c"".as_ptr(),
    version: c"0.1.0".as_ptr(),
    description: c"Gain with a fixed 32-sample delay, for host tests".as_ptr(),
    features: GAIN_FEATURES.0.as_ptr(),
});

static SINE_DESC: Sync<clap_plugin_descriptor> = Sync(clap_plugin_descriptor {
    clap_version: CLAP_VERSION,
    id: SINE_ID.as_ptr(),
    name: c"Test Sine".as_ptr(),
    vendor: c"Web DAW".as_ptr(),
    url: c"".as_ptr(),
    manual_url: c"".as_ptr(),
    support_url: c"".as_ptr(),
    version: c"0.1.0".as_ptr(),
    description: c"One sine voice per note, for host tests".as_ptr(),
    features: SINE_FEATURES.0.as_ptr(),
});

static CRASH_DESC: Sync<clap_plugin_descriptor> = Sync(clap_plugin_descriptor {
    clap_version: CLAP_VERSION,
    id: CRASH_ID.as_ptr(),
    name: c"Test Crash".as_ptr(),
    vendor: c"Web DAW".as_ptr(),
    url: c"".as_ptr(),
    manual_url: c"".as_ptr(),
    support_url: c"".as_ptr(),
    version: c"0.1.0".as_ptr(),
    description: c"Passes audio through; aborts when crash > 0.5, for host tests".as_ptr(),
    features: GAIN_FEATURES.0.as_ptr(),
});

#[derive(Clone, Copy)]
struct Voice {
    key: i16,
    phase: f64,
    on: bool,
}

struct Instance {
    plugin: clap_plugin,
    is_sine: bool,
    is_crash: bool,
    sr: f64,
    /// gain plugin: linear gain; sine plugin: output level
    value: f64,
    /// sine plugin: octave shift, set only by a patch or a restored state
    octave: i32,
    delay: [[f32; DELAY]; 2],
    delay_pos: usize,
    voices: Vec<Voice>,
}

unsafe fn inst<'a>(plugin: *const clap_plugin) -> &'a mut Instance {
    &mut *((*plugin).plugin_data as *mut Instance)
}

// ------------------------------------------------------------------- plugin

unsafe extern "C" fn init(_p: *const clap_plugin) -> bool {
    true
}

unsafe extern "C" fn destroy(p: *const clap_plugin) {
    drop(Box::from_raw((*p).plugin_data as *mut Instance));
}

unsafe extern "C" fn activate(p: *const clap_plugin, sample_rate: f64, _min: u32, _max: u32) -> bool {
    inst(p).sr = sample_rate;
    true
}

unsafe extern "C" fn deactivate(_p: *const clap_plugin) {}

unsafe extern "C" fn start_processing(_p: *const clap_plugin) -> bool {
    true
}

unsafe extern "C" fn stop_processing(_p: *const clap_plugin) {}

unsafe extern "C" fn reset(p: *const clap_plugin) {
    let i = inst(p);
    i.delay = [[0.0; DELAY]; 2];
    i.voices.clear();
}

unsafe fn handle_event(i: &mut Instance, h: *const clap_event_header) {
    if (*h).space_id != CLAP_CORE_EVENT_SPACE_ID {
        return;
    }
    match (*h).type_ {
        CLAP_EVENT_PARAM_VALUE => {
            let e = &*(h as *const clap_event_param_value);
            if e.param_id == 1 {
                i.value = e.value;
            }
        }
        CLAP_EVENT_NOTE_ON => {
            let e = &*(h as *const clap_event_note);
            i.voices.push(Voice { key: e.key, phase: 0.0, on: true });
        }
        CLAP_EVENT_NOTE_OFF | CLAP_EVENT_NOTE_CHOKE => {
            let e = &*(h as *const clap_event_note);
            i.voices.retain(|v| v.key != e.key);
        }
        _ => {}
    }
}

unsafe extern "C" fn process(p: *const clap_plugin, proc_: *const clap_process) -> clap_process_status {
    let i = inst(p);
    let pr = &*proc_;
    let n = pr.frames_count as usize;
    if i.is_crash && i.value > 0.5 {
        std::process::abort();
    }
    let events = pr.in_events;
    let count = if events.is_null() { 0 } else { ((*events).size.unwrap())(events) };
    let mut next_event = 0u32;
    if pr.audio_outputs_count == 0 {
        return CLAP_PROCESS_ERROR;
    }
    let out = &*pr.audio_outputs;
    let out_l = *out.data32.add(0);
    let out_r = if out.channel_count > 1 { *out.data32.add(1) } else { out_l };
    let (in_l, in_r) = if !i.is_sine && pr.audio_inputs_count > 0 {
        let inp = &*pr.audio_inputs;
        (*inp.data32.add(0), if inp.channel_count > 1 { *inp.data32.add(1) } else { *inp.data32.add(0) })
    } else {
        (ptr::null_mut(), ptr::null_mut())
    };
    for f in 0..n {
        // apply events at their exact sample position
        while next_event < count {
            let h = ((*events).get.unwrap())(events, next_event);
            if (*h).time as usize > f {
                break;
            }
            handle_event(i, h);
            next_event += 1;
        }
        if i.is_sine {
            let mut s = 0.0;
            for v in i.voices.iter_mut().filter(|v| v.on) {
                let freq = 440.0 * 2f64.powf((v.key as f64 - 69.0) / 12.0 + i.octave as f64);
                s += (v.phase * std::f64::consts::TAU).sin();
                v.phase = (v.phase + freq / i.sr).fract();
            }
            let y = (s * i.value) as f32;
            *out_l.add(f) = y;
            *out_r.add(f) = y;
        } else {
            let x = [if in_l.is_null() { 0.0 } else { *in_l.add(f) }, if in_r.is_null() { 0.0 } else { *in_r.add(f) }];
            if i.is_crash {
                *out_l.add(f) = x[0];
                *out_r.add(f) = x[1];
                continue;
            }
            let y = [i.delay[0][i.delay_pos], i.delay[1][i.delay_pos]];
            i.delay[0][i.delay_pos] = x[0];
            i.delay[1][i.delay_pos] = x[1];
            i.delay_pos = (i.delay_pos + 1) % DELAY;
            *out_l.add(f) = y[0] * i.value as f32;
            *out_r.add(f) = y[1] * i.value as f32;
        }
    }
    while next_event < count {
        handle_event(i, ((*events).get.unwrap())(events, next_event));
        next_event += 1;
    }
    CLAP_PROCESS_CONTINUE
}

unsafe extern "C" fn get_extension(p: *const clap_plugin, id: *const c_char) -> *const c_void {
    let id = CStr::from_ptr(id);
    let i = inst(p);
    if id == CLAP_EXT_PARAMS {
        return &PARAMS as *const _ as *const c_void;
    }
    if id == CLAP_EXT_AUDIO_PORTS {
        return &AUDIO_PORTS as *const _ as *const c_void;
    }
    if id == CLAP_EXT_NOTE_PORTS && i.is_sine {
        return &NOTE_PORTS as *const _ as *const c_void;
    }
    if id == CLAP_EXT_LATENCY && !i.is_sine && !i.is_crash {
        return &LATENCY as *const _ as *const c_void;
    }
    if id == CLAP_EXT_STATE && i.is_sine {
        return &STATE as *const _ as *const c_void;
    }
    if id == CLAP_EXT_PRESET_LOAD && i.is_sine {
        return &PRESET_LOAD as *const _ as *const c_void;
    }
    ptr::null()
}

unsafe extern "C" fn on_main_thread(_p: *const clap_plugin) {}

// ------------------------------------------------------------------- params

fn write_str(dst: &mut [c_char], s: &str) {
    let n = s.len().min(dst.len() - 1);
    for (d, b) in dst.iter_mut().zip(s.bytes().take(n)) {
        *d = b as c_char;
    }
    dst[n] = 0;
}

unsafe extern "C" fn params_count(_p: *const clap_plugin) -> u32 {
    1
}

unsafe extern "C" fn params_get_info(p: *const clap_plugin, index: u32, info: *mut clap_param_info) -> bool {
    if index != 0 {
        return false;
    }
    let i = inst(p);
    let info = &mut *info;
    info.id = 1;
    info.flags = CLAP_PARAM_IS_AUTOMATABLE;
    info.cookie = ptr::null_mut();
    write_str(&mut info.name, if i.is_sine { "Level" } else if i.is_crash { "Crash" } else { "Gain" });
    write_str(&mut info.module, "");
    info.min_value = 0.0;
    info.max_value = if i.is_sine || i.is_crash { 1.0 } else { 4.0 };
    info.default_value = if i.is_crash || i.is_sine { 0.0 } else { 1.0 };
    true
}

unsafe extern "C" fn params_get_value(p: *const clap_plugin, id: u32, out: *mut f64) -> bool {
    if id != 1 {
        return false;
    }
    *out = inst(p).value;
    true
}

unsafe extern "C" fn params_value_to_text(_p: *const clap_plugin, _id: u32, value: f64, out: *mut c_char, cap: u32) -> bool {
    let s = format!("{value:.3}");
    write_str(std::slice::from_raw_parts_mut(out, cap as usize), &s);
    true
}

unsafe extern "C" fn params_text_to_value(_p: *const clap_plugin, _id: u32, text: *const c_char, out: *mut f64) -> bool {
    match CStr::from_ptr(text).to_str().ok().and_then(|s| s.trim().parse::<f64>().ok()) {
        Some(v) => {
            *out = v;
            true
        }
        None => false,
    }
}

unsafe extern "C" fn params_flush(p: *const clap_plugin, in_: *const clap_input_events, _out: *const clap_output_events) {
    if in_.is_null() {
        return;
    }
    let i = inst(p);
    for k in 0..((*in_).size.unwrap())(in_) {
        handle_event(i, ((*in_).get.unwrap())(in_, k));
    }
}

static PARAMS: clap_plugin_params = clap_plugin_params {
    count: Some(params_count),
    get_info: Some(params_get_info),
    get_value: Some(params_get_value),
    value_to_text: Some(params_value_to_text),
    text_to_value: Some(params_text_to_value),
    flush: Some(params_flush),
};

// -------------------------------------------------------------------- ports

unsafe extern "C" fn audio_ports_count(p: *const clap_plugin, is_input: bool) -> u32 {
    if is_input && inst(p).is_sine {
        0
    } else {
        1
    }
}

unsafe extern "C" fn audio_ports_get(p: *const clap_plugin, index: u32, is_input: bool, info: *mut clap_audio_port_info) -> bool {
    if index != 0 || (is_input && inst(p).is_sine) {
        return false;
    }
    let info = &mut *info;
    info.id = if is_input { 10 } else { 20 };
    write_str(&mut info.name, if is_input { "in" } else { "out" });
    info.flags = CLAP_AUDIO_PORT_IS_MAIN;
    info.channel_count = 2;
    info.port_type = CLAP_PORT_STEREO.as_ptr();
    info.in_place_pair = u32::MAX;
    true
}

static AUDIO_PORTS: clap_plugin_audio_ports = clap_plugin_audio_ports { count: Some(audio_ports_count), get: Some(audio_ports_get) };

unsafe extern "C" fn note_ports_count(_p: *const clap_plugin, is_input: bool) -> u32 {
    if is_input {
        1
    } else {
        0
    }
}

unsafe extern "C" fn note_ports_get(_p: *const clap_plugin, index: u32, is_input: bool, info: *mut clap_note_port_info) -> bool {
    if index != 0 || !is_input {
        return false;
    }
    let info = &mut *info;
    info.id = 30;
    info.supported_dialects = CLAP_NOTE_DIALECT_CLAP;
    info.preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
    write_str(&mut info.name, "notes");
    true
}

static NOTE_PORTS: clap_plugin_note_ports = clap_plugin_note_ports { count: Some(note_ports_count), get: Some(note_ports_get) };

unsafe extern "C" fn latency_get(_p: *const clap_plugin) -> u32 {
    DELAY as u32
}

static LATENCY: clap_plugin_latency = clap_plugin_latency { get: Some(latency_get) };

// ---------------------------------------------------------- state and patches

unsafe extern "C" fn state_save(p: *const clap_plugin, stream: *const clap_ostream) -> bool {
    let i = inst(p);
    let mut bytes = i.value.to_le_bytes().to_vec();
    bytes.extend_from_slice(&i.octave.to_le_bytes());
    ((*stream).write.unwrap())(stream, bytes.as_ptr() as *const c_void, bytes.len() as u64) == bytes.len() as i64
}

unsafe extern "C" fn state_load(p: *const clap_plugin, stream: *const clap_istream) -> bool {
    let mut bytes = [0u8; 12];
    let mut got = 0;
    while got < bytes.len() {
        let n = ((*stream).read.unwrap())(stream, bytes.as_mut_ptr().add(got) as *mut c_void, (bytes.len() - got) as u64);
        if n <= 0 {
            return false;
        }
        got += n as usize;
    }
    let i = inst(p);
    i.value = f64::from_le_bytes(bytes[..8].try_into().unwrap());
    i.octave = i32::from_le_bytes(bytes[8..].try_into().unwrap());
    true
}

static STATE: clap_plugin_state = clap_plugin_state { save: Some(state_save), load: Some(state_load) };

unsafe extern "C" fn preset_from_location(p: *const clap_plugin, kind: clap_preset_discovery_location_kind, location: *const c_char, _key: *const c_char) -> bool {
    if kind != CLAP_PRESET_DISCOVERY_LOCATION_FILE || location.is_null() {
        return false;
    }
    let Some(text) = CStr::from_ptr(location).to_str().ok().and_then(|f| std::fs::read_to_string(f).ok()) else { return false };
    let mut words = text.split_whitespace();
    let (Some(level), Some(octave)) = (words.next().and_then(|w| w.parse::<f64>().ok()), words.next().and_then(|w| w.parse::<i32>().ok())) else { return false };
    let i = inst(p);
    i.value = level;
    i.octave = octave;
    true
}

static PRESET_LOAD: clap_plugin_preset_load = clap_plugin_preset_load { from_location: Some(preset_from_location) };

static PROVIDER_DESC: Sync<clap_preset_discovery_provider_descriptor> = Sync(clap_preset_discovery_provider_descriptor { clap_version: CLAP_VERSION, id: c"dev.webdaw.test-presets".as_ptr(), name: c"Test Presets".as_ptr(), vendor: c"Web DAW".as_ptr() });

struct Provider {
    provider: clap_preset_discovery_provider,
    indexer: *const clap_preset_discovery_indexer,
}

unsafe extern "C" fn provider_init(p: *const clap_preset_discovery_provider) -> bool {
    let indexer = (*((*p).provider_data as *const Provider)).indexer;
    let filetype = clap_preset_discovery_filetype { name: c"Test sine preset".as_ptr(), description: c"".as_ptr(), file_extension: c"tsp".as_ptr() };
    ((*indexer).declare_filetype.unwrap())(indexer, &filetype);
    if let Some(dir) = std::env::var_os("CLAP_TEST_PRESETS").and_then(|d| CString::new(d.into_encoded_bytes()).ok()) {
        let location = clap_preset_discovery_location { flags: CLAP_PRESET_DISCOVERY_IS_FACTORY_CONTENT, name: c"Factory".as_ptr(), kind: CLAP_PRESET_DISCOVERY_LOCATION_FILE, location: dir.as_ptr() };
        ((*indexer).declare_location.unwrap())(indexer, &location);
    }
    true
}

unsafe extern "C" fn provider_destroy(p: *const clap_preset_discovery_provider) {
    drop(Box::from_raw((*p).provider_data as *mut Provider));
}

unsafe extern "C" fn provider_metadata(_p: *const clap_preset_discovery_provider, _kind: clap_preset_discovery_location_kind, _location: *const c_char, _r: *const clap_preset_discovery_metadata_receiver) -> bool {
    false
}

unsafe extern "C" fn provider_extension(_p: *const clap_preset_discovery_provider, _id: *const c_char) -> *const c_void {
    ptr::null()
}

unsafe extern "C" fn discovery_count(_f: *const clap_preset_discovery_factory) -> u32 {
    1
}

unsafe extern "C" fn discovery_descriptor(_f: *const clap_preset_discovery_factory, index: u32) -> *const clap_preset_discovery_provider_descriptor {
    if index == 0 {
        &PROVIDER_DESC.0
    } else {
        ptr::null()
    }
}

unsafe extern "C" fn discovery_create(_f: *const clap_preset_discovery_factory, indexer: *const clap_preset_discovery_indexer, id: *const c_char) -> *const clap_preset_discovery_provider {
    if CStr::from_ptr(id) != CStr::from_ptr(PROVIDER_DESC.0.id) {
        return ptr::null();
    }
    let raw = Box::into_raw(Box::new(Provider {
        provider: clap_preset_discovery_provider { desc: &PROVIDER_DESC.0, provider_data: ptr::null_mut(), init: Some(provider_init), destroy: Some(provider_destroy), get_metadata: Some(provider_metadata), get_extension: Some(provider_extension) },
        indexer,
    }));
    (*raw).provider.provider_data = raw as *mut c_void;
    &(*raw).provider
}

static DISCOVERY: clap_preset_discovery_factory = clap_preset_discovery_factory { count: Some(discovery_count), get_descriptor: Some(discovery_descriptor), create: Some(discovery_create) };

// ------------------------------------------------------------------ factory

unsafe extern "C" fn factory_count(_f: *const clap_plugin_factory) -> u32 {
    3
}

unsafe extern "C" fn factory_descriptor(_f: *const clap_plugin_factory, index: u32) -> *const clap_plugin_descriptor {
    match index {
        0 => &GAIN_DESC.0,
        1 => &SINE_DESC.0,
        2 => &CRASH_DESC.0,
        _ => ptr::null(),
    }
}

unsafe extern "C" fn factory_create(_f: *const clap_plugin_factory, _host: *const clap_host, id: *const c_char) -> *const clap_plugin {
    let id = CStr::from_ptr(id);
    let is_crash = id == CRASH_ID;
    let (is_sine, desc) = if id == GAIN_ID {
        (false, &GAIN_DESC.0 as *const _)
    } else if id == SINE_ID {
        (true, &SINE_DESC.0 as *const _)
    } else if is_crash {
        (false, &CRASH_DESC.0 as *const _)
    } else {
        return ptr::null();
    };
    let instance = Box::new(Instance {
        plugin: clap_plugin {
            desc,
            plugin_data: ptr::null_mut(),
            init: Some(init),
            destroy: Some(destroy),
            activate: Some(activate),
            deactivate: Some(deactivate),
            start_processing: Some(start_processing),
            stop_processing: Some(stop_processing),
            reset: Some(reset),
            process: Some(process),
            get_extension: Some(get_extension),
            on_main_thread: Some(on_main_thread),
        },
        is_sine,
        is_crash,
        sr: 48000.0,
        value: if is_crash { 0.0 } else if is_sine { 0.5 } else { 1.0 },
        octave: 0,
        delay: [[0.0; DELAY]; 2],
        delay_pos: 0,
        voices: Vec::with_capacity(32),
    });
    let raw = Box::into_raw(instance);
    (*raw).plugin.plugin_data = raw as *mut c_void;
    &(*raw).plugin
}

static FACTORY: clap_plugin_factory = clap_plugin_factory {
    get_plugin_count: Some(factory_count),
    get_plugin_descriptor: Some(factory_descriptor),
    create_plugin: Some(factory_create),
};

unsafe extern "C" fn entry_init(_path: *const c_char) -> bool {
    true
}

unsafe extern "C" fn entry_deinit() {}

unsafe extern "C" fn entry_get_factory(id: *const c_char) -> *const c_void {
    if CStr::from_ptr(id) == CLAP_PLUGIN_FACTORY_ID {
        &FACTORY as *const _ as *const c_void
    } else if CStr::from_ptr(id) == CLAP_PRESET_DISCOVERY_FACTORY_ID {
        &DISCOVERY as *const _ as *const c_void
    } else {
        ptr::null()
    }
}

#[no_mangle]
#[allow(non_upper_case_globals)]
pub static clap_entry: clap_plugin_entry = clap_plugin_entry { clap_version: CLAP_VERSION, init: Some(entry_init), deinit: Some(entry_deinit), get_factory: Some(entry_get_factory) };
