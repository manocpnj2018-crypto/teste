/*
 * Teste do pareamento com o protocolo EXATO dos APKs reais.
 * - Proteção (reader) conecta e no onOpen envia {"role":"IsoDep","cardPresent":false,"id":"Santa_xxx"}
 * - Pagador (emulator HCE) conecta e no onOpen envia {"role":"HCE","id":"abc123"}
 * - Pagador vê a lista de dispositivos, clica num, e envia APDU request com session=<id do leitor>
 * - Leitor responde com {"session":"Santa_xxx","cardPresent":false,"apdu":"...","direction":"response"}
 * - Leitor envia PIN {"session":"Santa_xxx","type":"pin","cardPresent":false,"pin":"1234"}
 *
 * Uso: node test-apks-real.js ws://localhost:3000
 */
const WebSocket = require('ws');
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

async function run() {
  // ---------- 1. LEITOR (Proteção) conecta ----------
  const reader = await open(url);
  const readerSession = 'Santa_abc123def';
  const readerMsgs = [];
  reader.on('message', (d) => readerMsgs.push(JSON.parse(d.toString())));

  // O Proteção REAL NÃO envia identify — envia role/id no onOpen (método E do B1/c)
  await sleep(300);
  reader.send(JSON.stringify({ role: 'IsoDep', cardPresent: false, id: readerSession }));
  await sleep(400);

  // ---------- 2. PAGADOR (HCE) conecta ----------
  const emulator = await open(url);
  let emulatorDevices = null;
  let emulatorResponses = [];
  let emulatorPin = null;
  emulator.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'device_list_update') emulatorDevices = m.isodep_devices;
    if (m.direction === 'response') emulatorResponses.push(m);
    if (m.type === 'pin' || (m.pin !== undefined)) emulatorPin = m;
  });

  // O Pagador REAL envia role/id no onOpen (SESSION_ID inicial "abc123" no APK)
  await sleep(300);
  emulator.send(JSON.stringify({ role: 'HCE', id: 'abc123' }));
  await sleep(500);

  // v2.4: a lista expõe o ALIAS amigável ("Leitor") — o app Pagador exibe o
  // session_id cru, então o servidor o substitui por "Leitor|Modelo" (sem espaços)
  const device = emulatorDevices && emulatorDevices.find(d => d.session_id === 'Leitor');
  check('pagador vê o leitor com o alias amigável "Leitor"', !!device, JSON.stringify(emulatorDevices));
  check('alias NÃO é um genId aleatório (bug do pareamento)', !!device && !/^[0-9a-f]{8}$/.test(device.session_id), device && device.session_id);

  // ---------- 3. CLIQUE no leitor (como o APK faz) ----------
  // setSession(alias) -> reconecta anunciando {"role":"HCE","id":"<alias>"}
  // e os APDU requests usam session=<alias>; o servidor roteia para o leitor real
  emulator.send(JSON.stringify({ role: 'HCE', id: 'Leitor' }));
  await sleep(400);
  emulator.send(JSON.stringify({ session: 'Leitor', apdu: '00A4040007A0000000031010', direction: 'request' }));
  await sleep(400);

  const req = readerMsgs.find(m => m.direction === 'request');
  check('leitor recebeu o APDU request do pagador', !!req, req ? req.apdu : null);

  // leitor responde (como o app Proteção faz no a([B))
  reader.send(JSON.stringify({ session: readerSession, cardPresent: false, apdu: '6F108407A0000000031010A50E500B54657374652043617264', direction: 'response' }));
  await sleep(400);
  check('pagador recebeu a APDU response do leitor', emulatorResponses.length > 0, emulatorResponses[0] ? emulatorResponses[0].apdu.slice(0, 16) : null);

  // ---------- 4. FLUXO PIN: leitor -> pagador ----------
  reader.send(JSON.stringify({ session: readerSession, type: 'pin', cardPresent: false, pin: '1234' }));
  await sleep(400);
  check('pagador recebeu o PIN do leitor', !!emulatorPin, emulatorPin ? emulatorPin.pin : null);

  // ---------- 5. SEGUNDO APDU (verifica que a session continua consistente) ----------
  emulator.send(JSON.stringify({ session: readerSession, apdu: '80A800002B00', direction: 'request' }));
  await sleep(400);
  const req2 = readerMsgs.filter(m => m.direction === 'request').pop();
  check('segundo request APDU chegou ao leitor (session estável)', !!req2 && req2.apdu === '80A800002B00', req2 ? req2.apdu : null);
  reader.send(JSON.stringify({ session: readerSession, cardPresent: false, apdu: '6985', direction: 'response' }));
  await sleep(400);
  check('pagador recebeu a segunda response', emulatorResponses.length >= 2, emulatorResponses[1] ? emulatorResponses[1].apdu : null);

  reader.close();
  emulator.close();
  console.log('\n' + (failures === 0 ? 'TODOS OS TESTES PASSARAM ✔' : `${failures} TESTE(S) FALHARAM ✘`));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('ERRO no teste:', e); process.exit(1); });
