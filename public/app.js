const API_BASE = '';
const POLL_INTERVAL = 2000;
const HISTORY_POLL_INTERVAL = 3000;

let sessions = {};
let transactions = [];
let logCount = 0;

function el(id) { return document.getElementById(id); }

async function fetchAPI(path) {
  try {
    const r = await fetch(API_BASE + path);
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } catch (e) {
    return null;
  }
}

function updateUI(data) {
  if (!data || !data.sessions) {
    el('connStatus').textContent = 'Desconectado';
    el('connStatus').className = 'badge offline';
    return;
  }

  el('connStatus').textContent = 'Online';
  el('connStatus').className = 'badge online';

  // Apenas dispositivos Pagador (emulador) e Leitor (reader) ativos
  const visible = data.sessions.filter(s => s.type === 'emulator' || s.type === 'reader');

  el('clientCount').textContent = visible.length + ' cliente' + (visible.length !== 1 ? 's' : '');
  el('totalSessions').textContent = visible.length;

  const byId = {};
  data.sessions.forEach(s => { byId[s.sessionId] = s; });

  let cardCount = 0;
  visible.forEach(s => { if (s.cardPresence) cardCount++; });
  el('totalCards').textContent = cardCount;

  sessions = byId;
  renderSessionList();

  // Update paired count
  const pairedEls = document.querySelectorAll('.session-list li.paired');
  el('totalPaired').textContent = pairedEls.length;
}

