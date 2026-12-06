import net from 'node:net';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Mc26Client } from './mc26Client.ts';

const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer') as typeof import('mineflayer');

export interface ChatEntry {
  id: number;
  time: string;
  sender: string;
  message: string;
  kind: 'bot' | 'player' | 'system' | 'command';
}

export interface EventEntry {
  id: number;
  time: string;
  level: 'info' | 'warn' | 'error' | 'action';
  source: string;
  message: string;
}

export interface PlayerEntry {
  name: string;
  uuid: string;
  ping: number;
  gamemode: string;
  state: 'Online' | 'Idle';
  x: number;
  y: number;
  z: number;
  health: number;
}

export interface BotRules {
  prefix: string;
  echoChat: boolean;
  ignoreSelf: boolean;
  autoReply: boolean;
  autoReconnect: boolean;
  autoRespawn: boolean;
  rateLimit: number;
}

export interface BotPosition {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export interface WorldBotState extends BotPosition {
  name: string;
  health: number;
  food: number;
}

export interface WorldChunkLayer {
  y: number;
  blocks: string;
}

export interface WorldChunk {
  x: number;
  z: number;
  layers: WorldChunkLayer[];
}

export interface WorldSnapshot {
  updated: number;
  status: string;
  world: string;
  bot: WorldBotState;
  min_y: number;
  y_min: number;
  y_max: number;
  chunk_count: number;
  palette: string[];
  chunks: WorldChunk[];
}

const DEFAULT_ADDRESS = process.env.MC_ADDRESS || 'stem.acore.qzz.io:25565';
const DEFAULT_USERNAME = (process.env.MC_USERNAME || 'JaxBot').slice(0, 16) || 'JaxBot';

const CHUNK_RADIUS = 2; // 5x5 chunks around the bot (from src/world_viewer.rs)
const BELOW_BOT = 8;
const ABOVE_BOT = 24;
const MIN_Y = -64;
const MAX_Y = 319;
const MAX_PALETTE = 36 * 36;

function nowTime(): string {
  return new Date().toLocaleTimeString('en-US', { hour12: false });
}

function encodeIndex(index: number): string {
  const clamped = Math.min(Math.max(0, index), MAX_PALETTE - 1);
  const hi = Math.floor(clamped / 36).toString(36);
  const lo = (clamped % 36).toString(36);
  return hi + lo;
}

function hash2D(x: number, z: number): number {
  let h = (x * 374761393 + z * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function hash3D(x: number, y: number, z: number): number {
  let h = (x * 374761393 + y * 1442695041 + z * 668265263) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);

  const n00 = hash2D(xi, zi);
  const n10 = hash2D(xi + 1, zi);
  const n01 = hash2D(xi, zi + 1);
  const n11 = hash2D(xi + 1, zi + 1);

  const nx0 = n00 * (1 - u) + n10 * u;
  const nx1 = n01 * (1 - u) + n11 * u;
  return nx0 * (1 - v) + nx1 * v;
}

function terrainHeight(x: number, z: number): number {
  const base = 63;
  const hills = smoothNoise(x * 0.055, z * 0.055) * 8 - 3;
  const detail = smoothNoise(x * 0.14 + 31, z * 0.14 - 19) * 3 - 1;
  const distFromSpawn = Math.hypot(x, z);
  const flatten = Math.max(0, Math.min(1, (distFromSpawn - 5) / 8));
  return Math.round(base + (hills + detail) * flatten);
}

function hasTreeAt(tx: number, tz: number): boolean {
  if (Math.hypot(tx, tz) < 7) return false;
  if (terrainHeight(tx, tz) <= 62) return false;
  return Math.abs(tx % 9) === 4 && Math.abs(tz % 9) === 4 && hash2D(tx * 3, tz * 7) > 0.35;
}

function blockAt(x: number, y: number, z: number): string {
  if (y <= MIN_Y) return 'minecraft:bedrock';

  if (x >= 4 && x <= 8 && z >= -3 && z <= 1) {
    const floorY = 63;
    if (y === floorY) return 'minecraft:stone_bricks';
    if (y >= floorY + 1 && y <= floorY + 3) {
      const isEdgeX = x === 4 || x === 8;
      const isEdgeZ = z === -3 || z === 1;
      if (isEdgeX && isEdgeZ) return 'minecraft:oak_log';
      if (isEdgeX || isEdgeZ) {
        if (x === 4 && z === -1 && y <= floorY + 2) return 'minecraft:air';
        if (y === floorY + 2 && (x === 6 || z === -1)) return 'minecraft:glass';
        return 'minecraft:oak_planks';
      }
      return 'minecraft:air';
    }
    if (y === floorY + 4) return 'minecraft:cobblestone';
  }

  const h = terrainHeight(x, z);
  const waterLevel = 62;

  if (y > h) {
    if (y <= waterLevel) return 'minecraft:water';
    for (let ox = -2; ox <= 2; ox++) {
      for (let oz = -2; oz <= 2; oz++) {
        const tx = x + ox;
        const tz = z + oz;
        if (!hasTreeAt(tx, tz)) continue;
        const th = terrainHeight(tx, tz);
        const trunkTop = th + 5;
        if (ox === 0 && oz === 0 && y > th && y <= trunkTop) {
          return (tx + tz) % 2 === 0 ? 'minecraft:oak_log' : 'minecraft:birch_log';
        }
        if (y >= th + 3 && y <= trunkTop + 1) {
          const dist = Math.abs(ox) + Math.abs(oz);
          if (y === trunkTop + 1 && dist > 1) continue;
          if (dist <= 3 && !(ox === 0 && oz === 0 && y <= trunkTop)) {
            return (tx + tz) % 2 === 0 ? 'minecraft:oak_leaves' : 'minecraft:birch_leaves';
          }
        }
      }
    }
    if (y === h + 1 && h > waterLevel + 1) {
      const veg = hash2D(x * 13 + 7, z * 17 - 3);
      if (veg > 0.96) return 'minecraft:poppy';
      if (veg > 0.92) return 'minecraft:dandelion';
      if (veg > 0.78) return 'minecraft:short_grass';
    }
    return 'minecraft:air';
  }

  if (y === h) {
    if (h <= waterLevel + 1) return 'minecraft:sand';
    return 'minecraft:grass_block';
  }
  if (y >= h - 3) {
    return h <= waterLevel + 1 ? 'minecraft:sandstone' : 'minecraft:dirt';
  }

  const r = hash3D(x, y, z);
  if (y < 52 && r > 0.985) return 'minecraft:diamond_ore';
  if (r > 0.965) return 'minecraft:iron_ore';
  if (r > 0.935) return 'minecraft:coal_ore';
  if (r < 0.04) return 'minecraft:gravel';
  return 'minecraft:stone';
}

interface McProbeResult {
  tcpConnected: boolean;
  serverOnline: boolean;
  latencyMs: number | null;
  motd?: string;
  version?: string;
  protocol?: number;
  reason?: string;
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

function encodeMcString(str: string): Buffer {
  const buf = Buffer.from(str, 'utf8');
  return Buffer.concat([encodeVarInt(buf.length), buf]);
}

function extractMotdText(description: unknown): string {
  if (typeof description === 'string') return description;
  if (description && typeof description === 'object') {
    const obj = description as { text?: string; extra?: Array<{ text?: string }> };
    const extra = Array.isArray(obj.extra) ? obj.extra.map((e) => e.text || '').join('') : '';
    return `${obj.text || ''}${extra}`.trim();
  }
  return '';
}

function probeMinecraftTcp(host: string, port: number, timeoutMs = 2500): Promise<McProbeResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let settled = false;
    let buffer = Buffer.alloc(0);

    const finish = (res: McProbeResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);
      const handshake = Buffer.concat([
        encodeVarInt(0),
        encodeVarInt(769),
        encodeMcString(host),
        portBuf,
        encodeVarInt(1),
      ]);
      const statusReq = Buffer.from([0x01, 0x00]);
      socket.write(Buffer.concat([encodeVarInt(handshake.length), handshake, statusReq]));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const text = buffer.toString('utf8');
      const jsonStart = text.indexOf('{');
      if (jsonStart !== -1) {
        try {
          const parsed = JSON.parse(text.slice(jsonStart)) as {
            version?: { name?: string; protocol?: number };
            description?: unknown;
          };
          const latencyMs = Math.max(1, Date.now() - start);
          const versionName = parsed.version?.name || '';
          const protocol = parsed.version?.protocol;
          const motd = extractMotdText(parsed.description);
          const lower = `${versionName} ${motd}`.toLowerCase();

          const isHibernatedOrOffline =
            protocol === -1 ||
            lower.includes('server offline') ||
            lower.includes('offline ·') ||
            lower.includes('starting') ||
            lower.includes('start or renew');

          finish({
            tcpConnected: true,
            serverOnline: !isHibernatedOrOffline,
            latencyMs,
            motd: motd || versionName,
            version: versionName,
            protocol,
            reason: isHibernatedOrOffline ? (motd || versionName || 'Server offline') : undefined,
          });
        } catch {
          // Wait for remaining packet bytes
        }
      }
    });

