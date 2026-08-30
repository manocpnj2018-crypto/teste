/*
 * Teste dedicado do FLUXO PIN ponta a ponta (v2.4)
 *
 * Reproduz o cenário real (decompilado com jadx):
 *  - Leitor (app Proteção) conecta e envia {"role":"IsoDep","cardPresent":false,"id":"Santa_..."}
 *  - Pagador (app Pagador) conecta e envia {"role":"HCE","id":"..."}
 *  - Pagador vê o Leitor na lista (alias amigável "Leitor|Modelo"), "clica" e
 *    envia o APDU de verificação de senha 80A8 (é esse comando que faz o
 *    app Leitor abrir a tela pin-4-digitos — lambda$processIsoDepTag$10)
 *  - Leitor recebe o 80A8, o usuário digita o PIN, e o app envia
 *    {"session":"Santa_...","type":"pin","cardPresent":false,"pin":"XXXX"}
 *  - O servidor deve encaminhar o PIN APENAS ao Pagador pareado (via
 *    requestsPending) e registrar card_data no monitor e no /history.
 *
 * Uso: node test-pin.js ws://localhost:3000
 */
const WebSocket = require('ws');
const http = require('http');
const https = require('https');
const url = process.argv[2] || 'ws://localhost:3000';

let failures = 0;
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) failures++;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function open(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.on('open', () => res(ws));
    ws.on('error', rej);
  });
}
function httpGet(path) {
  return new Promise((resolve) => {
    const apiUrl = url.replace(/^ws/, 'http') + path;
    const mod = apiUrl.startsWith('https') ? https : http;
    mod.get(apiUrl, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', () => resolve({ status: 0, body: '' }));
  });
}

async function run() {
  // ids ÚNICOS para não colidir com os aparelhos reais em produção
  const stamp = Date.now().toString(36);
  const readerSession = 'Santa_pin_' + stamp;
  const emuGen = 'pag' + stamp;

  // ---------- 1. MONITOR (dashboard) ----------
  const monitor = await open(url);
  const monitorEvents = [];
  monitor.on('message', (d) => {
    const m = JSON.parse(d.toString());
    monitorEvents.push(m);
  });
  await sleep(300);
  monitor.send(JSON.stringify({ type: 'identify', clientType: 'monitor' }));
  await sleep(300);

  // ---------- 2. LEITOR (Proteção) conecta ----------
  const reader = await open(url);
  let readerGotRequest = null;
  let readerGotPin = false;
  reader.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.direction === 'request') readerGotRequest = m;
    if (m.type === 'pin' || (m.pin !== undefined)) readerGotPin = true;
  });
  await sleep(300);
  reader.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: readerSession }));
  await sleep(500);

  // ---------- 3. PAGADOR (HCE) conecta ----------
  const emulator = await open(url);
  let emuDevices = null;
  let emuResponses = [];
  let emuPin = null;
  emulator.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emuDevices = m.isodep_devices;
    if (m.direction === 'response') emuResponses.push(m);
    if (m.type === 'pin' || (m.pin !== undefined)) emuPin = m;
  });
  await sleep(300);
  emulator.send(JSON.stringify({ role: 'HCE', id: emuGen }));
  await sleep(500);

  // Descobre o ALIAS EXATO do leitor de teste via /sessions (em produção há
  // outros aparelhos reais conectados — o alias do teste pode ser
  // "Leitor", "Leitor_2", "Leitor|Modelo" etc. dependendo do estado do servidor)
  const sess = await httpGet('/sessions');
  let alias = 'Leitor';
  try {
    const mine = JSON.parse(sess.body).sessions.find(s => s.type === 'reader' && s.sessionId === readerSession);
    if (mine && mine.alias) alias = mine.alias;
  } catch (_) { /* usa fallback */ }

  // o Pagador deve ver o Leitor do teste na lista (alias amigável, sem espaços)
  const device = emuDevices && emuDevices.find(d => d.session_id === alias);
  check('pagador vê o leitor do teste na lista de dispositivos', !!device, emuDevices ? JSON.stringify(emuDevices) : 'sem lista');
  check(`alias do leitor é amigável (${alias})`, !!device && !alias.includes(' ') && !alias.startsWith('Santa'), alias);

  // ---------- 4. CLIQUE no leitor (setSession(alias) como o APK faz) ----------
  emulator.send(JSON.stringify({ role: 'HCE', id: alias }));
  await sleep(400);

  // ---------- 5. APDU 80A8 (verificação de PIN) -> leitor ----------
  emulator.send(JSON.stringify({ session: alias, apdu: '80A800002B00', direction: 'request' }));
  await sleep(400);
  check('leitor recebeu o request APDU 80A8 do pagador', !!readerGotRequest && readerGotRequest.apdu === '80A800002B00', readerGotRequest ? readerGotRequest.apdu : null);

  // ---------- 6. LEITOR DIGITA O PIN E ENVIA ----------
  // (é o que o app Proteção faz quando o usuário digita no pin-4-digitos)
  reader.send(JSON.stringify({ session: readerSession, type: 'pin', cardPresent: false, pin: '1234' }));
  await sleep(500);

  check('pagador recebeu o PIN do leitor', !!emuPin && emuPin.pin === '1234', emuPin ? JSON.stringify(emuPin) : 'PIN não chegou');
  check('PIN NÃO foi ecoado de volta ao próprio leitor', !readerGotPin, '');

  // monitor: evento card_data do PIN
  const cardData = monitorEvents.find(m => m.type === 'card_data');
  check('monitor recebeu evento card_data do PIN', !!cardData, cardData ? `from=${cardData.from}` : 'sem evento');

  // /history: transação card_data registrada com o PIN
  const history = await httpGet('/history');
  let histOk = false;
  let histExtra = '';
  try {
    const txs = JSON.parse(history.body).transactions || [];
    const cardTx = txs.find(t => t.type === 'card_data' && t.sessionId === readerSession && t.data && t.data.pin === '1234');
    histOk = !!cardTx;
    histExtra = cardTx ? `type=${cardTx.type} pin=${cardTx.data.pin}` : 'tx card_data não encontrada';
  } catch (_) { histExtra = 'resposta inválida'; }
  check('history registrou a transação card_data com o PIN', histOk, histExtra);

  // ---------- 7. RESPOSTA APDU após o PIN (requestsPending ainda íntegro) ----------
  // no fluxo real, após o PIN o leitor transceive o 80A8 e responde — a
  // resposta deve voltar ao pagador pareado mesmo depois do envio do PIN
  reader.send(JSON.stringify({ session: readerSession, cardPresent: false, apdu: '6985', direction: 'response' }));
  await sleep(400);
  check('pagador recebeu a resposta APDU após o PIN (roteamento íntegro)', emuResponses.length > 0, emuResponses[0] ? emuResponses[0].apdu : null);

  reader.close();
  emulator.close();
  monitor.close();

  console.log('\n' + (failures === 0 ? 'FLUXO PIN OK — TODOS OS TESTES PASSARAM ✔' : `${failures} TESTE(S) FALHARAM ✘`));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('ERRO no teste:', e); process.exit(1); });
