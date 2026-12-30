// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInstrumentHost } from './instrument-host.mjs';
import { measureRender } from './measure.mjs';

function fixture() {
  const memory = new WebAssembly.Memory({initial: 1});
  const events = [];
  function adapter(gain) {
    const heap = new WebAssembly.Memory({initial: 1});
    return {
      pcm: () => new Float32Array(heap.buffer),
      create(rate) {
        let volume = 0;
        return {
          note(p,v) { volume = v; events.push([p,v]); },
          silence(reset) { volume = 0; events.push(reset); },
          tempo(bpm) { events.push(bpm); },
          param(key,v) { events.push([key,v]); },
          load(bytes) { events.push([...bytes]); },
          process(n,beat) {
            memory.grow(1);
            heap.grow(1);
            new Float32Array(heap.buffer).fill(volume * gain, 4, 4 + n * 2);
            events.push([rate,beat]);
            return 4;
          },
          dispose() { events.push('released'); },
        };
      },
    };
  }
  const host = createInstrumentHost([[0,adapter(1)],[1,adapter(2)]]);
  host.attach({exports:{memory}});
  return { memory, events, io: host.imports };
}

test('independent handles mix across adapters and survive both heaps growing', () => {
  const {memory, io, events} = fixture();
  const a = io.create(48000,0), b = io.create(48000,0), c = io.create(48000,1);
  io.note(a,60,3);
  io.note(b,62,4);
  io.note(c,64,5);
  io.silence(b,1);
  for (const id of [a,b,c]) io.process(id,8,2,1.5);
  assert.deepEqual([...new Float64Array(memory.buffer,0,6)], [0,13,13,13,13,0]);
  assert.deepEqual(events.at(-1), [48000,1.5]);
  io.release(a);
  assert.equal(events.at(-1),'released');
  assert.throws(() => io.note(a,60,0), RangeError);
  assert.throws(() => io.release(a), RangeError);
  io.process(c,8,1,2);
  assert.equal(new Float64Array(memory.buffer)[1],23);
});

test('patch bytes, UTF-8 parameter names and tempo cross the boundary', () => {
  const {memory, io, events} = fixture();
  const id = io.create(44100,1);
  new Uint8Array(memory.buffer).set([0,255,195,169]);
  io.state(id,0,2);
  io.param(id,2,2,0.5);
  io.tempo(id,124);
  assert.deepEqual(events, [[0,255],['é',0.5],124]);
  assert.throws(() => io.state(id,65535,2),RangeError);
  assert.throws(() => io.create(44100,2),RangeError);
  assert.throws(() => io.process(id,4,1,0),RangeError);
  assert.throws(() => io.process(id,65528,1,0),RangeError);
});

test('timing excludes warmup and counts blocks exceeding the deadline', () => {
  const ticks = [0,1,2,5,6,8];
  let calls = 0;
  const result = measureRender(n => {
    calls++;
    return new Float32Array(2*n).fill(-0.25);
  }, {sampleRate:48000,frames:96,warmup:1,blocks:3,clock:()=>ticks.shift()});
  assert.equal(calls,4);
  assert.deepEqual(result,{elapsed:6,late:1,peak:0.25,budget:2,p95:3});
  assert.throws(()=>measureRender(()=>[NaN,0],{frames:1,warmup:0,blocks:1}),/Non-finite/);
});