    socket.on('end', () => {
      finish({
        tcpConnected: false,
        serverOnline: false,
        latencyMs: null,
        reason: 'Remote server closed the connection without status data',
      });
    });

    socket.on('timeout', () => {
      finish({
        tcpConnected: false,
        serverOnline: false,
        latencyMs: null,
        reason: 'Minecraft server ping timed out',
      });
    });

    socket.on('error', (err) => {
      finish({
        tcpConnected: false,
        serverOnline: false,
        latencyMs: null,
        reason: err.message,
      });
    });
  });
}

export class MinecraftBotEngine {
  private connected = false;
  private connecting = false;
  private address = DEFAULT_ADDRESS;
  private username = DEFAULT_USERNAME;
  private mode: 'offline' | 'microsoft' = 'offline';
  private transport: 'simulation' | 'live-mineflayer' | 'live-mc26' = 'simulation';
  private serverVersion = 'Paper 26.3 · protocol 777';
  private motd = 'A Minecraft Server';
  private connectedAt: number | null = null;
  private latencyMs: number | null = null;
  private messagesCount = 0;
  private ticks = 0;
  private tps = 20.0;
  private nextId = 1;

  private liveBot: Bot | null = null;
  private mc26Bot: Mc26Client | null = null;
  private health = 20;
  private hunger = 20;
  private armor = 0;
  private xpLevel = 0;
  private kills = 0;
  private deaths = 0;

