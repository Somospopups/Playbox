// Prueba WS end-to-end contra el sitio en marcha:
//   1. login con la contraseña (cookie pb_auth)
//   2. sala (consola)
//   3. control por WebSocket con la MISMA cookie (el servidor la exige)
//   4. input A → la sala debe emitirlo
// Correr con el servidor levantado: node test-ws.js [url]
const WebSocket = require('ws');

const BASE = process.argv[2] || 'http://localhost:3000';
const WS = BASE.replace(/^http/, 'ws');
const PW = process.env.AUTH_PASSWORD || 'playbox';

function fail(m) { console.log('FALLO: ' + m); process.exit(1); }

(async () => {
  // 1. login
  const r0 = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PW }),
  });
  if (!r0.ok) fail('login: ' + r0.status);
  const cookie = (r0.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) fail('sin cookie');

  // 2. sala
  const r1 = await fetch(BASE + '/api/room', {
    method: 'POST',
    headers: { 'cookie': cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!r1.ok) fail('room: ' + r1.status);
  const { room: roomCode } = await r1.json();
  if (!roomCode) fail('sin roomCode');

  // 3. WS con la cookie
  const ws = new WebSocket(WS + '/ws?room=' + roomCode + '&role=console', {
    headers: { Cookie: cookie },
  });
  await new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('close', (c) => rej(new Error('cerrado antes de abrir (' + c + ')')));
    ws.on('error', rej);
    setTimeout(() => rej(new Error('timeout open')), 3500);
  });
  ws.send(JSON.stringify({ t: 'hello', room: roomCode, role: 'console' }));

  // 4. WS como controlador (misma cookie)
  const ws2 = new WebSocket(WS + '/ws?room=' + roomCode + '&role=controller', {
    headers: { Cookie: cookie },
  });
  await new Promise((res, rej) => {
    ws2.on('open', res);
    ws2.on('close', (c) => rej(new Error('control cerrado (' + c + ')')));
    ws2.on('error', rej);
    setTimeout(() => rej(new Error('timeout ctrl')), 3500);
  });
  ws2.send(JSON.stringify({ t: 'hello', room: roomCode, role: 'controller', name: 'Test' }));

  // 5. input por WS → sala (protocolo real: {t:'input', btn, phase})
  ws2.send(JSON.stringify({ t: 'input', btn: 'a', phase: 'down' }));
  const got = await new Promise((res) => {
    const t = setTimeout(() => res(false), 3000);
    ws.on('message', (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.t === 'input' && m.btn === 'a') { clearTimeout(t); res(true); }
      } catch {}
    });
  });
  ws.close(); ws2.close();
  if (!got) fail('input A no llegó a la sala');

  // 6. WS SIN cookie → el servidor debe cerrarlo con4401
  const anon = new WebSocket(WS + '/ws?room=' + roomCode + '&role=console');
  const anonResult = await new Promise((res) => {
    anon.on('close', (c) => res(c));
    anon.on('error', () => {}); // el cierre también puede verse como error
    setTimeout(() => res(-1), 3000);
  });
  if (anonResult !== 4401) fail('WS sin cookie no fue rechazado (cierre=' + anonResult + ')');

  console.log('OK ws-e2e-login: sesión, sala, control con cookie, input A entregado y WS anónimo rechazado (4401)');
})().catch((e) => fail(e.message));
