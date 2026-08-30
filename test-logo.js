/*
 * Teste do LOGO do app Proteção (v2.5)
 *
 * Verifica:
 *  - POST /api/logo aceita data URL PNG e salva (GET /logo.png muda de bytes)
 *  - POST /api/logo rejeita formato não permitido (text/plain) com 400
 *  - as páginas do WebView ganham cache-buster (?v=) no src do logo
 *  - /logo.png é servido com Cache-Control: no-cache
 *  - POST /api/logo/restore volta o logo original
 *
 * Uso: node test-logo.js http://localhost:3000   (ou https://...)
 */
const http = require('http');
const https = require('https');
const base = process.argv[2] || 'http://localhost:3000';

let failures = 0;
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  if (!ok) failures++;
}

// PNG 1x1 (vermelho) em base64 — logo de teste bem pequeno
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function req(method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const mod = base.startsWith('https') ? https : http;
    const u = new URL(base + path);
    const options = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: headers || {},
    };
    const r = mod.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function run() {
  // ---------- 1. snapshot do logo atual + do HTML da tela inicial ----------
  const before = await req('GET', '/logo.png');
  const page = await req('GET', '/?step=inicial');
  const pageText = page.body.toString();

  check('logo.png atual existe (status 200)', before.status === 200, String(before.status));
  check('tela inicial tem <img src=\"/logo.png?v=...\"> (cache-buster)', pageText.includes('src="/logo.png?v='), 'v=' + (pageText.match(/logo\.png\?v=([^"]+)/) || [])[1]);
  check('logo.png é servido com Cache-Control: no-cache', (before.headers['cache-control'] || '').includes('no-cache'), before.headers['cache-control']);

  // ---------- 2. upload de um logo novo (data URL PNG) ----------
  const up = await req('POST', '/api/logo', JSON.stringify({ image: 'data:image/png;base64,' + TINY_PNG }), { 'Content-Type': 'application/json' });
  const upJson = JSON.parse(up.body.toString() || '{}');
  check('upload aceito (ok:true)', up.status === 200 && upJson.ok === true, up.body.toString().slice(0, 80));

  const after = await req('GET', '/logo.png');
  const changed = before.body.length !== after.body.length || !before.body.equals(after.body);
  check('logo.png mudou de bytes após o upload', changed, before.body.length + ' -> ' + after.body.length);

  // cache-buster mudou (mtime do arquivo novo)
  const page2 = await req('GET', '/?step=inicial');
  const v1 = (pageText.match(/logo\.png\?v=([0-9.]+)/) || [])[1];
  const v2 = (page2.body.toString().match(/logo\.png\?v=([0-9.]+)/) || [])[1];
  check('cache-buster do HTML mudou após o upload', v1 !== v2, v1 + ' -> ' + v2);

  // ---------- 3. rejeita formato não permitido ----------
  const bad = await req('POST', '/api/logo', JSON.stringify({ image: 'data:text/plain;base64,' + Buffer.from('hello').toString('base64') }), { 'Content-Type': 'application/json' });
  check('formato não permitido é rejeitado (400)', bad.status === 400, String(bad.status));

  // ---------- 4. restore volta o logo original ----------
  const restore = await req('POST', '/api/logo/restore');
  const rJson = JSON.parse(restore.body.toString() || '{}');
  check('restore aceito (ok:true)', restore.status === 200 && rJson.ok === true, restore.body.toString().slice(0, 80));
  const restored = await req('GET', '/logo.png');
  check('logo.png voltou aos bytes originais', restored.body.equals(before.body), restored.body.length + ' vs ' + before.body.length);

  console.log('\n' + (failures === 0 ? 'TODOS OS TESTES PASSARAM ✔' : `${failures} TESTE(S) FALHARAM ✘`));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('ERRO no teste:', e); process.exit(1); });
