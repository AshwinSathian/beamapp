// Independent cross-check of ECDH and AES-GCM in testdata/vectors using Node's OpenSSL-backed crypto.
// Run: node tools/vectors/crosscheck.mjs testdata/vectors
import { createECDH, createCipheriv, createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const d = process.argv[2] ?? 'testdata/vectors';
const J = (f) => JSON.parse(readFileSync(`${d}/${f}`, 'utf8'));
const x = (h) => Buffer.from(h, 'hex');
let checks = 0;
const eq = (a, b, what) => {
  if (a !== b) { console.error(`MISMATCH ${what}: ${a} != ${b}`); process.exit(1); }
  checks++;
};
const gcm = (key, nonce, aad, pt) => {
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(aad);
  return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
};
const sha = (b) => createHash('sha256').update(b).digest('hex');

const hs = J('handshake.json');
const s = createECDH('prime256v1'); s.setPrivateKey(x(hs.senderPriv.scalarHex));
const r = createECDH('prime256v1'); r.setPrivateKey(x(hs.recvPriv.scalarHex));
eq(s.getPublicKey('hex'), hs.pkS, 'pkS');
eq(r.getPublicKey('hex'), hs.pkR, 'pkR');
eq(s.computeSecret(x(hs.pkR)).toString('hex'), hs.ikm, 'ikm (sender side)');
eq(r.computeSecret(x(hs.pkS)).toString('hex'), hs.ikm, 'ikm (receiver side)');

const fv = J('files.json');
for (const f of fv.files) {
  for (const c of f.chunks) {
    const off = c.chunkIdx * fv.chunkPlaintext;
    const pt = Buffer.alloc(c.plaintextLen);
    for (let i = 0; i < pt.length; i++) pt[i] = ((off + i) * 31 + f.fileIdx * 7) & 0xff;
    const frame = Buffer.concat([x(c.headerHex), gcm(x(f.fileKeyHex), x(c.nonceHex), x(c.aadHex), pt)]);
    eq(frame.length, c.frameLen, 'frameLen');
    eq(sha(frame), c.frameSha256, `frame sha file ${f.fileIdx} chunk ${c.chunkIdx} epoch ${c.epoch}`);
    if (c.frameHex) eq(frame.toString('hex'), c.frameHex, 'frameHex');
  }
}

for (const c of J('ctrl.json').cases) {
  const key = x(hs.keys[c.dirTag === 1 ? 'ctrl/s2r' : 'ctrl/r2s']);
  const frame = Buffer.concat([x(c.headerHex), gcm(key, x(c.nonceHex), x(c.aadHex), x(c.plaintextHex))]);
  eq(frame.toString('hex'), c.frameHex, `ctrl ${c.dirTag}/${c.seq}`);
}

const sig = J('sig.json');
const slot = x(hs.slotId);
for (const p of sig.plain) eq(Buffer.concat([Buffer.from([0]), Buffer.from(p.json)]).toString('base64url'), p.d, 'plain d');
for (const c of sig.sealed) {
  const key = x(hs.keys[c.dirTag === 1 ? 'sig/s2r' : 'sig/r2s']);
  const seq = Buffer.alloc(8); seq.writeBigUInt64BE(BigInt(c.seq));
  const dir = Buffer.alloc(4); dir.writeUInt32BE(c.dirTag);
  const ct = gcm(key, Buffer.concat([dir, seq]), Buffer.concat([Buffer.from('beam/v1/sig'), slot, dir, seq]), Buffer.from(c.json));
  eq(Buffer.concat([Buffer.from([1]), seq, ct]).toString('base64url'), c.d, `sig ${c.dirTag}/${c.seq}`);
}

// HMAC chain once more with OpenSSL, so all three implementations agree.
const th = Buffer.from(hs.th, 'hex');
const prk = createHmac('sha256', x(hs.kLink)).update(x(hs.ikm)).digest();
eq(prk.toString('hex'), hs.prk, 'prk');
eq(createHmac('sha256', prk).update(Buffer.concat([Buffer.from('beam/v1/commit'), th, Buffer.from([1])])).digest('hex'), hs.keys.commit, 'commit key');

console.log(`node crosscheck OK: ${checks} checks`);
