/*
 * Teste do relay — simula os 3 tipos de cliente do protocolo original:
 *   monitor  (dashboard, manda identify)
 *   reader   (app Proteção, envia direction:response e type:pin)
 *   emulator (app Pagador, envia direction:request e recebe device_list_update)
 *
 * Uso: node test-relay.js ws://localhost:3000
 */
const WebSocket = require('ws');
const url = process.argv[2] || 'ws://localhost:3000';

let failures = 0;
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) failures++;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function run() {
  // ---------- 1. MONITOR ----------
  const monitor = new WebSocket(url);
  let monitorSession = null;
  const monitorEvents = [];
  await new Promise((res, rej) => { monitor.on('open', res); monitor.on('error', rej); });
  monitor.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'session') monitorSession = m.sessionId;
    monitorEvents.push(m);
  });
  monitor.send(JSON.stringify({ type: 'identify', clientType: 'monitor' }));
  await sleep(400);
  check('monitor: recebeu session atribuída', !!monitorSession, monitorSession);

  // ---------- 2. READER (Proteção) ----------
  const reader = new WebSocket(url);
  const readerSession = 'Santa_test_reader';
  let readerGotRequest = null;
  await new Promise((res, rej) => { reader.on('open', res); reader.on('error', rej); });
  reader.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.direction === 'request') readerGotRequest = m;
  });
  await sleep(300);
  // leitor informa presença de cartão (mensagem com cardPresent)
  reader.send(JSON.stringify({ session: readerSession, cardPresent: true, type: 'presence' }));
  await sleep(300);

  // ---------- 3. EMULADOR (Pagador) ----------
  const emulator = new WebSocket(url);
  let emulatorDevices = null;
  let emulatorResponse = null;
  await new Promise((res, rej) => { emulator.on('open', res); emulator.on('error', rej); });
  emulator.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emulatorDevices = m.isodep_devices;
    if (m.direction === 'response') emulatorResponse = m;
  });
  await sleep(300);
  check('emulador: recebeu device_list_update na conexão', Array.isArray(emulatorDevices), JSON.stringify(emulatorDevices));
  // v2.4: a lista expõe o ALIAS amigável ("Leitor") em vez do id cru — o app
  // Pagador exibe o session_id, então o servidor o substitui por "Leitor|Modelo"
  check('emulador: vê o leitor na lista de dispositivos (alias "Leitor")', !!emulatorDevices && emulatorDevices.some(d => d.session_id === 'Leitor'), JSON.stringify(emulatorDevices));
  check('emulador: lista contém APENAS o leitor', !!emulatorDevices && emulatorDevices.every(d => d.session_id === 'Leitor'), JSON.stringify(emulatorDevices));

  // ---------- 4. FLUXO APDU: emulador -> leitor -> emulador ----------
  // (o app usa o alias que viu na lista como session do request; o servidor
  //  roteia para o leitor real e a resposta volta com o id real do leitor)
  emulator.send(JSON.stringify({ session: 'Leitor', apdu: '00A4040007A0000000031010', direction: 'request' }));
  await sleep(400);
  check('leitor: recebeu o APDU request do emulador', !!readerGotRequest, readerGotRequest ? readerGotRequest.apdu : null);

  // leitor responde (como o app Proteção faz)
  reader.send(JSON.stringify({ session: readerSession, cardPresent: false, apdu: '6F108407A0000000031010A50E500B54657374652043617264', direction: 'response' }));
  await sleep(400);
  check('emulador: recebeu a APDU response do leitor', !!emulatorResponse, emulatorResponse ? emulatorResponse.apdu.slice(0, 24) : null);

  // ---------- 5. FLUXO PIN: leitor -> emulador ----------
  reader.send(JSON.stringify({ session: readerSession, type: 'pin', cardPresent: false, pin: '1234' }));
  await sleep(400);
  const pinEvent = monitorEvents.find(m => m.type === 'card_data');
  check('monitor: recebeu evento card_data do PIN', !!pinEvent, pinEvent ? pinEvent.from : null);

  // ---------- 6. HTTP API ----------
  const http = require('http');
  function get(p) {
    return new Promise((resolve) => {
      http.get(`http://localhost:3000${p}`, (res) => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', () => resolve({ status: 0, body: '' }));
    });
  }
  const sessions = await get('/sessions');
  const status = await get('/status');
  const history = await get('/history');
  const dashboard = await get('/');
  const stepInicial = await get('/?step=');
  const stepPin = await get('/?step=pin-4-digitos');
  const stepCartao = await get('/?step=cartao-aproximado');
  const stepFinal = await get('/?step=finalizado');

  check('HTTP /sessions retorna JSON válido', sessions.status === 200 && sessions.body.includes('"sessions"'));
  check('HTTP /status retorna versão 2.4', status.status === 200 && status.body.includes('"version":"2.4"'));
  check('HTTP /history retorna transações', history.status === 200 && history.body.includes('"transactions"'));
  check('HTTP / (dashboard) retorna HTML', dashboard.status === 200 && dashboard.body.includes('<!DOCTYPE html>'));
  check('HTTP /?step= retorna página Aguardando', stepInicial.status === 200 && stepInicial.body.includes('Sicredi Ativação'));
  check('HTTP /?step=pin-4-digitos retorna PIN page', stepPin.status === 200 && stepPin.body.includes('pin='));
  check('HTTP /?step=cartao-aproximado retorna cartao page', stepCartao.status === 200 && stepCartao.body.includes('Cartao Aproximado'));
  check('HTTP /?step=finalizado retorna finalizado', stepFinal.status === 200 && stepFinal.body.includes('Concluida'));

  // ---------- 6.5. Edge case: leitor descoberto SEM mudança de cardPresent ----------
  // O emulador conecta ANTES de o leitor enviar qualquer mensagem. Quando o
  // leitor envia cardPresent:false como primeira mensagem (sem mudança de
  // estado), somente o broadcast da inferência de papel faz o emulador vê-lo.
  const emulator2 = new WebSocket(url);
  let emulator2Devices = null;
  await new Promise((res, rej) => { emulator2.on('open', res); emulator2.on('error', rej); });
  emulator2.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emulator2Devices = m.isodep_devices;
  });
  await sleep(300);

  const silentReader = new WebSocket(url);
  const silentReaderSession = 'Leitor_Silencioso';
  await new Promise((res, rej) => { silentReader.on('open', res); silentReader.on('error', rej); });
  await sleep(200);
  check('edge: antes do leitor falar, emulador NÃO o vê', !emulator2Devices || !emulator2Devices.some(d => d.session_id === 'Leitor_2'), JSON.stringify(emulator2Devices));

  silentReader.send(JSON.stringify({ session: silentReaderSession, cardPresent: false, type: 'presence' }));
  await sleep(500);
  check('edge: emulador vê o leitor silencioso (cardPresent:false sem mudança)', !!emulator2Devices && emulator2Devices.some(d => d.session_id === 'Leitor_2'), JSON.stringify(emulator2Devices));
  check('edge: lista do emulador contém apenas leitores', !!emulator2Devices && emulator2Devices.every(d => d.type === 'reader'), JSON.stringify(emulator2Devices));
  silentReader.close();
  emulator2.close();
  await sleep(300);

  // ---------- 7. Desconexão ----------
  reader.close();
  await sleep(400);
  const afterClose = await get('/sessions');
  const readerGone = !afterClose.body.includes(readerSession);
  check('sessão do leitor removida após desconexão', readerGone, readerSession);

  monitor.close();
  emulator.close();

  console.log('\n' + (failures === 0 ? 'TODOS OS TESTES PASSARAM ✔' : `${failures} TESTE(S) FALHARAM ✘`));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('ERRO no teste:', e); process.exit(1); });
