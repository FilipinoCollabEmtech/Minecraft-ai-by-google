import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';

const STATE_TO_BLOCK: string[] = (() => {
  const raw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/mc26Blocks.json'), 'utf8'),
  ) as Array<[string, number]>;
  const table: string[] = [];
  for (const [name, count] of raw) {
    const full = `minecraft:${name}`;
    for (let i = 0; i < count; i++) table.push(full);
  }
  return table;
})();

export interface Mc26PlayerInfo {
  uuid: string;
  name: string;
  gamemode: string;
  ping: number;
}

interface DecodedSection {
  singleState: number | null;
  states: Uint32Array | null;
}

interface DecodedChunk {
  cx: number;
  cz: number;
  minY: number;
  sections: DecodedSection[];
}

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (true) {
    if ((v & ~0x7f) === 0) {
      bytes.push(v);
      break;
    }
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return Buffer.from(bytes);
}

function readVarInt(buf: Buffer, offset = 0): [number, number] | null {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7;
    if (shift > 35) return null;
  }
  return null;
}

function readVarBigInt(buf: Buffer, offset = 0): [bigint, number] | null {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7n;
    if (shift > 70n) return null;
  }
  return null;
}

function readPalettedContainer(
  buf: Buffer,
  offset: number,
  size: number,
  isBiome: boolean,
  decodeValues: boolean,
): { singleState: number | null; states: Uint32Array | null; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const bitsPerEntry = buf[offset++];

  if (bitsPerEntry === 0) {
    const valRes = readVarInt(buf, offset);
    if (!valRes) return null;
    return {
      singleState: valRes[0],
      states: null,
      nextOffset: valRes[1],
    };
  }

  const maxIndirectBpe = isBiome ? 3 : 8;
  let palette: number[] | null = null;
  if (bitsPerEntry <= maxIndirectBpe) {
    const lenRes = readVarInt(buf, offset);
    if (!lenRes) return null;
    const [pLen, pStart] = lenRes;
    offset = pStart;
    if (decodeValues) palette = new Array<number>(pLen);
    for (let i = 0; i < pLen; i++) {
      const eRes = readVarInt(buf, offset);
      if (!eRes) return null;
      if (palette) palette[i] = eRes[0];
      offset = eRes[1];
    }
  }

  const valuesPerLong = Math.floor(64 / bitsPerEntry);
  if (valuesPerLong <= 0) return null;
  const longsCount = Math.ceil(size / valuesPerLong);
  if (offset + longsCount * 8 > buf.length) return null;

  let states: Uint32Array | null = null;
  if (decodeValues) {
    states = new Uint32Array(size);
    const mask = (1n << BigInt(bitsPerEntry)) - 1n;
    const bpeBig = BigInt(bitsPerEntry);
    let idx = 0;
    for (let l = 0; l < longsCount && idx < size; l++) {
      const word = buf.readBigUInt64BE(offset + l * 8);
      for (let j = 0; j < valuesPerLong && idx < size; j++) {
        const raw = Number((word >> (BigInt(j) * bpeBig)) & mask);
        states[idx++] = palette ? (palette[raw] ?? 0) : raw;
      }
    }
  }

  return {
    singleState: null,
    states,
    nextOffset: offset + longsCount * 8,
  };
}

function encodeString(str: string): Buffer {
  const buf = Buffer.from(str, 'utf8');
  return Buffer.concat([encodeVarInt(buf.length), buf]);
}

function readString(buf: Buffer, offset: number): [string, number] | null {
  const lenRes = readVarInt(buf, offset);
  if (!lenRes) return null;
  const [len, start] = lenRes;
  if (start + len > buf.length) return null;
  return [buf.subarray(start, start + len).toString('utf8'), start + len];
}