function renderSessionList() {
  const list = el('sessionList');
  const ids = Object.keys(sessions);
  const deviceIds = ids.filter(id => {
    const t = sessions[id].type;
    return t === 'emulator' || t === 'reader';
  });

  if (deviceIds.length === 0) {
    list.innerHTML = '<li class="empty">Nenhum dispositivo ativo</li>';
    return;
  }

  const pagadorIds = deviceIds.filter(id => sessions[id].type === 'emulator');
  const readerIds = deviceIds.filter(id => sessions[id].type === 'reader');

  list.innerHTML = deviceIds.map(id => {
    const s = sessions[id];
    const isReader = s.type === 'reader';
    const typeLabel = isReader ? 'Leitor' : 'Pagador';
    const cardClass = s.cardPresence ? 'card-present' : '';

    // Nome do parceiro: usa o pareamento real ou, sem pareamento ainda,
    // o único dispositivo ativo do outro tipo (para mostrar o Leitor no Pagador)
    let partner = null;
    if (s.pairedTo) {
      const p = sessions[s.pairedTo];
      partner = p ? (p.displayName || p.sessionId) : s.pairedTo;
    } else if (isReader && pagadorIds.length === 1) {
      const p = sessions[pagadorIds[0]];
      partner = p ? (p.displayName || p.sessionId) : null;
    } else if (!isReader && readerIds.length === 1) {
      const p = sessions[readerIds[0]];
      partner = p ? (p.displayName || p.sessionId) : null;
    }

    const paired = partner ? 'paired' : '';

    return `<li class="${cardClass} ${paired}">
      <div class="sess-id">
        <span class="sess-name">${escapeHtml(s.displayName || id)}</span>
        ${partner ? `<span class="pair-icon" title="Pareado com ${escapeHtml(partner)}">&#128279;</span>` : ''}
      </div>
      <div class="sess-meta">
        <span class="tag ${s.type}">${typeLabel}</span>
        ${s.cardPresence ? '<span class="tag card-present">Cartão presente</span>' : ''}
        ${partner ? `<span class="tag paired">${isReader ? 'Pagador' : 'Leitor'}: ${escapeHtml(partner)}</span>` : ''}
      </div>
    </li>`;
  }).join('');
}

function addLog(type, msg) {
  const container = el('logContainer');
  const empty = container.querySelector('.log-empty');
  if (empty) empty.remove();

  const time = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.className = 'log-entry';
  entry.innerHTML = `<span class="log-time">[${time}]</span><span class="log-msg ${type}">${escapeHtml(msg)}</span>`;
  container.appendChild(entry);
  container.scrollTop = container.scrollHeight;
  logCount++;

  // Keep max 200 entries
  while (container.children.length > 200) {
    container.removeChild(container.firstChild);
  }
}

function escapeHtml(text) {
  // Escapa também aspas para ser seguro tanto em texto quanto em atributos (ex.: title="...")
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---- Transaction History ----

async function fetchHistory() {
  const data = await fetchAPI('/history');
  if (data && data.transactions) {
    transactions = data.transactions;
    renderHistory();
  }
}

function renderHistory() {
  const container = el('historyContainer');
  const empty = container.querySelector('.log-empty');
  
  el('txCount').textContent = transactions.length;

  if (transactions.length === 0) {
    if (!empty) {
      container.innerHTML = '<div class="log-empty">Nenhuma transação registrada.</div>';
    }
    return;
  }

  container.innerHTML = transactions.map(tx => {
    const time = tx.timeFormatted || tx.timestamp ? new Date(tx.timestamp).toLocaleTimeString('pt-BR') : '--';
    const date = tx.dateFormatted || tx.timestamp ? new Date(tx.timestamp).toLocaleDateString('pt-BR') : '';
    const typeClass = getTxTypeClass(tx.type);
    const typeIcon = getTxTypeIcon(tx.type);
    const valueDisplay = tx.value !== undefined ? formatValue(tx.value) : null;
    const cardInfo = tx.cardNumber ? maskCard(tx.cardNumber) : null;
    
    return `<div class="tx-entry">
      <div class="tx-icon ${typeClass}">${typeIcon}</div>
      <div class="tx-body">
        <div class="tx-header">
          <span class="tx-type ${typeClass}">${escapeHtml(tx.type || 'event')}</span>
          ${valueDisplay ? `<span class="tx-value">R$ ${valueDisplay}</span>` : ''}
          <span class="tx-id">#${escapeHtml(tx.id || '?')}</span>
        </div>
        <div class="tx-meta">
          ${tx.readerSession ? `<span class="tx-meta-item">Leitor: ${escapeHtml(tx.readerSession)}</span>` : ''}
          ${tx.pairedTo ? `<span class="tx-meta-item">Emulador: ${escapeHtml(tx.pairedTo)}</span>` : ''}
          ${cardInfo ? `<span class="tx-meta-item">Cartão: ${cardInfo}</span>` : ''}
          ${tx.apduPreview ? `<span class="tx-meta-item apdu-preview" title="${escapeHtml(tx.apduPreview)}">APDU: ${escapeHtml(tx.apduPreview.substring(0, 50))}${tx.apduPreview.length > 50 ? '...' : ''}</span>` : ''}
          ${tx.data ? `<span class="tx-meta-item">Dados: ${escapeHtml(typeof tx.data === 'string' ? tx.data.substring(0, 40) : JSON.stringify(tx.data).substring(0, 40))}</span>` : ''}
          ${tx.status ? `<span class="tx-meta-item status-${escapeHtml(tx.status)}">Status: ${escapeHtml(tx.status)}</span>` : ''}
        </div>
        <div class="tx-time">${date ? date + ' ' : ''}${time}</div>
      </div>
    </div>`;
  }).join('');
}

function getTxTypeClass(type) {
  const map = {
    'card_data': 'card',
    'apdu': 'apdu',
    'transaction': 'transaction',
    'connect': 'connect',
    'disconnect': 'disconnect',
    'card_presence': 'card'
  };
  return map[type] || 'info';
}

function getTxTypeIcon(type) {
  const map = {
    'card_data': '💳',
    'apdu': '🔌',
    'transaction': '💰',
    'connect': '🔗',
    'disconnect': '🔌',
    'card_presence': '📱'
  };
  return map[type] || '📋';
}

function formatValue(val) {
  const num = parseFloat(val);
  if (isNaN(num)) return val;
  return num.toFixed(2).replace('.', ',');
}

function maskCard(num) {
  const s = String(num).replace(/\D/g, '');
  if (s.length >= 8) {
    return s.substring(0, 4) + ' **** **** ' + s.substring(s.length - 4);
  }
  return '**** ' + s.substring(s.length - 4);
}

// ---- Uptime ----

function formatUptime(seconds) {
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

async function updateUptime() {
  const status = await fetchAPI('/status');
  if (status && typeof status.uptime === 'number') {
    el('uptime').textContent = formatUptime(status.uptime);
  }
}

// Poll server status
async function poll() {
  const data = await fetchAPI('/sessions');
  updateUI(data);
  updateUptime();
}

// WebSocket connection for real-time events
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}`;
  let ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    addLog('connect', 'Conectado ao servidor WebSocket');
    // Identify as UI
    ws.send(JSON.stringify({ type: 'identify', clientType: 'monitor' }));
  };

  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'session') {
        addLog('info', `Sessão atribuída: ${msg.sessionId}`);
      } else if (msg.type === 'session_set') {
        addLog('pair', `Sessão pareada: ${msg.sessionId}`);
      } else if (msg.type === 'disconnected') {
        addLog('disconnect', `Sessão desconectada: ${msg.sessionId}`);
      } else if (msg.type === 'card_presence') {
        addLog('card', `Cartão ${msg.present ? 'presente' : 'removido'} em ${msg.sessionId}`);
      } else if (msg.type === 'card_data') {
        addLog('card', `Dados de cartão recebidos de ${msg.from}`);
        // Refresh history when new card data arrives
        fetchHistory();
      } else if (msg.type === 'sessions') {
        // Handled by polling
      } else if (msg.type === 'error') {
        addLog('info', `Erro: ${msg.message}`);
      }
    } catch (e) {
      // ignore
    }
  };

  ws.onclose = () => {
    addLog('disconnect', 'Conexão WebSocket perdida, reconectando...');
    setTimeout(connectWS, 3000);
  };

  ws.onerror = () => { ws.close(); };
}

