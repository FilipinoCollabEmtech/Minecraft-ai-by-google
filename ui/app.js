const toast = document.getElementById('toast');
let toastTimer;

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

const viewMeta = {
  overview: ['Overview', 'Live bot telemetry, quick actions, vitals and activity feed.'],
  chat: ['Chat & Commands', 'Message relay, command console (!ping, !echo, !help) and chat rules.'],
  players: ['Players', 'Tab list, inspector and follow/goto controls.'],
  inventory: ['Inventory', 'Slots, equipment, containers and crafting templates.'],
  navigation: ['Movement & Navigation', 'Movement pad, pathfinding, coordinates and world state.'],
  viewer: ['3D World Viewer', 'Live 5×5 chunk Three.js renderer synced with the bot.'],
  automation: ['Automation', 'Task toggles, schedules, triggers and a rule editor.'],
  combat: ['Combat & Survival', 'Vitals, combat log, death tracking and effects.'],
  events: ['Events & Logs', 'Event stream, metrics, error console and export.'],
  swarm: ['Swarm / Multi-bot', 'Fleet management and coordination templates.'],
  settings: ['Settings', 'Connection, behavior, appearance and advanced options.'],
  developer: ['Developer', 'Local API, scripting, plugins and webhook templates.'],
  help: ['Help & About', 'Quick start, command reference and shortcuts.'],
};

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === name));
  const meta = viewMeta[name] || ['Control Deck', 'Minecraft AI Control Deck.'];
  document.getElementById('view-title').textContent = meta[0];
  document.getElementById('view-subtitle').textContent = meta[1];
}

document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', () => showView(item.dataset.view));
});

document.querySelectorAll('.panel-head [data-action="collapse"]').forEach(btn => {
  btn.addEventListener('click', () => {
    const panel = btn.closest('.panel');
    panel.classList.toggle('collapsed');
    btn.textContent = panel.classList.contains('collapsed') ? '+' : '–';
  });
});

document.querySelectorAll('.switch').forEach(sw => {
  sw.addEventListener('click', () => sw.classList.toggle('on'));
});

let chatFilter = 'All';
let eventFilter = 'All';
let selectedPlayer = null;
let latestState = null;

document.querySelectorAll('.chip[data-action="filter"]').forEach(chip => {
  chip.addEventListener('click', () => {
    chip.parentElement.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    if (chip.closest('#view-chat')) {
      chatFilter = chip.textContent.trim();
      if (latestState) renderChat(latestState);
    } else if (chip.closest('#view-events')) {
      eventFilter = chip.textContent.trim();
      if (latestState) renderEvents(latestState);
    }
  });
});

document.querySelectorAll('.tab[data-action="tab"]').forEach(tab => {
  tab.addEventListener('click', () => {
    tab.parentElement.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
  });
});

document.querySelectorAll('[data-action="swatch"]').forEach(sw => {
  sw.addEventListener('click', () => {
    document.documentElement.style.setProperty('--accent', sw.style.getPropertyValue('--sw'));
  });
});

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
}
applyTheme(localStorage.getItem('cd-theme') || 'dark');

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  localStorage.setItem('cd-theme', next);
}

function addSlots(id, count, prefix) {
  const root = document.getElementById(id);
  if (!root) return;
  for (let i = 0; i < count; i++) {
    const slot = document.createElement('div');
    slot.className = 'slot';
    slot.dataset.action = 'slot';
    slot.title = `${prefix} ${i + 1} — empty`;
    root.appendChild(slot);
  }
}
addSlots('inventory-grid', 27, 'Slot');
addSlots('hotbar-grid', 9, 'Hotbar slot');
addSlots('container-grid', 27, 'Container slot');

const tasks = [
  ['Auto reconnect', true], ['Auto respawn', true], ['Auto eat', false],
  ['Anti-AFK movement', false], ['Echo normal chat', true], ['Auto-reply to mentions', false],
  ['Auto follow target', false], ['Auto mine', false], ['Chunk load alerts', false],
  ['Death notifications', true], ['Inventory snapshots', false], ['Command whitelist', false],
];
const taskList = document.getElementById('task-list');
tasks.forEach(([name, on]) => {
  const row = document.createElement('div');
  row.className = 'switch-row';
  const label = document.createElement('span');
  label.textContent = name;
  const sw = document.createElement('button');
  sw.className = 'switch' + (on ? ' on' : '');
  sw.dataset.action = 'toggle';
  sw.setAttribute('aria-label', `Toggle ${name}`);
  sw.addEventListener('click', () => sw.classList.toggle('on'));
  row.append(label, sw);
  taskList.appendChild(row);
});

