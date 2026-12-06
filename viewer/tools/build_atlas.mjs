/**
 * Builds a matched sprite atlas (textures.png) and resolved model map (blockStates.js)
 * from PrismarineJS minecraft-assets block sprites, models, and blockstates.
 *
 * Usage:
 *   node viewer/tools/build_atlas.mjs <minecraft-assets-data-dir> <output-dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [, , srcArg, outArg] = process.argv;
if (!srcArg || !outArg) {
  console.error('Usage: node viewer/tools/build_atlas.mjs <assets-dir> <output-dir>');
  process.exit(1);
}

const srcDir = path.resolve(srcArg);
const outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });

function nextPow2(n) {
  let v = 1;
  while (v < n) v <<= 1;
  return v;
}

function cleanName(name) {
  if (typeof name !== 'string') return null;
  const noNs = name.includes(':') ? name.split(':')[1] : name;
  const idx = noNs.lastIndexOf('/');
  return idx >= 0 ? noNs.slice(idx + 1) : noNs;
}

function unwrapTex(ref) {
  if (ref && typeof ref === 'object') return ref.sprite ?? null;
  return ref;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error(`Invalid PNG: ${filePath}`);
  }
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let palette = null;
  let trns = null;
  const idats = [];

  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const stride = Math.ceil((width * channels * bitDepth) / 8);
  const scan = Buffer.alloc(width * height * Math.ceil((channels * bitDepth) / 8) || stride * height);
  const rowBytes = stride;
  const unfilt = Buffer.alloc(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const srcRow = y * (rowBytes + 1) + 1;
    const dstRow = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? unfilt[dstRow + x - bpp] : 0;
      const b = y > 0 ? unfilt[dstRow - rowBytes + x] : 0;
      const c = x >= bpp && y > 0 ? unfilt[dstRow - rowBytes + x - bpp] : 0;
      const cur = raw[srcRow + x];
      let val = cur;
      if (filter === 1) val = (cur + a) & 0xff;
      else if (filter === 2) val = (cur + b) & 0xff;
      else if (filter === 3) val = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (cur + paeth(a, b, c)) & 0xff;
      unfilt[dstRow + x] = val;
    }
  }
  void scan;

  const rgba = Buffer.alloc(width * height * 4);
  const trnsGray = colorType === 0 && trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
  const trnsR = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
  const trnsG = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
  const trnsB = colorType === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;

  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (colorType === 6 && bitDepth === 8) {
        const s = row + x * 4;
        rgba[dst] = unfilt[s];
        rgba[dst + 1] = unfilt[s + 1];
        rgba[dst + 2] = unfilt[s + 2];
        rgba[dst + 3] = unfilt[s + 3];
      } else if (colorType === 2 && bitDepth === 8) {
        const s = row + x * 3;
        const r = unfilt[s];
        const g = unfilt[s + 1];
        const b = unfilt[s + 2];
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = r === trnsR && g === trnsG && b === trnsB ? 0 : 255;
      } else if (colorType === 4 && bitDepth === 8) {
        const s = row + x * 2;
        rgba[dst] = unfilt[s];
        rgba[dst + 1] = unfilt[s];
        rgba[dst + 2] = unfilt[s];
        rgba[dst + 3] = unfilt[s + 1];
      } else if (colorType === 0) {
        let rawG = 0;
        let g = 0;
        if (bitDepth === 8) {
          rawG = unfilt[row + x];
          g = rawG;
        } else {
          const ppb = 8 / bitDepth;
          const byteVal = unfilt[row + Math.floor(x / ppb)];
          const shift = 8 - bitDepth - (x % ppb) * bitDepth;
          const mask = (1 << bitDepth) - 1;
          rawG = (byteVal >> shift) & mask;
          g = Math.round((rawG * 255) / mask);
        }
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = rawG === trnsGray ? 0 : 255;
      } else if (colorType === 3 && palette) {
        let idx = 0;
        if (bitDepth === 8) {
          idx = unfilt[row + x];
        } else {
          const ppb = 8 / bitDepth;
          const byteVal = unfilt[row + Math.floor(x / ppb)];
          const shift = 8 - bitDepth - (x % ppb) * bitDepth;
          const mask = (1 << bitDepth) - 1;
          idx = (byteVal >> shift) & mask;
        }
        rgba[dst] = palette[idx * 3] ?? 0;
        rgba[dst + 1] = palette[idx * 3 + 1] ?? 0;
        rgba[dst + 2] = palette[idx * 3 + 2] ?? 0;
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { width, height, rgba };
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function buildAtlas() {
  const blocksDir = path.join(srcDir, 'blocks');
  const files = fs.readdirSync(blocksDir).filter((f) => f.endsWith('.png')).sort();
  const tiles = [];

  // Fallback magenta/black checkerboard "missing" tile
  const missing = Buffer.alloc(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4;
      const mag = ((x >> 3) ^ (y >> 3)) === 0;
      missing[i] = mag ? 248 : 0;
      missing[i + 1] = 0;
      missing[i + 2] = mag ? 248 : 0;
      missing[i + 3] = 255;
    }
  }
  tiles.push({ name: 'missing', w: 16, h: 16, rgba: missing });

  for (const file of files) {
    const name = file.slice(0, -4);
    const decoded = decodePng(path.join(blocksDir, file));
    const frameH = Math.min(decoded.width, decoded.height);
    const cropped = decoded.rgba.subarray(0, decoded.width * frameH * 4);
    tiles.push({ name, w: decoded.width, h: frameH, rgba: cropped });
  }

  const area = tiles.reduce((sum, t) => sum + t.w * t.h, 0);
  const maxW = tiles.reduce((m, t) => Math.max(m, t.w), 16);
  const width = nextPow2(Math.max(maxW, Math.ceil(Math.sqrt(area))));

  tiles.sort((a, b) => b.h - a.h || a.name.localeCompare(b.name));

  let shelfX = 0;
  let shelfY = 0;
  let shelfH = 0;
  for (const tile of tiles) {
    if (shelfX + tile.w > width) {
      shelfX = 0;
      shelfY += shelfH;
      shelfH = 0;
    }
    tile.x = shelfX;
    tile.y = shelfY;
    shelfX += tile.w;
    shelfH = Math.max(shelfH, tile.h);
  }

  const height = nextPow2(shelfY + shelfH);
  const atlasRgba = Buffer.alloc(width * height * 4);
  const index = {};

  for (const tile of tiles) {
    for (let row = 0; row < tile.h; row++) {
      const srcOff = row * tile.w * 4;
      const dstOff = ((tile.y + row) * width + tile.x) * 4;
      tile.rgba.copy(atlasRgba, dstOff, srcOff, srcOff + tile.w * 4);
    }
    index[tile.name] = {
      u: tile.x / width,
      v: tile.y / height,
      su: tile.w / width,
      sv: tile.h / height,
    };
  }

  return { width, height, atlasRgba, index };
}

const models = JSON.parse(fs.readFileSync(path.join(srcDir, 'blocks_models.json'), 'utf8'));
const states = JSON.parse(fs.readFileSync(path.join(srcDir, 'blocks_states.json'), 'utf8'));
const { width, height, atlasRgba, index: atlasIndex } = buildAtlas();

const modelCache = new Map();

function getModel(rawName, stack = new Set()) {
  const name = cleanName(rawName);
  if (!name) return { textures: {}, elements: [], ao: true };
  if (modelCache.has(name)) return modelCache.get(name);
  if (stack.has(name) || !(name in models)) return { textures: {}, elements: [], ao: true };

  const nextStack = new Set(stack);
  nextStack.add(name);
  const raw = models[name];

  const rawTextures = {};
  let rawElements = [];
  let ao = raw.ambientocclusion !== undefined ? raw.ambientocclusion : true;

  if (raw.parent) {
    const parent = getModelRaw(raw.parent, nextStack);
    Object.assign(rawTextures, parent.rawTextures);
    rawElements = parent.rawElements;
    if (raw.ambientocclusion === undefined) ao = parent.ao;
  }

  if (raw.textures) {
    Object.assign(rawTextures, raw.textures);
  }
  if (raw.elements) {
    rawElements = raw.elements;
  }

  const resolveTexVar = (ref) => {
    let cur = unwrapTex(ref);
    let guard = 0;
    while (typeof cur === 'string' && cur.startsWith('#') && guard++ < 12) {
      cur = unwrapTex(rawTextures[cur.slice(1)]);
    }
    const clean = cleanName(cur);
    return clean && atlasIndex[clean] ? atlasIndex[clean] : null;
  };

  const resolvedTextures = {};
  for (const key of Object.keys(rawTextures)) {
    const t = resolveTexVar(`#${key}`);
    if (t) resolvedTextures[key] = t;
  }

  const resolvedElements = rawElements.map((el) => {
    const frm = el.from || [0, 0, 0];
    const to = el.to || [16, 16, 16];
    const faces = {};

    for (const [faceName, face] of Object.entries(el.faces || {})) {
      const texAtlas = resolveTexVar(face.texture);
      if (!texAtlas) continue;

      const defaultUv = {
        north: [16 - to[0], 16 - to[1], 16 - frm[0], 16 - frm[1]],
        east: [16 - to[2], 16 - to[1], 16 - frm[2], 16 - frm[1]],
        south: [frm[0], 16 - to[1], to[0], 16 - frm[1]],
        west: [frm[2], 16 - to[1], to[2], 16 - frm[1]],
        up: [frm[0], frm[2], to[0], to[2]],
        down: [frm[0], 16 - to[2], to[0], 16 - frm[2]],
      }[faceName] || [0, 0, 16, 16];

      const uv = face.uv || defaultUv;
      const outFace = {
        uv,
        texture: {
          u: texAtlas.u + (uv[0] * texAtlas.su) / 16,
          v: texAtlas.v + (uv[1] * texAtlas.sv) / 16,
          su: ((uv[2] - uv[0]) * texAtlas.su) / 16,
          sv: ((uv[3] - uv[1]) * texAtlas.sv) / 16,
        },
      };
      if (face.tintindex !== undefined) outFace.tintindex = face.tintindex;
      if (face.cullface !== undefined) outFace.cullface = face.cullface;
      if (face.rotation !== undefined) outFace.rotation = face.rotation;
      faces[faceName] = outFace;
    }

    const outEl = { from: frm, to, faces };
    if (el.rotation) outEl.rotation = el.rotation;
    if (el.shade !== undefined) outEl.shade = el.shade;
    return outEl;
  });

  const result = { textures: resolvedTextures, elements: resolvedElements, ao };
  modelCache.set(name, result);
  return result;
}

const rawCache = new Map();
function getModelRaw(rawName, stack = new Set()) {
  const name = cleanName(rawName);
  if (!name) return { rawTextures: {}, rawElements: [], ao: true };
  if (rawCache.has(name)) return rawCache.get(name);
  if (stack.has(name) || !(name in models)) return { rawTextures: {}, rawElements: [], ao: true };
  const nextStack = new Set(stack);
  nextStack.add(name);
  const raw = models[name];
  const rawTextures = {};
  let rawElements = [];
  let ao = raw.ambientocclusion !== undefined ? raw.ambientocclusion : true;
  if (raw.parent) {
    const p = getModelRaw(raw.parent, nextStack);
    Object.assign(rawTextures, p.rawTextures);
    rawElements = p.rawElements;
    if (raw.ambientocclusion === undefined) ao = p.ao;
  }
  if (raw.textures) Object.assign(rawTextures, raw.textures);
  if (raw.elements) rawElements = raw.elements;
  const out = { rawTextures, rawElements, ao };
  rawCache.set(name, out);
  return out;
}

function pickCanonicalVariant(state) {
  if (!state) return null;
  if (state.variants) {
    const entries = Object.entries(state.variants);
    if (!entries.length) return null;
    const preferredOrder = [
      '',
      'axis=y',
      'snowy=false',
      'type=bottom',
      'half=bottom,shape=straight',
      'facing=north,half=bottom,shape=straight',
      'facing=north',
      'age=0',
      'stage=0',
      'lit=false',
    ];
    let picked = entries[0][1];
    for (const key of preferredOrder) {
      if (key in state.variants) {
        picked = state.variants[key];
        break;
      }
    }
    if (picked === entries[0][1]) {
      const upright = entries.find(([k]) => /axis=y|snowy=false|half=bottom|type=bottom|facing=north/.test(k));
      if (upright) picked = upright[1];
    }
    return Array.isArray(picked) ? picked[0] : picked;
  }
  if (state.multipart) {
    // Collect parts that apply unconditionally or represent default base
    const uncond = state.multipart.filter((p) => !p.when);
    const chosen = uncond.length ? uncond[0] : state.multipart[0];
    const apply = chosen?.apply;
    return Array.isArray(apply) ? apply[0] : apply;
  }
  return null;
}

const resolved = {};
for (const [name, state] of Object.entries(states)) {
  const variant = pickCanonicalVariant(state);
  if (!variant?.model) continue;
  const model = getModel(variant.model);
  resolved[name] = {
    variants: {
      '': [
        {
          model: {
            textures: model.textures,
            elements: model.elements,
            ao: model.ao,
          },
          ...(variant.x ? { x: variant.x } : {}),
          ...(variant.y ? { y: variant.y } : {}),
          ...(variant.uvlock ? { uvlock: true } : {}),
        },
      ],
    },
  };
}

fs.writeFileSync(path.join(outDir, 'textures.png'), encodePng(width, height, atlasRgba));
fs.writeFileSync(
  path.join(outDir, 'blockStates.js'),
  `window.BLOCK_STATES = ${JSON.stringify(resolved)};\n`,
  'utf8',
);

console.log(`Built atlas ${width}x${height} (${Object.keys(atlasIndex).length} sprites) and ${Object.keys(resolved).length} blockStates`);