  private position: BotPosition = {
    x: 0.5,
    y: terrainHeight(0, 0) + 1,
    z: 0.5,
    yaw: 0,
    pitch: 0,
  };

  private gotoTarget: { x: number; y: number; z: number } | null = null;
  private followTarget: string | null = null;

  private rules: BotRules = {
    prefix: '!',
    echoChat: true,
    ignoreSelf: true,
    autoReply: false,
    autoReconnect: true,
    autoRespawn: true,
    rateLimit: 5,
  };

  private chatLog: ChatEntry[] = [];
  private events: EventEntry[] = [];
  private players: PlayerEntry[] = [
    {
      name: 'Steve',
      uuid: '8667ba71-b85a-4004-af54-457a9734eed7',
      ping: 28,
      gamemode: 'Survival',
      state: 'Online',
      x: 10.5,
      y: 64,
      z: -4.5,
      health: 20,
    },
    {
      name: 'Alex',
      uuid: 'ec561538-f3fd-461d-aff5-086b22154bce',
      ping: 42,
      gamemode: 'Survival',
      state: 'Online',
      x: -7.5,
      y: 64,
      z: 6.5,
      health: 18,
    },
  ];

  private lastSnapshotUpdated = Math.floor(Date.now() / 1000);
  private cachedSnapshot: WorldSnapshot | null = null;
  private tickTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.logEvent('info', 'core', `Initialized Node.js bot core (target ${this.address}, account ${this.username})`);
    this.rebuildSnapshot();
  }

  public startLoop() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.onGameTick(), 50);
  }

  private onGameTick() {
    this.ticks += 1;

    if (this.liveBot && this.liveBot.entity) {
      const p = this.liveBot.entity.position;
      this.position = {
        x: Number(p.x.toFixed(2)),
        y: Number(p.y.toFixed(2)),
        z: Number(p.z.toFixed(2)),
        yaw: Number((((-this.liveBot.entity.yaw * 180) / Math.PI) % 360).toFixed(1)),
        pitch: Number((((-this.liveBot.entity.pitch * 180) / Math.PI) % 360).toFixed(1)),
      };
      this.health = Math.round(this.liveBot.health ?? 20);
      this.hunger = Math.round(this.liveBot.food ?? 20);
      this.xpLevel = this.liveBot.experience?.level ?? 0;
    } else if (this.connected) {
      const target = this.followTarget
        ? this.players.find((p) => p.name.toLowerCase() === this.followTarget?.toLowerCase())
        : this.gotoTarget;

      if (target) {
        const dx = target.x - this.position.x;
        const dz = target.z - this.position.z;
        const dist = Math.hypot(dx, dz);
        const stopDist = this.followTarget ? 2.5 : 0.35;
        if (dist > stopDist) {
          const speed = 0.215;
          const nx = this.position.x + (dx / dist) * Math.min(speed, dist);
          const nz = this.position.z + (dz / dist) * Math.min(speed, dist);
          this.position.x = Number(nx.toFixed(2));
          this.position.z = Number(nz.toFixed(2));
          this.position.y = terrainHeight(Math.floor(this.position.x), Math.floor(this.position.z)) + 1;
          this.position.yaw = Number(((Math.atan2(-dx, -dz) * 180) / Math.PI).toFixed(1));
        } else if (this.gotoTarget) {
          this.addBotChat(`arrived at ${Math.round(this.gotoTarget.x)}, ${Math.round(this.gotoTarget.y)}, ${Math.round(this.gotoTarget.z)}`);
          this.gotoTarget = null;
        }
      }
    }

    if (this.ticks % 40 === 0) {
      this.rebuildSnapshot();
    }
  }

  private rebuildSnapshot() {
    const botY = Math.floor(this.position.y);
    const yMin = Math.max(MIN_Y, botY - BELOW_BOT);
    const yMax = Math.min(MAX_Y, botY + ABOVE_BOT);
    const centerChunkX = Math.floor(Math.floor(this.position.x) / 16);
    const centerChunkZ = Math.floor(Math.floor(this.position.z) / 16);

    const palette: string[] = ['minecraft:air'];
    const paletteMap = new Map<string, number>([['minecraft:air', 0]]);

    const indexFor = (name: string): number => {
      const existing = paletteMap.get(name);
      if (existing !== undefined) return existing;
      if (palette.length >= MAX_PALETTE) return MAX_PALETTE - 1;
      const idx = palette.length;
      palette.push(name);
      paletteMap.set(name, idx);
      return idx;
    };

    const useMineflayerWorld = Boolean(this.liveBot && this.liveBot.world);
    const useMc26World = Boolean(this.mc26Bot && this.transport === 'live-mc26' && this.mc26Bot.hasChunks());
    const chunks: WorldChunk[] = [];
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz++) {
      for (let dx = -CHUNK_RADIUS; dx <= CHUNK_RADIUS; dx++) {
        const cx = centerChunkX + dx;
        const cz = centerChunkZ + dz;
        const layers: WorldChunkLayer[] = [];

        for (let y = yMin; y <= yMax; y++) {
          let data = '';
          let hasBlocks = false;
          for (let lz = 0; lz < 16; lz++) {
            for (let lx = 0; lx < 16; lx++) {
              const wx = cx * 16 + lx;
              const wz = cz * 16 + lz;
              let bName = 'minecraft:air';
              if (useMc26World && this.mc26Bot) {
                bName = this.mc26Bot.getBlockName(wx, y, wz) ?? blockAt(wx, y, wz);
              } else if (useMineflayerWorld && this.liveBot) {
                const block = this.liveBot.world.getBlock({ x: wx, y, z: wz } as never);
                bName = block?.name ? (block.name.includes(':') ? block.name : `minecraft:${block.name}`) : 'minecraft:air';
              } else {
                bName = blockAt(wx, y, wz);
              }
              const idx = indexFor(bName);
              if (idx !== 0) hasBlocks = true;
              data += encodeIndex(idx);
            }
          }
          if (hasBlocks) {
            layers.push({ y, blocks: data });
          }
        }
        chunks.push({ x: cx, z: cz, layers });
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    this.lastSnapshotUpdated = nowSec > this.lastSnapshotUpdated ? nowSec : this.lastSnapshotUpdated + 1;

    this.cachedSnapshot = {
      updated: this.lastSnapshotUpdated,
      status: this.connected ? 'online' : 'offline',
      world: 'minecraft:overworld',
      bot: {
        ...this.position,
        name: this.username,
        health: this.health,
        food: this.hunger,
      },
      min_y: MIN_Y,
      y_min: yMin,
      y_max: yMax,
      chunk_count: chunks.length,
      palette,
      chunks,
    };
  }

  private addChat(sender: string, message: string, kind: ChatEntry['kind']) {
    this.messagesCount += 1;
    this.chatLog.push({
      id: this.nextId++,
      time: nowTime(),
      sender,
      message,
      kind,
    });
    if (this.chatLog.length > 200) this.chatLog.shift();
  }

  private addBotChat(message: string) {
    if (this.mc26Bot && this.transport === 'live-mc26') {
      try {
        this.mc26Bot.chat(message);
      } catch (err) {
        this.logEvent('error', 'chat', `Failed to send chat: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (this.liveBot && this.transport === 'live-mineflayer') {
      try {
        this.liveBot.chat(message);
      } catch (err) {
        this.logEvent('error', 'chat', `Failed to send chat: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.addChat(this.username, message, 'bot');
    this.logEvent('info', 'chat', `${this.username}: ${message}`);
  }

  private logEvent(level: EventEntry['level'], source: string, message: string) {
    this.events.push({
      id: this.nextId++,
      time: nowTime(),
      level,
      source,
      message,
    });
    if (this.events.length > 250) this.events.shift();
  }

  private parseAddress(addr: string): { host: string; port: number } {
    const trimmed = addr.trim();
    const parts = trimmed.split(':');
    const host = parts[0] || 'stem.acore.qzz.io';
    const port = parts[1] ? Number.parseInt(parts[1], 10) || 25565 : 25565;
    return { host, port };
  }

  private teardownLiveBot() {
    if (this.mc26Bot) {
      try {
        this.mc26Bot.removeAllListeners();
        this.mc26Bot.quit();
      } catch {
        // ignore cleanup error
      }
      this.mc26Bot = null;
    }
    if (this.liveBot) {
      try {
        this.liveBot.removeAllListeners();
        this.liveBot.quit('Disconnecting');
      } catch {
        // ignore cleanup error
      }
      this.liveBot = null;
    }
  }

  private connectLiveMc26(host: string, port: number): Promise<{ joined: boolean; error?: string }> {
    return new Promise((resolve) => {
      this.teardownLiveBot();
      let settled = false;

      const finish = (joined: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        resolve({ joined, error });
      };

      const client = new Mc26Client(host, port, this.username);
      const timeout = setTimeout(() => {
        if (!settled) {
          this.teardownLiveBot();
          finish(false, 'MC 26.3 login timed out');
        }
      }, 10000);

      client.once('spawn', () => {
        clearTimeout(timeout);
        this.mc26Bot = client;
        this.transport = 'live-mc26';
        this.connected = true;
        this.connectedAt = Date.now();
        this.position = {
          x: Number(client.x.toFixed(2)),
          y: Number(client.y.toFixed(2)),
          z: Number(client.z.toFixed(2)),
          yaw: Number(client.yaw.toFixed(1)),
          pitch: Number(client.pitch.toFixed(1)),
        };
        this.logEvent('info', 'network', `Joined ${host}:${port} live (MC 26.3 / protocol 777) as ${this.username}`);
        this.addChat('System', `Joined ${host}:${port} live as ${this.username}`, 'system');
        this.addBotChat('online. try !help');
        this.rebuildSnapshot();
        finish(true);
      });

      client.on('position', (pos: { x: number; y: number; z: number; yaw: number; pitch: number }) => {
        this.position = {
          x: Number(pos.x.toFixed(2)),
          y: Number(pos.y.toFixed(2)),
          z: Number(pos.z.toFixed(2)),
          yaw: Number(pos.yaw.toFixed(1)),
          pitch: Number(pos.pitch.toFixed(1)),
        };
      });

      let chunkRebuildTimer: NodeJS.Timeout | null = null;
      client.on('chunksUpdated', () => {
        if (chunkRebuildTimer) return;
        chunkRebuildTimer = setTimeout(() => {
          chunkRebuildTimer = null;
          if (this.mc26Bot === client) this.rebuildSnapshot();
        }, 120);
      });

      client.on('health', ({ health, food }: { health: number; food: number }) => {
        const nextHealth = Math.max(0, Math.round(health));
        const nextFood = Math.max(0, Math.round(food));
        const changed = nextHealth !== this.health || nextFood !== this.hunger;
        this.health = nextHealth;
        this.hunger = nextFood;
        if (changed) this.rebuildSnapshot();
        if (health <= 0 && this.rules.autoRespawn) {
          this.deaths += 1;
          this.logEvent('warn', 'bot', 'Bot died — respawning');
          client.respawn();
          this.addBotChat('respawning...');
        }
      });

      client.on('chat', (sender: string, message: string) => {
        if (sender === this.username) return;
        this.handleIncomingChat(sender, message);
      });

      client.on('systemChat', (text: string) => {
        if (!text.includes(this.username)) {
          this.addChat('Server', text, 'system');
        }
      });

      client.on('kicked', (reason: string) => {
        clearTimeout(timeout);
        this.logEvent('warn', 'network', `Kicked from ${host}:${port}: ${reason}`);
        this.addChat('System', `Kicked: ${reason}`, 'system');
        if (!settled) {
          this.teardownLiveBot();
          finish(false, `Kicked: ${reason}`);
        } else {
          this.mc26Bot = null;
          this.transport = 'simulation';
        }
      });

      client.on('error', (err: Error) => {
        clearTimeout(timeout);
        this.logEvent('error', 'network', `MC 26.3 client error: ${err.message}`);
        if (!settled) {
          this.teardownLiveBot();
          finish(false, err.message);
        }
      });

      client.on('end', (reason: string) => {
        clearTimeout(timeout);
        this.logEvent('warn', 'network', `Disconnected from ${host}:${port}: ${reason}`);
        if (!settled) {
          this.teardownLiveBot();
          finish(false, reason);
        } else if (this.mc26Bot === client) {
          this.mc26Bot = null;
          this.transport = 'simulation';
        }
      });

      client.connect();
    });
  }

  private connectLiveMineflayer(host: string, port: number): Promise<{ joined: boolean; error?: string }> {
    return new Promise((resolve) => {
      this.teardownLiveBot();
      let settled = false;

      const finish = (joined: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        resolve({ joined, error });
      };

      let bot: Bot;
      try {
        bot = mineflayer.createBot({
          host,
          port,
          username: this.username,
          auth: this.mode === 'microsoft' ? 'microsoft' : 'offline',
          version: false as unknown as string,
          hideErrors: false,
        });
      } catch (err) {
        finish(false, err instanceof Error ? err.message : String(err));
        return;
      }

      const timeout = setTimeout(() => {
        if (!settled) {
          this.teardownLiveBot();
          finish(false, 'Login timed out (server may require MC 26.3 protocol 777)');
        }
      }, 8000);

      bot.once('spawn', () => {
        clearTimeout(timeout);
        this.liveBot = bot;
        this.transport = 'live-mineflayer';
        this.connected = true;
        this.connectedAt = Date.now();
        this.logEvent('info', 'network', `Joined ${host}:${port} live as ${this.username}`);
        this.addChat('System', `Joined ${host}:${port} live as ${this.username}`, 'system');
        this.addBotChat('online. try !help');
        this.rebuildSnapshot();
        finish(true);
      });

      bot.on('chat', (sender, message) => {
        if (sender === bot.username) return;
        this.handleIncomingChat(sender, message);
      });

      bot.on('death', () => {
        this.deaths += 1;
        this.logEvent('warn', 'bot', 'Bot died — respawning');
        this.addBotChat('respawning...');
      });

      bot.on('kicked', (reason) => {
        clearTimeout(timeout);
        const msg = typeof reason === 'string' ? reason : JSON.stringify(reason);
        this.logEvent('warn', 'network', `Kicked from ${host}:${port}: ${msg}`);
        this.addChat('System', `Kicked: ${msg}`, 'system');
        if (!settled) {
          this.teardownLiveBot();
          finish(false, `Kicked: ${msg}`);
        } else {
          this.transport = 'simulation';
          this.liveBot = null;
        }
      });

      bot.on('error', (err) => {
        clearTimeout(timeout);
        this.logEvent('error', 'network', `Minecraft client error: ${err.message}`);
        if (!settled) {
          this.teardownLiveBot();
          finish(false, err.message);
        }
      });

      bot.on('end', (reason) => {
        clearTimeout(timeout);
        this.logEvent('warn', 'network', `Disconnected from ${host}:${port}: ${reason || 'connection closed'}`);
        if (!settled) {
          this.teardownLiveBot();
          finish(false, reason || 'Connection ended');
        } else if (this.liveBot === bot) {
          this.liveBot = null;
          this.transport = 'simulation';
        }
      });
    });
  }

  public async connect(address?: string, username?: string) {
    if (address && address.trim()) this.address = address.trim();
    if (username && username.trim()) {
      const cleanUser = username.trim();
      if (cleanUser.length < 1 || cleanUser.length > 16) {
        throw new Error('username must be 1-16 characters');
      }
      this.username = cleanUser;
    }

    this.connecting = true;
    const { host, port } = this.parseAddress(this.address);
    this.logEvent('action', 'network', `Pinging ${host}:${port} as ${this.username} (${this.mode})...`);

    const probe = await probeMinecraftTcp(host, port);
    if (probe.version) this.serverVersion = probe.version;
    if (probe.motd) this.motd = probe.motd;
    this.latencyMs = probe.latencyMs;

    if (probe.tcpConnected && probe.serverOnline) {
      this.logEvent('info', 'network', `Server online (${probe.version}, ${probe.latencyMs} ms). Attempting live join...`);
      const live =
        probe.protocol && probe.protocol >= 775
          ? await this.connectLiveMc26(host, port)
          : await this.connectLiveMineflayer(host, port);
      this.connecting = false;
      if (live.joined) {
        return this.getState();
      }
      this.transport = 'simulation';
      this.connected = true;
      this.connectedAt = Date.now();
      this.logEvent('warn', 'network', `Live join failed (${live.error}); running local world simulation`);
      this.addChat('System', `Could not complete live login to ${host}:${port} (${live.error}). Local simulation active.`, 'system');
      this.addBotChat('online. try !help');
      this.rebuildSnapshot();
      return this.getState();
    }

    this.connecting = false;
    this.transport = 'simulation';
    this.connected = true;
    this.connectedAt = Date.now();
    const reason = probe.reason || `Cannot reach ${host}:${port}`;
    this.logEvent('warn', 'network', `${host}:${port} is not online (${reason}); running local simulation`);
    this.addChat('System', `${host}:${port} returned: "${reason}". Wake/start the server in Acore Hosting, then click Reconnect. Running local simulation meanwhile.`, 'system');
    this.addBotChat('online. try !help');
    this.rebuildSnapshot();
    return this.getState();
  }

  public disconnect() {
    this.teardownLiveBot();
    if (!this.connected) return this.getState();
    this.connected = false;
    this.transport = 'simulation';
    this.connectedAt = null;
    this.gotoTarget = null;
    this.followTarget = null;
    this.latencyMs = null;
    this.addChat('System', `${this.username} disconnected`, 'system');
    this.logEvent('warn', 'network', 'Disconnected from server');
    this.rebuildSnapshot();
    return this.getState();
  }

  public async reconnect() {
    this.disconnect();
    return this.connect();
  }

  public async ping() {
    const { host, port } = this.parseAddress(this.address);
    const probe = await probeMinecraftTcp(host, port);
    if (probe.version) this.serverVersion = probe.version;
    if (probe.motd) this.motd = probe.motd;
    this.latencyMs = probe.latencyMs;

    if (probe.tcpConnected && probe.serverOnline) {
      this.logEvent('info', 'ping', `Ping ${host}:${port} → ${probe.latencyMs} ms (${probe.version})`);
      return { ok: true, serverOnline: true, latencyMs: probe.latencyMs, mode: 'tcp', note: probe.motd };
    }
    this.logEvent('warn', 'ping', `Ping ${host}:${port}: ${probe.reason || 'offline'} (${probe.latencyMs ?? '—'} ms)`);
    return {
      ok: false,
      serverOnline: false,
      latencyMs: probe.latencyMs,
      mode: 'server-offline',
      note: probe.reason || 'Server offline',
    };
  }

  public handleIncomingChat(sender: string, rawMessage: string) {
    const message = rawMessage.trim();
    if (!message) return this.getState();

    const isSelf = sender === this.username;
    this.addChat(sender, message, message.startsWith(this.rules.prefix) ? 'command' : 'player');

    if (isSelf && this.rules.ignoreSelf) {
      return this.getState();
    }

    if (!this.connected) {
      this.logEvent('warn', 'chat', 'Ignored command because bot is disconnected');
      return this.getState();
    }

    const prefix = this.rules.prefix || '!';
    if (message.startsWith(prefix + 'echo ')) {
      const text = message.slice((prefix + 'echo ').length);
      this.addBotChat(text);
    } else if (message === prefix + 'ping') {
      this.addBotChat('pong');
    } else if (message === prefix + 'help') {
      this.addBotChat('commands: !ping, !echo <text>, !help, !goto <x> <y> <z>, !follow <name>, !stop (other chat is echoed)');
    } else if (message.startsWith(prefix + 'goto ')) {
      const coords = message
        .slice((prefix + 'goto ').length)
        .trim()
        .split(/\s+/)
        .map(Number);
      if (coords.length >= 2 && coords.every((n) => Number.isFinite(n))) {
        const tx = coords[0];
        const tz = coords.length >= 3 ? coords[2] : coords[1];
        const ty = coords.length >= 3 ? coords[1] : terrainHeight(Math.floor(tx), Math.floor(tz)) + 1;
        this.followTarget = null;
        this.gotoTarget = { x: tx, y: ty, z: tz };
        this.addBotChat(`pathing to ${tx}, ${ty}, ${tz}`);
        this.logEvent('action', 'pathfinder', `Pathing to (${tx}, ${ty}, ${tz})`);
      } else {
        this.addBotChat('usage: !goto <x> <y> <z>');
      }
    } else if (message.startsWith(prefix + 'follow ')) {
      const target = message.slice((prefix + 'follow ').length).trim();
      if (target) {
        this.gotoTarget = null;
        this.followTarget = target;
        this.addBotChat(`following ${target}`);
        this.logEvent('action', 'pathfinder', `Following player ${target}`);
      }
    } else if (message === prefix + 'stop') {
      this.gotoTarget = null;
      this.followTarget = null;
      this.addBotChat('stopped pathing');
    } else if (message.startsWith(prefix + 'say ')) {
      this.addBotChat(message.slice((prefix + 'say ').length));
    } else if (this.rules.echoChat) {
      this.addBotChat(message);
    }

    return this.getState();
  }

  public performAction(action: string, payload?: Record<string, unknown>) {
    switch (action) {
      case 'spawn':
        if (!this.connected) {
          return this.connect();
        }
        this.position = {
          x: 0.5,
          y: terrainHeight(0, 0) + 1,
          z: 0.5,
          yaw: 0,
          pitch: 0,
        };
        this.addBotChat('online. try !help');
        this.logEvent('action', 'bot', 'Forced spawn at world origin');
        this.rebuildSnapshot();
        break;

      case 'respawn':
        this.health = 20;
        this.hunger = 20;
        this.deaths += 1;
        this.position = {
          x: 0.5,
          y: terrainHeight(0, 0) + 1,
          z: 0.5,
          yaw: 0,
          pitch: 0,
        };
        if (this.connected) this.addBotChat('respawning...');
        this.logEvent('action', 'bot', 'Respawned at spawn coordinates');
        this.rebuildSnapshot();
        break;

      case 'jump':
        if (this.liveBot && this.transport === 'live-mineflayer') {
          this.liveBot.setControlState('jump', true);
          setTimeout(() => this.liveBot?.setControlState('jump', false), 250);
        } else {
          this.position.y = Number((this.position.y + 1.25).toFixed(2));
          this.rebuildSnapshot();
          setTimeout(() => {
            this.position.y = terrainHeight(Math.floor(this.position.x), Math.floor(this.position.z)) + 1;
            this.rebuildSnapshot();
          }, 350);
        }
        this.logEvent('action', 'movement', 'Bot jumped');
        break;

      case 'look':
        this.position.yaw = Number((((this.position.yaw + 45) % 360) + 360) % 360);
        if (this.liveBot && this.transport === 'live-mineflayer') {
          void this.liveBot.look((this.position.yaw * Math.PI) / 180, 0);
        }
        this.logEvent('action', 'movement', `Rotated yaw to ${this.position.yaw}°`);
        this.rebuildSnapshot();
        break;

      case 'chat-test':
        if (this.connected) {
          this.handleIncomingChat('Operator', '!ping');
        } else {
          this.addChat('System', 'Connect the bot first to send test chat', 'system');
        }
        break;

      case 'stop-path':
      case 'panic':
        this.gotoTarget = null;
        this.followTarget = null;
        if (this.liveBot) this.liveBot.clearControlStates();
        this.logEvent('warn', 'bot', action === 'panic' ? 'Panic stop triggered — cleared all movement & goals' : 'Pathfinding stopped');
        break;

      case 'move': {
        const dx = Number(payload?.dx ?? 0);
        const dz = Number(payload?.dz ?? 0);
        const dyaw = Number(payload?.dyaw ?? 0);
        this.gotoTarget = null;
        this.followTarget = null;
        this.position.x = Number((this.position.x + dx).toFixed(2));
        this.position.z = Number((this.position.z + dz).toFixed(2));
        if (this.mc26Bot && this.transport === 'live-mc26') {
          if (dyaw !== 0) {
            this.position.yaw = Number((((this.position.yaw + dyaw) % 360) + 360) % 360);
          } else if (dx !== 0 || dz !== 0) {
            this.position.yaw = Number(((Math.atan2(-dx, -dz) * 180) / Math.PI).toFixed(1));
          }
          this.mc26Bot.moveTo(this.position.x, this.position.y, this.position.z, this.position.yaw, this.position.pitch);
        } else {
          this.position.y = terrainHeight(Math.floor(this.position.x), Math.floor(this.position.z)) + 1;
          if (dyaw !== 0) {
            this.position.yaw = Number((((this.position.yaw + dyaw) % 360) + 360) % 360);
          } else if (dx !== 0 || dz !== 0) {
            this.position.yaw = Number(((Math.atan2(-dx, -dz) * 180) / Math.PI).toFixed(1));
          }
        }
        this.logEvent('action', 'movement', `Moved to (${this.position.x}, ${this.position.y}, ${this.position.z})`);
        this.rebuildSnapshot();
        break;
      }

      case 'goto': {
        const x = Number(payload?.x ?? 0);
        const z = Number(payload?.z ?? 0);
        const y = Number(payload?.y ?? terrainHeight(Math.floor(x), Math.floor(z)) + 1);
        this.followTarget = null;
        this.gotoTarget = { x, y, z };
        this.logEvent('action', 'pathfinder', `Navigating to (${x}, ${y}, ${z})`);
        break;
      }

      case 'follow': {
        const target = String(payload?.player ?? 'Steve');
        this.gotoTarget = null;
        this.followTarget = target;
        this.logEvent('action', 'pathfinder', `Following ${target}`);
        break;
      }

      default:
        this.logEvent('info', 'ui', `Action triggered: ${action}`);
        break;
    }
    return this.getState();
  }

  public updateSettings(patch: Partial<{ address: string; username: string; mode: 'offline' | 'microsoft'; rules: Partial<BotRules> }>) {
    if (patch.address) this.address = patch.address.trim();
    if (patch.username) this.username = patch.username.trim().slice(0, 16) || this.username;
    if (patch.mode) this.mode = patch.mode;
    if (patch.rules) {
      this.rules = { ...this.rules, ...patch.rules };
    }
    this.logEvent('info', 'settings', 'Updated bot configuration');
    return this.getState();
  }

  public getWorldSnapshot(): WorldSnapshot {
    if (!this.cachedSnapshot) this.rebuildSnapshot();
    return this.cachedSnapshot!;
  }

  public getState() {
    const uptimeSeconds = this.connected && this.connectedAt ? Math.floor((Date.now() - this.connectedAt) / 1000) : 0;
    const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const livePlayers: PlayerEntry[] =
      this.mc26Bot && this.transport === 'live-mc26'
        ? Array.from(this.mc26Bot.players.values()).map((p) => ({
            name: p.name,
            uuid: p.uuid,
            ping: p.ping,
            gamemode: p.gamemode,
            state: 'Online',
            x: p.name === this.username ? this.position.x : 0,
            y: p.name === this.username ? this.position.y : 64,
            z: p.name === this.username ? this.position.z : 0,
            health: 20,
          }))
        : this.liveBot && this.transport === 'live-mineflayer'
          ? Object.values(this.liveBot.players).map((p) => ({
              name: p.username,
              uuid: p.uuid || '',
              ping: p.ping ?? 0,
              gamemode: String(p.gamemode ?? 'Survival'),
              state: 'Online',
              x: p.entity?.position?.x ?? 0,
              y: p.entity?.position?.y ?? 64,
              z: p.entity?.position?.z ?? 0,
              health: 20,
            }))
          : [
              ...this.players,
              {
                name: this.username,
                uuid: '00000000-0000-3000-8000-000000000001',
                ping: this.latencyMs ?? 0,
                gamemode: 'Survival',
                state: this.connected ? 'Online' : 'Idle',
                x: this.position.x,
                y: this.position.y,
                z: this.position.z,
                health: this.health,
              },
            ];

    return {
      connected: this.connected,
      connecting: this.connecting,
      address: this.address,
      username: this.username,
      mode: this.mode,
      transport: this.transport,
      version: this.serverVersion,
      motd: this.motd,
      uptimeSeconds,
      messagesCount: this.messagesCount,
      tps: this.connected ? this.tps : 0,
      ticks: this.ticks,
      memoryMb: rssMb,
      latencyMs: this.latencyMs,
      vitals: {
        health: this.health,
        hunger: this.hunger,
        armor: this.armor,
        xpLevel: this.xpLevel,
        kills: this.kills,
        deaths: this.deaths,
      },
      position: this.position,
      world: 'minecraft:overworld',
      biome: 'plains',
      gotoTarget: this.gotoTarget,
      followTarget: this.followTarget,
      rules: this.rules,
      chat: this.chatLog.slice(-60),
      events: this.events.slice(-60),
      players: livePlayers,
    };
  }
}