function uuidBytesToString(buf: Buffer): string {
  const hex = buf.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function offlineUuid(username: string): Buffer {
  // Deterministic 16-byte offline-style UUID
  const bytes = Buffer.alloc(16);
  for (let i = 0; i < username.length; i++) {
    bytes[i % 16] = (bytes[i % 16] ^ username.charCodeAt(i)) & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x30;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes;
}

function extractReadableStrings(buf: Buffer): string[] {
  const found: string[] = [];
  let i = 0;
  while (i < buf.length - 2) {
    // Look for NBT string tags (u16 length in payload) or UTF-8 runs
    const len = buf.readUInt16BE(i);
    if (len >= 2 && len <= 128 && i + 2 + len <= buf.length) {
      const slice = buf.subarray(i + 2, i + 2 + len);
      let printable = true;
      for (let j = 0; j < slice.length; j++) {
        const c = slice[j];
        if (c < 0x20 || c > 0x7e) {
          printable = false;
          break;
        }
      }
      if (printable) {
        const s = slice.toString('utf8');
        if (!['color', 'extra', 'text', 'translate', 'with', 'click_event', 'hover_event', 'action', 'value', 'command', 'insertion', 'name', 'id', 'uuid', 'minecraft:player', 'show_entity', 'suggest_command'].includes(s)) {
          found.push(s);
        }
        i += 2 + len;
        continue;
      }
    }
    i++;
  }
  return found;
}

export class Mc26Client extends EventEmitter {
  private socket: net.Socket | null = null;
  private threshold = -1;
  private protocolState: 'login' | 'config' | 'play' | 'closed' = 'login';
  private rxBuf = Buffer.alloc(0);
  private spawned = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private readonly chunks = new Map<string, DecodedChunk>();

  public readonly host: string;
  public readonly port: number;
  public readonly username: string;
  public readonly players = new Map<string, Mc26PlayerInfo>();
  public x = 0;
  public y = 64;
  public z = 0;
  public yaw = 0;
  public pitch = 0;

  constructor(host: string, port: number, username: string) {
    super();
    this.host = host;
    this.port = port;
    this.username = username;
  }

  public hasChunks(): boolean {
    return this.chunks.size > 0;
  }

  public getBlockName(wx: number, wy: number, wz: number): string | null {
    const cx = Math.floor(wx / 16);
    const cz = Math.floor(wz / 16);
    const chunk = this.chunks.get(`${cx},${cz}`);
    if (!chunk) return null;
    const secIdx = Math.floor((wy - chunk.minY) / 16);
    if (secIdx < 0 || secIdx >= chunk.sections.length) return 'minecraft:air';
    const section = chunk.sections[secIdx];
    let stateId = 0;
    if (section.singleState !== null) {
      stateId = section.singleState;
    } else if (section.states) {
      const lx = ((wx % 16) + 16) % 16;
      const lz = ((wz % 16) + 16) % 16;
      const ly = (((wy - chunk.minY) % 16) + 16) % 16;
      stateId = section.states[(ly << 8) | (lz << 4) | lx] ?? 0;
    }
    return STATE_TO_BLOCK[stateId] ?? 'minecraft:air';
  }

  private setBlockStateAt(wx: number, wy: number, wz: number, stateId: number) {
    const cx = Math.floor(wx / 16);
    const cz = Math.floor(wz / 16);
    const chunk = this.chunks.get(`${cx},${cz}`);
    if (!chunk) return;
    const secIdx = Math.floor((wy - chunk.minY) / 16);
    if (secIdx < 0 || secIdx >= chunk.sections.length) return;
    const section = chunk.sections[secIdx];
    const lx = ((wx % 16) + 16) % 16;
    const lz = ((wz % 16) + 16) % 16;
    const ly = (((wy - chunk.minY) % 16) + 16) % 16;
    const idx = (ly << 8) | (lz << 4) | lx;
    if (!section.states) {
      if (section.singleState === stateId) return;
      section.states = new Uint32Array(4096);
      if (section.singleState) section.states.fill(section.singleState);
      section.singleState = null;
    }
    section.states[idx] = stateId;
  }

  public connect() {
    this.socket = net.createConnection({ host: this.host, port: this.port });

    this.socket.on('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(this.port, 0);
      this.sendPacket(0x00, Buffer.concat([encodeVarInt(777), encodeString(this.host), portBuf, encodeVarInt(2)]));
      this.sendPacket(0x00, Buffer.concat([encodeString(this.username), offlineUuid(this.username)]));
    });

    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.on('end', () => this.handleClose('socketClosed'));
    this.socket.on('close', () => this.handleClose('closed'));
  }

  private handleClose(reason: string) {
    if (this.protocolState === 'closed') return;
    this.protocolState = 'closed';
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.emit('end', reason);
  }

  public quit() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.protocolState = 'closed';
    this.socket?.destroy();
    this.socket = null;
  }

  public chat(message: string) {
    if (this.protocolState !== 'play' || !this.socket) return;
    const trimmed = message.slice(0, 256);
    if (trimmed.startsWith('/')) {
      this.sendPacket(0x07, encodeString(trimmed.slice(1)));
      return;
    }
    const ts = Buffer.alloc(8);
    ts.writeBigInt64BE(BigInt(Date.now()));
    const salt = Buffer.alloc(8);
    const payload = Buffer.concat([
      encodeString(trimmed),
      ts,
      salt,
      Buffer.from([0]), // has signature = false
      encodeVarInt(0), // last seen offset
      Buffer.from([0, 0, 0, 0]), // 20-bit bitset (3 bytes) + checksum (1 byte)
    ]);
    this.sendPacket(0x09, payload);
  }

  public moveTo(x: number, y: number, z: number, yaw: number, pitch: number, onGround = true) {
    if (this.protocolState !== 'play' || !this.socket) return;
    this.x = x;
    this.y = y;
    this.z = z;
    this.yaw = yaw;
    this.pitch = pitch;
    const buf = Buffer.alloc(33);
    buf.writeDoubleBE(x, 0);
    buf.writeDoubleBE(y, 8);
    buf.writeDoubleBE(z, 16);
    buf.writeFloatBE(yaw, 24);
    buf.writeFloatBE(pitch, 28);
    buf.writeUInt8(onGround ? 0x01 : 0x00, 32);
    this.sendPacket(0x1f, buf);
  }

  public respawn() {
    if (this.protocolState !== 'play' || !this.socket) return;
    this.sendPacket(0x0c, encodeVarInt(0));
  }

  private sendPacket(id: number, payload: Buffer = Buffer.alloc(0)) {
    if (!this.socket || this.socket.destroyed) return;
    const inner = Buffer.concat([encodeVarInt(id), payload]);
    if (this.threshold >= 0) {
      const body =
        inner.length >= this.threshold
          ? Buffer.concat([encodeVarInt(inner.length), zlib.deflateSync(inner)])
          : Buffer.concat([encodeVarInt(0), inner]);
      this.socket.write(Buffer.concat([encodeVarInt(body.length), body]));
    } else {
      this.socket.write(Buffer.concat([encodeVarInt(inner.length), inner]));
    }
  }

  private onData(chunk: Buffer) {
    this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
    while (this.rxBuf.length > 0) {
      const lenRes = readVarInt(this.rxBuf, 0);
      if (!lenRes) break;
      const [pktLen, hdrEnd] = lenRes;
      if (this.rxBuf.length < hdrEnd + pktLen) break;

      let body = this.rxBuf.subarray(hdrEnd, hdrEnd + pktLen);
      this.rxBuf = this.rxBuf.subarray(hdrEnd + pktLen);

      if (this.threshold >= 0) {
        const dlRes = readVarInt(body, 0);
        if (!dlRes) continue;
        const [dataLen, dOff] = dlRes;
        try {
          body = dataLen === 0 ? body.subarray(dOff) : zlib.inflateSync(body.subarray(dOff));
        } catch {
          continue;
        }
      }

      const idRes = readVarInt(body, 0);
      if (!idRes) continue;
      const [id, pOff] = idRes;
      const payload = body.subarray(pOff);
      this.handlePacket(id, payload);
    }
  }

  private handlePacket(id: number, payload: Buffer) {
    if (this.protocolState === 'login') {
      if (id === 0x00) {
        const msg = extractReadableStrings(payload).join(' ') || payload.toString('utf8');
        this.emit('kicked', msg);
        this.quit();
      } else if (id === 0x03) {
        const t = readVarInt(payload, 0);
        if (t) this.threshold = t[0];
      } else if (id === 0x02) {
        this.sendPacket(0x03); // login_acknowledged
        this.protocolState = 'config';
        this.sendPacket(0x00, Buffer.concat([encodeString('en_us'), Buffer.from([8, 0, 1, 0x7f, 1, 0, 1, 0])]));
      }
      return;
    }

    if (this.protocolState === 'config') {
      if (id === 0x02) {
        const msg = extractReadableStrings(payload).join(' ') || 'Disconnected during configuration';
        this.emit('kicked', msg);
        this.quit();
      } else if (id === 0x0f) {
        this.sendPacket(0x07, encodeVarInt(0)); // known_packs empty
      } else if (id === 0x04) {
        this.sendPacket(0x04, payload);
      } else if (id === 0x05) {
        this.sendPacket(0x05, payload);
      } else if (id === 0x03) {
        this.sendPacket(0x03); // acknowledge_finish_configuration
        this.protocolState = 'play';
        this.tickTimer = setInterval(() => {
          if (this.protocolState === 'play') {
            this.sendPacket(0x0d); // client_tick_end
          }
        }, 50);
      }
      return;
    }

    // Play state (MC 26.3 / protocol 777)
    switch (id) {
      case 0x20: {
        // disconnect
        const msg = extractReadableStrings(payload).join(' ') || 'Disconnected by server';
        this.emit('kicked', msg);
        this.quit();
        break;
      }
      case 0x2d: {
        // keep_alive -> 0x1c
        this.sendPacket(0x1c, payload);
        break;
      }
      case 0x3e: {
        // ping -> 0x2d pong
        this.sendPacket(0x2d, payload);
        break;
      }
      case 0x08: {
        // block_update
        if (payload.length >= 9) {
          const packed = payload.readBigInt64BE(0);
          const wx = Number(BigInt.asIntN(26, packed >> 38n));
          const wz = Number(BigInt.asIntN(26, (packed >> 12n) & 0x3ffffffn));
          const wy = Number(BigInt.asIntN(12, packed & 0xfffn));
          const stRes = readVarInt(payload, 8);
          if (stRes) {
            this.setBlockStateAt(wx, wy, wz, stRes[0]);
            this.emit('chunksUpdated');
          }
        }
        break;
      }
      case 0x26: {
        // forget_level_chunk (ChunkPos u64BE: low32=x, high32=z)
        if (payload.length >= 8) {
          const cz = payload.readInt32BE(0);
          const cx = payload.readInt32BE(4);
          this.chunks.delete(`${cx},${cz}`);
        }
        break;
      }
      case 0x2e: {
        // level_chunk_with_light
        if (payload.length < 10) break;
        const cx = payload.readInt32BE(0);
        const cz = payload.readInt32BE(4);
        let pos = 8;
        const hmCount = readVarInt(payload, pos);
        if (!hmCount) break;
        pos = hmCount[1];
        let hmOk = true;
        for (let i = 0; i < hmCount[0]; i++) {
          const kRes = readVarInt(payload, pos);
          if (!kRes) { hmOk = false; break; }
          pos = kRes[1];
          const lRes = readVarInt(payload, pos);
          if (!lRes) { hmOk = false; break; }
          pos = lRes[1] + lRes[0] * 8;
        }
        if (!hmOk || pos >= payload.length) break;

        const dataLenRes = readVarInt(payload, pos);
        if (!dataLenRes) break;
        const [dataLen, dataStart] = dataLenRes;
        const dataEnd = dataStart + dataLen;
        if (dataEnd > payload.length) break;

        let sPos = dataStart;
        const sections: DecodedSection[] = [];
        let ok = true;
        while (sPos < dataEnd) {
          if (sPos + 4 > dataEnd) { ok = false; break; }
          // block_count (u16) + fluid_count (u16)
          sPos += 4;
          const blockContainer = readPalettedContainer(payload, sPos, 4096, false, true);
          if (!blockContainer) { ok = false; break; }
          sPos = blockContainer.nextOffset;
          const biomeContainer = readPalettedContainer(payload, sPos, 64, true, false);
          if (!biomeContainer) { ok = false; break; }
          sPos = biomeContainer.nextOffset;
          sections.push({
            singleState: blockContainer.singleState,
            states: blockContainer.states,
          });
        }
        if (ok && sections.length > 0) {
          const minY = sections.length >= 24 ? -64 : 0;
          this.chunks.set(`${cx},${cz}`, { cx, cz, minY, sections });
          // Evict very distant chunks to bound memory
          if (this.chunks.size > 225) {
            const botCx = Math.floor(this.x / 16);
            const botCz = Math.floor(this.z / 16);
            for (const [k, ch] of this.chunks) {
              if (Math.abs(ch.cx - botCx) > 8 || Math.abs(ch.cz - botCz) > 8) {
                this.chunks.delete(k);
              }
            }
          }
        }
        break;
      }
      case 0x57: {
        // section_blocks_update
        if (payload.length < 9) break;
        const secLong = payload.readBigInt64BE(0);
        const sx = Number(BigInt.asIntN(22, secLong >> 42n));
        const sz = Number(BigInt.asIntN(22, (secLong >> 20n) & 0x3fffffn));
        const sy = Number(BigInt.asIntN(20, secLong & 0xfffffn));
        const countRes = readVarInt(payload, 8);
        if (!countRes) break;
        let pos = countRes[1];
        for (let i = 0; i < countRes[0]; i++) {
          const entryRes = readVarBigInt(payload, pos);
          if (!entryRes) break;
          const [packed, nextPos] = entryRes;
          pos = nextPos;
          const posPart = Number(packed & 4095n);
          const stateId = Number(packed >> 12n);
          const lx = (posPart >> 8) & 15;
          const lz = (posPart >> 4) & 15;
          const ly = posPart & 15;
          this.setBlockStateAt(sx * 16 + lx, sy * 16 + ly, sz * 16 + lz, stateId);
        }
        this.emit('chunksUpdated');
        break;
      }
      case 0x0b: {
        // chunk_batch_finished -> 0x0b chunk_batch_received
        const f = Buffer.alloc(4);
        f.writeFloatBE(20.0, 0);
        this.sendPacket(0x0b, f);
        this.emit('chunksUpdated');
        break;
      }
      case 0x49: {
        // player_position
        const tidRes = readVarInt(payload, 0);
        if (!tidRes || tidRes[1] + 56 > payload.length) break;
        const [tid, off] = tidRes;
        this.x = payload.readDoubleBE(off);
        this.y = payload.readDoubleBE(off + 8);
        this.z = payload.readDoubleBE(off + 16);
        this.yaw = payload.readFloatBE(off + 48);
        this.pitch = payload.readFloatBE(off + 52);

        const tp = Buffer.alloc(32);
        tp.writeDoubleBE(this.x, 0);
        tp.writeDoubleBE(this.y, 8);
        tp.writeDoubleBE(this.z, 16);
        tp.writeFloatBE(this.yaw, 24);
        tp.writeFloatBE(this.pitch, 28);
        this.sendPacket(0x00, Buffer.concat([encodeVarInt(tid), tp]));

        if (!this.spawned) {
          this.spawned = true;
          this.sendPacket(0x2c); // player_loaded
          this.emit('spawn');
        } else {
          this.emit('position', { x: this.x, y: this.y, z: this.z, yaw: this.yaw, pitch: this.pitch });
        }
        break;
      }
      case 0x6a: {
        // set_health
        if (payload.length >= 5) {
          const health = payload.readFloatBE(0);
          const foodRes = readVarInt(payload, 4);
          const food = foodRes ? foodRes[0] : 20;
          this.emit('health', { health, food });
        }
        break;
      }
      case 0x47: {
        // player_info_update
        if (payload.length < 2) break;
        const actions = payload.readUInt8(0);
        const countRes = readVarInt(payload, 1);
        if (!countRes) break;
        const [count, firstPos] = countRes;
        let pos = firstPos;
        for (let i = 0; i < count && pos + 16 <= payload.length; i++) {
          const uuid = uuidBytesToString(payload.subarray(pos, pos + 16));
          pos += 16;
          if ((actions & 0x01) !== 0) {
            const nameRes = readString(payload, pos);
            if (!nameRes) break;
            const [name, nextPos] = nameRes;
            this.players.set(uuid, { uuid, name, gamemode: 'Survival', ping: 0 });
            pos = nextPos;
            // Skip remaining properties if single-entry packet
            const propRes = readVarInt(payload, pos);
            if (!propRes) break;
            pos = propRes[1];
            const [propCount] = propRes;
            for (let p = 0; p < propCount; p++) {
              const k = readString(payload, pos);
              if (!k) break;
              pos = k[1];
              const v = readString(payload, pos);
              if (!v) break;
              pos = v[1];
              if (pos >= payload.length) break;
              const signed = payload.readUInt8(pos++);
              if (signed) {
                const sig = readString(payload, pos);
                if (!sig) break;
                pos = sig[1];
              }
            }
          } else {
            break;
          }
        }
        break;
      }
      case 0x46: {
        // player_info_remove
        const countRes = readVarInt(payload, 0);
        if (!countRes) break;
        const [count, firstPos] = countRes;
        let pos = firstPos;
        for (let i = 0; i < count && pos + 16 <= payload.length; i++) {
          const uuid = uuidBytesToString(payload.subarray(pos, pos + 16));
          this.players.delete(uuid);
          pos += 16;
        }
        break;
      }
      case 0x42: {
        // player_chat
        const gIdx = readVarInt(payload, 0);
        if (!gIdx || gIdx[1] + 16 > payload.length) break;
        let pos = gIdx[1];
        const senderUuid = uuidBytesToString(payload.subarray(pos, pos + 16));
        pos += 16;
        const idxRes = readVarInt(payload, pos);
        if (!idxRes) break;
        pos = idxRes[1];
        if (pos >= payload.length) break;
        const hasSig = payload.readUInt8(pos++);
        if (hasSig) pos += 256;
        const msgRes = readString(payload, pos);
        if (!msgRes) break;
        const [message, afterMsg] = msgRes;
        const knownPlayer = this.players.get(senderUuid)?.name;
        const tailStrings = extractReadableStrings(payload.subarray(afterMsg));
        const sender = knownPlayer || tailStrings[tailStrings.length - 1] || senderUuid.slice(0, 8);
        this.emit('chat', sender, message);
        break;
      }
      case 0x7c: {
        // system_chat
        const strings = extractReadableStrings(payload);
        if (strings.length > 0) {
          const text = strings.join(' ').trim();
          if (text) this.emit('systemChat', text);
        }
        break;
      }
      default:
        break;
    }
  }
}