const plugins = [
  ['Default client plugins', true], ['Bot plugins', true], ['Pathfinder', true],
  ['Container tracking', true], ['Auto respawn', true], ['Auto reconnect', true],
  ['Tick broadcast', true], ['Chat signing', true], ['Resource packs', true],
  ['Custom scripting', false], ['HTTP API bridge', true],
];
const pluginList = document.getElementById('plugin-list');
plugins.forEach(([name, on]) => {
  const row = document.createElement('div');
  row.className = 'switch-row';
  const label = document.createElement('span');
  label.textContent = name;
  const sw = document.createElement('button');
  sw.className = 'switch' + (on ? ' on' : '');
  sw.dataset.action = 'toggle';
  sw.setAttribute('aria-label', `Toggle ${name}`);
  sw.addEventListener('click', () => sw.classList.toggle('on'));
  row.append(label, sw);
  pluginList.appendChild(row);
});

function formatUptime(sec) {
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function renderChat(state) {
  const chatBox = document.querySelector('#view-chat .chat-log');
  if (!chatBox) return;
  const searchVal = (document.querySelector('#view-chat .search input')?.value || '').trim().toLowerCase();
  const entries = (state.chat || []).filter(entry => {
    if (chatFilter === 'System' && entry.kind !== 'system') return false;
    if (chatFilter === 'Commands' && entry.kind !== 'command') return false;
    if (chatFilter === 'Chat' && entry.kind !== 'player' && entry.kind !== 'bot') return false;
    if (searchVal && !`${entry.sender} ${entry.message}`.toLowerCase().includes(searchVal)) return false;
    return true;
  });

  if (entries.length === 0) {
    chatBox.innerHTML = '<div class="chat-line muted">No matching messages yet. Try typing !ping or !help below.</div>';
    return;
  }

  chatBox.innerHTML = entries
    .map(e => `<div class="chat-line"><span class="mono">[${escapeHtml(e.time)}]</span> <b>${escapeHtml(e.sender)}</b> ${escapeHtml(e.message)}</div>`)
    .join('');
  chatBox.scrollTop = chatBox.scrollHeight;

  const consoleBox = document.querySelector('#view-chat .console');
  if (consoleBox) {
    const cmds = (state.chat || []).filter(e => e.kind === 'command' || e.kind === 'bot').slice(-8);
    if (cmds.length > 0) {
      consoleBox.innerHTML = cmds
        .map(c => `<div class="console-out">${c.kind === 'command' ? '&gt;' : '←'} [${escapeHtml(c.sender)}] ${escapeHtml(c.message)}</div>`)
        .join('');
    }
  }
}

function renderEvents(state) {
  const filterMatch = (ev) => {
    if (eventFilter === 'All') return true;
    if (eventFilter === 'Info') return ev.level === 'info' || ev.level === 'action';
    if (eventFilter === 'Warn') return ev.level === 'warn';
    if (eventFilter === 'Error') return ev.level === 'error';
    if (eventFilter === 'Chat') return ev.source === 'chat';
    return true;
  };

  const overviewLogs = document.querySelector('#view-overview .log-list');
  if (overviewLogs) {
    const latest = (state.events || []).slice(-6).reverse();
    overviewLogs.innerHTML = latest
      .map(ev => `<div class="log-row"><time>${escapeHtml(ev.time)}</time><span class="log-level ${ev.level === 'warn' ? 'warn' : ev.level === 'error' ? 'error' : 'info'}">${escapeHtml(ev.level.toUpperCase())}</span><span>${escapeHtml(ev.message)}</span></div>`)
      .join('');
  }

  const eventsLogs = document.querySelector('#view-events .log-list');
  if (eventsLogs) {
    const filtered = (state.events || []).filter(filterMatch).slice(-40).reverse();
    eventsLogs.innerHTML = filtered
      .map(ev => `<div class="log-row"><time>${escapeHtml(ev.time)}</time><span class="log-level ${ev.level === 'warn' ? 'warn' : ev.level === 'error' ? 'error' : 'info'}">${escapeHtml(ev.level.toUpperCase())}</span><span>${escapeHtml(ev.message)}</span></div>`)
      .join('');
  }
}

function renderPlayers(state) {
  const tbody = document.querySelector('#view-players tbody');
  if (!tbody) return;
  const searchVal = (document.querySelector('#view-players .search input')?.value || '').trim().toLowerCase();
  const list = (state.players || []).filter(p => !searchVal || p.name.toLowerCase().includes(searchVal));

  tbody.innerHTML = list
    .map(p => `<tr><td class="mono">${escapeHtml(p.name)}</td><td>${p.ping ? p.ping + ' ms' : '—'}</td><td>${escapeHtml(p.gamemode)}</td><td><span class="tag ${p.state === 'Online' ? 'ok' : ''}">${escapeHtml(p.state)}</span></td><td><button class="link" data-action="inspect" data-player="${escapeHtml(p.name)}">Inspect</button></td></tr>`)
    .join('');

  if (selectedPlayer) {
    const p = (state.players || []).find(item => item.name === selectedPlayer);
    if (p) updatePlayerDetail(p, state.position);
  }
}

function updatePlayerDetail(player, botPos) {
  const card = document.querySelector('#view-players .player-card');
  if (!card) return;
  card.querySelector('strong').textContent = player.name;
  card.querySelector('small').textContent = `${player.gamemode} · ${player.state}`;
  const kvs = card.parentElement.querySelectorAll('.kv span.mono');
  if (kvs[0]) kvs[0].textContent = player.uuid;
  if (kvs[1]) kvs[1].textContent = `${player.x.toFixed(1)}, ${player.y.toFixed(1)}, ${player.z.toFixed(1)}`;
  if (kvs[2]) kvs[2].textContent = `${player.health} / 20`;
  if (kvs[3] && botPos) {
    const dist = Math.hypot(player.x - botPos.x, player.y - botPos.y, player.z - botPos.z);
    kvs[3].textContent = `${dist.toFixed(1)} blocks`;
  }
}

function renderState(state) {
  latestState = state;
  const isOnline = Boolean(state.connected);

  const isLive = state.transport === 'live-mineflayer' || state.transport === 'live-mc26';

  // Topbar & Sidebar
  const globalStatus = document.getElementById('global-status');
  if (globalStatus) {
    const dot = globalStatus.querySelector('.dot');
    const txt = globalStatus.querySelector('span:last-child');
    if (dot) dot.className = 'dot ' + (isOnline ? 'on' : 'off');
    if (txt) txt.textContent = isOnline ? (isLive ? 'Connected (Live)' : 'Local Sim (Server offline)') : 'Disconnected';
  }
  const serverPill = document.getElementById('server-pill');
  if (serverPill) serverPill.textContent = state.address;

  const sideFootDot = document.querySelector('.sidebar-foot .dot');
  const sideFootText = document.querySelector('.sidebar-foot .foot-line span');
  if (sideFootDot) sideFootDot.className = 'dot ' + (isOnline ? 'on' : 'off');
  if (sideFootText) sideFootText.textContent = `Bot core: ${isOnline ? 'online' : 'idle'}`;

  // Overview stat cards
  const statStrong = document.querySelectorAll('#view-overview .stat-card strong');
  if (statStrong[0]) statStrong[0].textContent = formatUptime(state.uptimeSeconds || 0);
  if (statStrong[1]) statStrong[1].textContent = String(state.messagesCount || 0);
  if (statStrong[2]) statStrong[2].textContent = `${state.tps || 0} /s`;
  if (statStrong[3]) statStrong[3].textContent = `${state.memoryMb || 0} MB`;

  // Connection panel
  const banner = document.querySelector('#view-overview .state-banner');
  if (banner) {
    const dot = banner.querySelector('.dot');
    const title = banner.querySelector('strong');
    const sub = banner.querySelector('span');
    if (dot) dot.className = 'dot ' + (isOnline ? 'on' : 'off');
    if (title) title.textContent = isOnline ? (isLive ? 'Connected Live' : 'Local Simulation Active') : 'Disconnected';
    if (sub) {
      sub.textContent = isOnline
        ? (isLive
            ? `Joined ${state.address} (${state.world}) as ${state.username}`
            : `${state.address}: ${state.motd || 'Offline'} — running local world`)
        : 'Not joined to a world';
    }
  }

  const connKvs = document.querySelectorAll('#view-overview .panel:first-child .kv span.mono');
  if (connKvs[0]) connKvs[0].textContent = state.address;
  if (connKvs[1]) connKvs[1].textContent = state.version;
  if (connKvs[2]) connKvs[2].textContent = `${state.username} · ${state.mode}`;
  if (connKvs[3]) connKvs[3].textContent = state.latencyMs != null ? `${state.latencyMs} ms` : '— ms';
  if (connKvs[4]) connKvs[4].textContent = state.motd;

  // Vitals
  const v = state.vitals || {};
  const meters = document.querySelectorAll('#view-overview .meter');
  if (meters[0]) {
    meters[0].querySelector('label span').textContent = `${v.health ?? 20} / 20`;
    meters[0].querySelector('.fill').style.width = `${((v.health ?? 20) / 20) * 100}%`;
  }
  if (meters[1]) {
    meters[1].querySelector('label span').textContent = `${v.hunger ?? 20} / 20`;
    meters[1].querySelector('.fill').style.width = `${((v.hunger ?? 20) / 20) * 100}%`;
  }
  if (meters[2]) {
    meters[2].querySelector('label span').textContent = `${v.armor ?? 0} / 20`;
    meters[2].querySelector('.fill').style.width = `${((v.armor ?? 0) / 20) * 100}%`;
  }
  if (meters[3]) {
    meters[3].querySelector('label span').textContent = String(v.xpLevel ?? 0);
  }

  // Position
  const pos = state.position || { x: 0, y: 64, z: 0, yaw: 0, pitch: 0 };
  const coordStrongs = document.querySelectorAll('#view-overview .coord-grid strong');
  if (coordStrongs[0]) coordStrongs[0].textContent = pos.x.toFixed(2);
  if (coordStrongs[1]) coordStrongs[1].textContent = pos.y.toFixed(2);
  if (coordStrongs[2]) coordStrongs[2].textContent = pos.z.toFixed(2);

  const posPanel = document.querySelectorAll('#view-overview .grid-3 .panel')[1];
  if (posPanel) {
    const posKvs = posPanel.querySelectorAll('.kv span.mono');
    if (posKvs[0]) posKvs[0].textContent = state.world || 'minecraft:overworld';
    if (posKvs[1]) posKvs[1].textContent = state.biome || 'plains';
    if (posKvs[2]) posKvs[2].textContent = `${pos.yaw.toFixed(1)} / ${pos.pitch.toFixed(1)}`;
    if (posKvs[3]) posKvs[3].textContent = String(isOnline);
  }

  // Navigation World State
  const navPanels = document.querySelectorAll('#view-navigation .grid-3 .panel');
  const worldStatePanel = navPanels[2];
  if (worldStatePanel) {
    const kvs = worldStatePanel.querySelectorAll('.kv span.mono');
    if (kvs[0]) kvs[0].textContent = state.world || 'minecraft:overworld';
    if (kvs[1]) kvs[1].textContent = 'overworld';
    if (kvs[2]) kvs[2].textContent = isOnline ? '25 (5×5)' : '0';
    if (kvs[3]) kvs[3].textContent = String(state.ticks || 0);
  }

  // Events metrics
  const evMetrics = document.querySelectorAll('#view-events .metric strong');
  if (evMetrics[0]) evMetrics[0].textContent = Number(state.tps || 0).toFixed(1);
  if (evMetrics[3]) evMetrics[3].textContent = state.latencyMs != null ? `${state.latencyMs} ms` : '— ms';

  renderChat(state);
  renderEvents(state);
  renderPlayers(state);
}

async function refreshState() {
  try {
    const res = await fetch('/api/state');
    if (!res.ok) return;
    const state = await res.json();
    renderState(state);
  } catch {
    // ignore transient poll errors
  }
}

async function sendChatInput(inputEl, defaultPrefix = '') {
  if (!inputEl) return;
  const raw = inputEl.value.trim();
  if (!raw) return;
  const message = defaultPrefix && !raw.startsWith('!') ? defaultPrefix + raw : raw;
  inputEl.value = '';
  const state = await apiPost('/api/chat', { sender: 'Operator', message });
  renderState(state);
}

document.querySelector('#view-chat .search input')?.addEventListener('input', () => {
  if (latestState) renderChat(latestState);
});
document.querySelector('#view-players .search input')?.addEventListener('input', () => {
  if (latestState) renderPlayers(latestState);
});

document.querySelectorAll('#view-chat .composer input').forEach(inp => {
  inp.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await sendChatInput(inp);
    }
  });
});

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (['collapse', 'toggle', 'filter', 'tab', 'swatch'].includes(action)) return;
  event.preventDefault();

  try {
    switch (action) {
      case 'theme':
        toggleTheme();
        break;
      case 'settings':
        showView('settings');
        break;
      case 'open-viewer':
        showView('viewer');
        break;
      case 'connect': {
        const state = await apiPost('/api/connect');
        renderState(state);
        const live = state.transport === 'live-mineflayer' || state.transport === 'live-mc26';
        notify(live ? `Joined ${state.address} as ${state.username}` : `${state.motd || 'Server offline'} — local sim active`);
        break;
      }
      case 'disconnect': {
        const state = await apiPost('/api/disconnect');
        renderState(state);
        notify('Disconnected from server');
        break;
      }
      case 'reconnect': {
        const state = await apiPost('/api/reconnect');
        renderState(state);
        const live = state.transport === 'live-mineflayer' || state.transport === 'live-mc26';
        notify(live ? `Rejoined ${state.address} as ${state.username}` : `${state.motd || 'Server offline'} — local sim active`);
        break;
      }
      case 'ping': {
        const res = await apiPost('/api/ping');
        if (res.state) renderState(res.state);
        notify(res.ok ? `Ping: ${res.latencyMs} ms (${res.mode})` : (res.note || 'Server unreachable'));
        break;
      }
      case 'spawn':
      case 'respawn':
      case 'jump':
      case 'look':
      case 'chat-test':
      case 'stop-path':
      case 'panic':
      case 'force-respawn': {
        const mapped = action === 'force-respawn' ? 'respawn' : action;
        const state = await apiPost('/api/action', { action: mapped });
        renderState(state);
        notify(`Executed: ${mapped}`);
        break;
      }
      case 'send-chat': {
        const inp = document.querySelector('#view-chat .panel:first-child .composer input');
        await sendChatInput(inp);
        break;
      }
      case 'run-command': {
        const inp = document.querySelector('#view-chat .stack .composer input');
        await sendChatInput(inp, '!');
        break;
      }
      case 'history': {
        const cmd = el.textContent.trim();
        const state = await apiPost('/api/chat', { sender: 'Operator', message: cmd });
        renderState(state);
        break;
      }
      case 'cmd-ping':
      case 'cmd-help':
      case 'cmd-stop': {
        const cmd = '!' + action.replace('cmd-', '');
        const state = await apiPost('/api/chat', { sender: 'Operator', message: cmd });
        renderState(state);
        break;
      }
      case 'cmd-echo': {
        const state = await apiPost('/api/chat', { sender: 'Operator', message: '!echo hello from Control Deck' });
        renderState(state);
        break;
      }
      case 'cmd-say': {
        const state = await apiPost('/api/chat', { sender: 'Operator', message: '!say JaxBot reporting in!' });
        renderState(state);
        break;
      }
      case 'cmd-goto': {
        const state = await apiPost('/api/chat', { sender: 'Operator', message: '!goto 6 64 4' });
        renderState(state);
        notify('Pathing to 6, 64, 4');
        break;
      }
      case 'cmd-follow': {
        const state = await apiPost('/api/chat', { sender: 'Operator', message: '!follow Steve' });
        renderState(state);
        break;
      }
      case 'move': {
        const dir = el.textContent.trim().toUpperCase();
        const deltas = { W: [0, -1], S: [0, 1], A: [-1, 0], D: [1, 0] };
        const [dx, dz] = deltas[dir] || [0, 0];
        const state = await apiPost('/api/action', { action: 'move', payload: { dx, dz } });
        renderState(state);
        break;
      }
      case 'teleport': {
        const inputs = document.querySelectorAll('#view-navigation .coord-inputs input');
        const x = Number(inputs[0]?.value || 0);
        const y = Number(inputs[1]?.value || 64);
        const z = Number(inputs[2]?.value || 0);
        const state = await apiPost('/api/action', { action: 'goto', payload: { x, y, z } });
        renderState(state);
        notify(`Moving to (${x}, ${y}, ${z})`);
        break;
      }
      case 'copy-coords': {
        if (!latestState?.position) break;
        const inputs = document.querySelectorAll('#view-navigation .coord-inputs input');
        if (inputs[0]) inputs[0].value = latestState.position.x.toFixed(1);
        if (inputs[1]) inputs[1].value = latestState.position.y.toFixed(1);
        if (inputs[2]) inputs[2].value = latestState.position.z.toFixed(1);
        notify('Copied current coordinates');
        break;
      }
      case 'start-path': {
        const goal = document.querySelector('#view-navigation input[aria-label="Path goal"]')?.value.trim() || '';
        const parts = goal.split(/[,\s]+/).map(Number);
        if (parts.length >= 2 && parts.every(Number.isFinite)) {
          const x = parts[0];
          const y = parts.length >= 3 ? parts[1] : 64;
          const z = parts.length >= 3 ? parts[2] : parts[1];
          const state = await apiPost('/api/action', { action: 'goto', payload: { x, y, z } });
          renderState(state);
          notify(`Pathfinding to ${x}, ${y}, ${z}`);
        } else if (goal) {
          const state = await apiPost('/api/action', { action: 'follow', payload: { player: goal } });
          renderState(state);
          notify(`Following ${goal}`);
        }
        break;
      }
      case 'inspect': {
        const pName = el.dataset.player || el.closest('tr')?.querySelector('td')?.textContent?.trim();
        const found = latestState?.players?.find(p => p.name === pName);
        if (found) {
          selectedPlayer = found.name;
          updatePlayerDetail(found, latestState.position);
          notify(`Inspecting ${found.name}`);
        }
        break;
      }
      case 'follow': {
        const target = selectedPlayer || 'Steve';
        const state = await apiPost('/api/action', { action: 'follow', payload: { player: target } });
        renderState(state);
        notify(`Following ${target}`);
        break;
      }
      case 'goto-player': {
        const target = latestState?.players?.find(p => p.name === selectedPlayer) || latestState?.players?.[0];
        if (target) {
          const state = await apiPost('/api/action', { action: 'goto', payload: { x: target.x, y: target.y, z: target.z } });
          renderState(state);
          notify(`Going to ${target.name}`);
        }
        break;
      }
      case 'save-settings': {
        const addr = document.querySelector('#view-settings input[aria-label="Address"]')?.value.trim() || 'stem.acore.qzz.io';
        const port = document.querySelector('#view-settings input[aria-label="Port"]')?.value.trim() || '25565';
        const username = document.querySelector('#view-settings input[aria-label="Username"]')?.value.trim() || 'JaxBot';
        const prefix = document.querySelector('#view-settings input[aria-label="Command prefix"]')?.value.trim() || '!';
        const state = await apiPost('/api/settings', {
          address: `${addr}:${port}`,
          username,
          rules: { prefix },
        });
        renderState(state);
        notify('Saved bot settings');
        break;
      }
      default: {
        const label = (el.textContent || action).trim().replace(/\s+/g, ' ').slice(0, 40) || action;
        notify(`“${label}” is a template control.`);
      }
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : 'Action failed');
  }
});

document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key.toLowerCase() === 'd') { event.preventDefault(); toggleTheme(); }
  if (event.ctrlKey && event.key.toLowerCase() === 'k') { event.preventDefault(); notify('Use !help in Chat & Commands for bot commands.'); }
  if (event.ctrlKey && event.key === ',') { event.preventDefault(); showView('settings'); }
  if (!event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'c' && document.getElementById('view-chat').classList.contains('active')) {
    if (!['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
      document.querySelector('#view-chat .composer input')?.focus();
    }
  }
});

function tick() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString();
}
tick();
setInterval(tick, 1000);

refreshState();
setInterval(refreshState, 1500);