el('clearLog').addEventListener('click', () => {
  el('logContainer').innerHTML = '<div class="log-empty">Log limpo.</div>';
  logCount = 0;
});

// ---- Logo do App (Proteção) ----
(function initLogoManager() {
  const preview = el('logoPreview');
  const fileInput = el('logoFile');
  const choose = el('logoChoose');
  const save = el('logoSave');
  const restore = el('logoRestore');
  const status = el('logoStatus');
  let selected = null;

  const setStatus = (msg, cls) => {
    status.textContent = msg;
    status.className = 'logo-status' + (cls ? ' ' + cls : '');
  };

  choose.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) {
      setStatus('Imagem maior que 2MB — escolha outra.', 'err');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      selected = reader.result; // data URL
      preview.src = selected;
      save.disabled = false;
      setStatus(`"${f.name}" selecionada — clique em Enviar logo.`);
    };
    reader.readAsDataURL(f);
  });

  save.addEventListener('click', async () => {
    if (!selected) return;
    save.disabled = true;
    setStatus('Enviando...');
    try {
      const r = await fetch('/api/logo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: selected })
      });
      const j = await r.json();
      if (j.ok) {
        setStatus('Logo atualizado! Já aparece no app Proteção na próxima tela.', 'ok');
        preview.src = '/logo.png?v=' + Date.now(); // recarrega com cache-buster
      } else {
        setStatus('Erro: ' + (j.error || 'falha ao enviar'), 'err');
      }
    } catch (e) {
      setStatus('Falha de conexão com o servidor.', 'err');
    }
    save.disabled = false;
  });

  restore.addEventListener('click', async () => {
    restore.disabled = true;
    setStatus('Restaurando...');
    try {
      const r = await fetch('/api/logo/restore', { method: 'POST' });
      const j = await r.json();
      if (j.ok) {
        setStatus('Logo padrão restaurado.', 'ok');
        preview.src = '/logo.png?v=' + Date.now();
      } else {
        setStatus('Erro: ' + (j.error || 'falha ao restaurar'), 'err');
      }
    } catch (e) {
      setStatus('Falha de conexão com o servidor.', 'err');
    }
    restore.disabled = false;
  });
})();

// Init
(async function init() {
  addLog('info', 'Iniciando monitor...');
  const status = await fetchAPI('/status');
  if (status) {
    addLog('connect', `Servidor NFC Relay online — ${status.clients} cliente(s)`);
    if (typeof status.uptime === 'number') el('uptime').textContent = formatUptime(status.uptime);
  } else {
    addLog('disconnect', 'Servidor não respondeu na API HTTP');
  }
  poll();
  setInterval(poll, POLL_INTERVAL);
  fetchHistory();
  setInterval(fetchHistory, HISTORY_POLL_INTERVAL);
  connectWS();
})();
