/*
 * Teste de COLISÃO de sessionId + ALIAS amigável (v2.4)
 *
 * Contexto real (decompilado com jadx):
 *  - O app Pagador (RelayClientHce) exibe o `session_id` cru na lista
 *    (ignora o campo "name") e, no clique, usa sessionId.split(" ")[0] como id
 *    de pareamento. Por isso a v2.4 expõe ao Pagador um ALIAS amigável e SEM
 *    ESPAÇOS ("Leitor|Redmi_Note_11"), mantendo o id real interno
 *    ("Santa_...") para rotear com o app Leitor.
 *
 * O servidor deve:
 *  - manter ids ÚNICOS (o Pagador nunca rouba o id/alias do Leitor);
 *  - mostrar APENAS o Leitor na lista, com session_id = alias amigável;
 *  - rotear APDU requests com session=alias para o leitor real (resposta volta);
 *  - exibir displayName "Leitor | <modelo>" no dashboard;
 *  - manter o fluxo APDU funcionando nos dois formatos (alias e id real).
 *
 * Uso: node test-collision.js ws://localhost:3000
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
// Consulta /sessions via HTTP(S) para ver o estado REAL do servidor
function getSessions() {
  return new Promise((resolve) => {
    const apiUrl = url.replace(/^ws/, 'http') + '/sessions';
    const mod = apiUrl.startsWith('https') ? https : http;
    mod.get(apiUrl, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve(JSON.parse(body).sessions); } catch (_) { resolve(null); }
      });
    }).on('error', () => resolve(null));
  });
}
function byType(sessions, type) {
  return sessions && sessions.find(s => s.type === type);
}
// GET HTTP(S) com headers customizados (ex.: User-Agent de WebView Android)
function httpGet(path, headers) {
  return new Promise((resolve) => {
    const apiUrl = url.replace(/^ws/, 'http') + path;
    const mod = apiUrl.startsWith('https') ? https : http;
    mod.get(apiUrl, { headers: headers || {} }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve(body));
    }).on('error', () => resolve(null));
  });
}

async function run() {
  // ---------- CENÁRIO 1: Leitor conecta; Pagador anuncia o ALIAS da lista ----------
  const reader = await open(url);
  let readerGotRequest = null;
  reader.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.direction === 'request') readerGotRequest = m;
  });
  await sleep(300);
  reader.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: 'Santa_colisao123' }));
  await sleep(400);

  const emulator = await open(url);
  let emuDevices = null;
  let emuResponses = [];
  emulator.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emuDevices = m.isodep_devices;
    if (m.direction === 'response') emuResponses.push(m);
  });
  await sleep(300);
  // Pagador "clica" no leitor: anuncia o alias que viu na lista
  emulator.send(JSON.stringify({ role: 'HCE', id: 'Leitor' }));
  await sleep(500);

  let sessions = await getSessions();
  const emuS1 = byType(sessions, 'emulator');
  const rdS1 = byType(sessions, 'reader');
  check('c1: leitor manteve o sessionId real (Santa_...)', !!rdS1 && rdS1.sessionId === 'Santa_colisao123', rdS1 ? rdS1.sessionId : 'sem leitor');
  check('c1: pagador manteve id ÚNICO (≠ alias e ≠ id real)', !!emuS1 && !!rdS1 && emuS1.sessionId !== 'Leitor' && emuS1.sessionId !== rdS1.sessionId, emuS1 ? emuS1.sessionId : 'sem pagador');
  check('c1: lista do pagador tem APENAS o leitor com alias "Leitor"', !!emuDevices && emuDevices.length === 1 && emuDevices[0].session_id === 'Leitor', JSON.stringify(emuDevices));
  check('c1: nome exibido do leitor é "Leitor"', !!emuDevices && emuDevices[0].displayName === 'Leitor', emuDevices && emuDevices[0].displayName);

  // fluxo APDU pelo ALIAS (como o APK faz: session=<alias>)
  emulator.send(JSON.stringify({ session: 'Leitor', apdu: '00A4040007A0000000031010', direction: 'request' }));
  await sleep(400);
  check('c1: leitor recebeu o APDU request com session=alias', !!readerGotRequest, readerGotRequest ? readerGotRequest.apdu : null);
  reader.send(JSON.stringify({ session: 'Santa_colisao123', cardPresent: false, apdu: '6F108407A0000000031010A50E500B54657374652043617264', direction: 'response' }));
  await sleep(400);
  check('c1: pagador recebeu a APDU response (roteamento pelo id real do leitor)', emuResponses.length > 0, emuResponses[0] ? emuResponses[0].apdu.slice(0, 16) : null);

  emulator.close();
  reader.close();
  await sleep(400);

  // ---------- CENÁRIO 2: Pagador anuncia "Leitor" ANTES do leitor existir ----------
  const emulator2 = await open(url);
  let emu2Devices = null;
  emulator2.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emu2Devices = m.isodep_devices;
  });
  await sleep(300);
  emulator2.send(JSON.stringify({ role: 'HCE', id: 'Leitor' })); // "squat"
  await sleep(400);

  const reader2 = await open(url);
  let reader2GotRequest = null;
  reader2.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.direction === 'request') reader2GotRequest = m;
  });
  await sleep(300);
  reader2.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: 'Santa_colisao123' }));
  await sleep(400);

  sessions = await getSessions();
  const rdS2 = byType(sessions, 'reader');
  const emuS2 = byType(sessions, 'emulator');
  check('c2: leitor ganhou alias ÚNICO (Leitor_2, pois o pagador segura "Leitor")', !!emu2Devices && emu2Devices.length === 1 && emu2Devices[0].session_id === 'Leitor_2', JSON.stringify(emu2Devices));
  check('c2: leitor manteve o sessionId real', !!rdS2 && rdS2.sessionId === 'Santa_colisao123', rdS2 ? rdS2.sessionId : 'sem leitor');
  check('c2: pagador ficou com id único (não roubou o do leitor)', !!emuS2 && emuS2.sessionId !== rdS2.sessionId, emuS2 ? emuS2.sessionId : 'sem pagador');

  // pagador "clica" no leitor (alias Leitor_2) e o fluxo APDU funciona
  emulator2.send(JSON.stringify({ role: 'HCE', id: 'Leitor_2' }));
  await sleep(400);
  emulator2.send(JSON.stringify({ session: 'Leitor_2', apdu: '80A800002B00', direction: 'request' }));
  await sleep(400);
  check('c2: leitor recebeu APDU request com session=Leitor_2', !!reader2GotRequest && reader2GotRequest.apdu === '80A800002B00', reader2GotRequest ? reader2GotRequest.apdu : null);

  reader2.close();
  emulator2.close();
  await sleep(300);

  // ---------- CENÁRIO 3: Leitor aprende o id via mensagem (sem role) ----------
  const reader3 = await open(url);
  await sleep(300);
  reader3.send(JSON.stringify({ session: 'Leitor_via_msg', cardPresent: false, type: 'presence' }));
  await sleep(400);

  const emulator3 = await open(url);
  let emu3Devices = null;
  emulator3.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emu3Devices = m.isodep_devices;
  });
  await sleep(300);
  emulator3.send(JSON.stringify({ role: 'HCE', id: 'Leitor' }));
  await sleep(500);

  sessions = await getSessions();
  const rdS3 = byType(sessions, 'reader');
  const emuS3 = byType(sessions, 'emulator');
  check('c3: leitor (sem role) aprendeu o id real pela mensagem', !!rdS3 && rdS3.sessionId === 'Leitor_via_msg', rdS3 ? rdS3.sessionId : 'sem leitor');
  check('c3: pagador não roubou o alias do leitor', !!emuS3 && !!rdS3 && emuS3.sessionId !== rdS3.sessionId, emuS3 ? emuS3.sessionId : 'sem pagador');
  check('c3: lista mostra apenas o leitor com alias "Leitor"', !!emu3Devices && emu3Devices.length === 1 && emu3Devices[0].session_id === 'Leitor', JSON.stringify(emu3Devices));

  reader3.close();
  emulator3.close();
  await sleep(300);

  // ---------- CENÁRIO 4: modelo do aparelho no alias ("Leitor|Redmi_Note_11") ----------
  await httpGet('/?step=inicial', { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Redmi Note 11 Build/TKQ1.220829.002; wv) AppleWebKit/537.36' });

  const reader4 = await open(url);
  await sleep(300);
  reader4.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: 'Santa_modelo1' }));
  await sleep(500);

  const emulator4 = await open(url);
  let emu4Devices = null;
  emulator4.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emu4Devices = m.isodep_devices;
  });
  await sleep(300);
  emulator4.send(JSON.stringify({ role: 'HCE', id: 'Leitor|Redmi_Note_11' }));
  await sleep(500);

  sessions = await getSessions();
  const rdS4 = byType(sessions, 'reader');
  check('c4: lista tem session_id = alias com modelo (sem espaços)', !!emu4Devices && emu4Devices.length === 1 && emu4Devices[0].session_id === 'Leitor|Redmi_Note_11', JSON.stringify(emu4Devices));
  check('c4: name/displayName continuam "Leitor | Redmi Note 11"', !!emu4Devices && emu4Devices[0].name === 'Leitor | Redmi Note 11', emu4Devices && emu4Devices[0].name);
  check('c4: /sessions mostra displayName + alias + sessionId real', !!rdS4 && rdS4.displayName === 'Leitor | Redmi Note 11' && rdS4.alias === 'Leitor|Redmi_Note_11' && rdS4.sessionId === 'Santa_modelo1', JSON.stringify(rdS4));
  check('c4: pagador segue com id único (não roubou o alias)', !!byType(sessions, 'emulator') && byType(sessions, 'emulator').sessionId !== 'Leitor|Redmi_Note_11', JSON.stringify(sessions));

  // c4b: DOIS leitores com o MESMO modelo -> segundo ganha alias com sufixo único
  const reader4b = await open(url);
  await sleep(300);
  reader4b.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: 'Santa_modelo2' }));
  await sleep(500);
  check('c4b: segundo leitor (mesmo modelo) ganha alias "Leitor|Redmi_Note_11_2"', !!emu4Devices && emu4Devices.length === 2 && emu4Devices.some(d => d.session_id === 'Leitor|Redmi_Note_11_2') && emu4Devices.some(d => d.session_id === 'Leitor|Redmi_Note_11'), JSON.stringify(emu4Devices));
  reader4b.close();

  reader4.close();
  emulator4.close();
  await sleep(300);

  // ---------- CENÁRIO 5: FLUXO DE CLIQUE REAL de ponta a ponta (via alias) ----------
  // O Pagador vê "Leitor|POCO_X3_Pro" na lista, "clica" -> anuncia o alias e
  // envia APDU com session=alias; o Leitor (id real Santa_...) recebe e responde.
  await httpGet('/?step=inicial', { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12; POCO X3 Pro Build/RKQ1.200826.002; wv) AppleWebKit/537.36' });

  const reader5 = await open(url);
  let reader5GotRequest = null;
  reader5.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.direction === 'request') reader5GotRequest = m;
  });
  await sleep(300);
  reader5.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: 'Santa_clique_final' }));
  await sleep(500);

  const emulator5 = await open(url);
  let emu5Devices = null;
  let emu5Responses = [];
  emulator5.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emu5Devices = m.isodep_devices;
    if (m.direction === 'response') emu5Responses.push(m);
  });
  await sleep(300);
  emulator5.send(JSON.stringify({ role: 'HCE', id: 'abc123' })); // sessão inicial do Pagador
  await sleep(500);

  check('c5: pagador vê o leitor com alias "Leitor|POCO_X3_Pro"', !!emu5Devices && emu5Devices.length === 1 && emu5Devices[0].session_id === 'Leitor|POCO_X3_Pro', JSON.stringify(emu5Devices));

  // "clique" -> setSession(alias): reconecta anunciando o alias
  emulator5.send(JSON.stringify({ role: 'HCE', id: 'Leitor|POCO_X3_Pro' }));
  await sleep(400);
  emulator5.send(JSON.stringify({ session: 'Leitor|POCO_X3_Pro', apdu: '00A4040007A0000000031010', direction: 'request' }));
  await sleep(400);
  check('c5: leitor recebeu o APDU request (roteado pelo alias)', !!reader5GotRequest, reader5GotRequest ? reader5GotRequest.apdu : null);

  reader5.send(JSON.stringify({ session: 'Santa_clique_final', cardPresent: false, apdu: '6F108407A0000000031010A50E500B54657374652043617264', direction: 'response' }));
  await sleep(400);
  check('c5: pagador recebeu a APDU response (pareamento OK com o alias)', emu5Responses.length > 0, emu5Responses[0] ? emu5Responses[0].apdu.slice(0, 16) : null);

  sessions = await getSessions();
  const rdS5 = byType(sessions, 'reader');
  const emuS5 = byType(sessions, 'emulator');
  check('c5: /sessions: leitor "Leitor | POCO X3 Pro" + pagador com id único', !!rdS5 && rdS5.displayName === 'Leitor | POCO X3 Pro' && !!emuS5 && emuS5.sessionId !== rdS5.sessionId, JSON.stringify(sessions));

  reader5.close();
  emulator5.close();

  console.log('\n' + (failures === 0 ? 'TODOS OS TESTES PASSARAM ✔' : `${failures} TESTE(S) FALHARAM ✘`));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('ERRO no teste:', e); process.exit(1); });
