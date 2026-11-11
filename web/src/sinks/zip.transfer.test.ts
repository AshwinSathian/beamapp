// A sink may transfer the buffer it is given (SwStreamSink does, Q51(10)): ZipSink must not read the chunk after
// `write`, or its next offset is wrong and the stream dies with bad_offset. Found by the first browser run (SCR-RECEIVER).
import { describe, expect, it } from 'vitest';
import { SinkError } from '../engine/errors';
import type { FileSink } from '../engine/io';
import { ZipSink } from './zip';

describe('ZipSink with an out sink that takes ownership of each chunk', () => {
  it('keeps contiguous offsets and writes every byte', async () => {
    let next = 0;
    const got: Uint8Array[] = [];
    const out: FileSink = {
      write: (offset, data) => {
        if (offset !== next) return Promise.reject(new SinkError('bad_offset'));
        next += data.byteLength;
        got.push(data.slice());
        structuredClone(data.buffer, { transfer: [data.buffer] }); // detach, as postMessage(buf, [buf]) does
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
      abort: () => Promise.resolve(),
    };
    const zip = ZipSink.create({ out, now: new Date(2026, 10, 11, 9, 5) });
    const a = zip.openEntry(['x', 'a.bin']);
    await a.write(0, new Uint8Array(1000).fill(1));
    await a.write(1000, new Uint8Array(1000).fill(2));
    await a.close();
    const b = zip.openEntry(['x', 'b.bin']);
    await b.write(0, new Uint8Array(10).fill(3));
    await b.close();
    await zip.finish();
    const all = new Uint8Array(got.reduce((n, g) => n + g.length, 0));
    let o = 0;
    for (const g of got) {
      all.set(g, o);
      o += g.length;
    }
    expect(all.length).toBe(next);
    expect(new TextDecoder().decode(all.subarray(0, 4))).toBe('PK\u0003\u0004');
    // End of central directory: its size field must equal what lies between the directory and itself.
    const dv = new DataView(all.buffer);
    const eocd = all.length - 22;
    expect(dv.getUint32(eocd, true)).toBe(0x06054b50);
    expect(dv.getUint32(eocd + 12, true)).toBe(eocd - dv.getUint32(eocd + 16, true));
  });
});
