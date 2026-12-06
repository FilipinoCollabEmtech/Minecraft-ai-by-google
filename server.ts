import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MinecraftBotEngine } from './src/botEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const app = express();
app.use(express.json());

const bot = new MinecraftBotEngine();
bot.startLoop();

// Auto-connect on startup matching src/main.rs behavior
bot.connect().catch((err) => {
  console.error('initial bot connection failed:', err);
});

// Dynamic world_state.js endpoint consumed by viewer/viewer.js every 1.5s
app.get('/viewer/world_state.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const snapshot = bot.getWorldSnapshot();
  res.send(`window.WORLD_STATE = ${JSON.stringify(snapshot)};\n`);
});

// Ensure trailing slash on /viewer so relative asset paths resolve under /viewer/
app.use('/viewer', (req, res, next) => {
  if (req.originalUrl === '/viewer' || req.originalUrl.startsWith('/viewer?')) {
    return res.redirect(301, req.originalUrl.replace('/viewer', '/viewer/'));
  }
  return next();
});

// Serve the 3D World Viewer static assets
app.use('/viewer', express.static(path.join(__dirname, 'viewer')));

// Bot Control API
app.get('/api/state', (_req, res) => {
  res.json(bot.getState());
});

app.post('/api/connect', async (req, res) => {
  try {
    const { address, username } = req.body ?? {};
    const state = await bot.connect(address, username);
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Connect failed' });
  }
});

app.post('/api/disconnect', (_req, res) => {
  res.json(bot.disconnect());
});

app.post('/api/reconnect', async (_req, res) => {
  try {
    const state = await bot.reconnect();
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Reconnect failed' });
  }
});

app.post('/api/ping', async (_req, res) => {
  const result = await bot.ping();
  res.json({ ...result, state: bot.getState() });
});

app.post('/api/chat', (req, res) => {
  const sender = typeof req.body?.sender === 'string' && req.body.sender.trim() ? req.body.sender.trim() : 'Operator';
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  if (!message.trim()) {
    return res.status(400).json({ error: 'message is required' });
  }
  const state = bot.handleIncomingChat(sender, message);
  return res.json(state);
});

app.post('/api/action', async (req, res) => {
  const action = typeof req.body?.action === 'string' ? req.body.action : '';
  const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : undefined;
  const state = await bot.performAction(action, payload);
  res.json(state);
});

app.post('/api/settings', (req, res) => {
  const state = bot.updateSettings(req.body ?? {});
  res.json(state);
});

// Serve the Control Deck UI static files at root
app.use('/', express.static(path.join(__dirname, 'ui')));

app.listen(PORT, HOST, () => {
  console.log(`Minecraft AI Control Deck listening on http://${HOST}:${PORT}`);
  console.log(`3D World Viewer available at http://${HOST}:${PORT}/viewer/`);
});
