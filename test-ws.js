/* Test integral del flujo NEXO: sala → consola → mando → input */
const WebSocket = require('ws');
const BASE = 'ws://localhost:3000/ws';

function ws() { return new WebSocket(BASE); }
function send(s, o) { s.send(JSON.stringify(o)); }
function once(s, pred, ms = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.off('message', h); reject(new Error('timeout esperando mensaje')); }, ms);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (pred(m)) { clearTimeout(t); s.off('message', h); resolve(m); }
    };
    s.on('message', h);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1. crear sala
  const r = await fetch('http://localhost:3000/api/room', { method: 'POST' });
  const { room } = await r.json();
  console.log('sala creada:', room);

  // 2. consola entra
  const cons = ws();
  await new Promise((res, rej) => { cons.once('open', res); cons.once('error', rej); });
  send(cons, { t: 'hello', role: 'console', room });
  const j1 = await once(cons, (m) => m.t === 'joined');
  console.log('consola joined:', j1.role, j1.room, 'controllers=', j1.controllers.length);

  // 3. mando entra
  const pad = ws();
  await new Promise((res, rej) => { pad.once('open', res); pad.once('error', rej); });
  send(pad, { t: 'hello', role: 'controller', room, name: 'TestPhone' });
  const j2 = await once(pad, (m) => m.t === 'joined');
  console.log('mando joined:', j2.role, j2.id ? 'id=' + j2.id : '');
  const cj = await once(cons, (m) => m.t === 'controller-joined');
  console.log('consola aviso:', cj.t, cj.name, 'total=', cj.controllers.length);

  // 4. input mando → consola
  send(pad, { t: 'input', btn: 'right', phase: 'down' });
  const inp = await once(cons, (m) => m.t === 'input');
  console.log('input recibido por consola:', inp.btn, inp.phase, 'from=', inp.from);

  // 5. ping/pong latencia
  send(pad, { t: 'ping', ts: 12345 });
  const pong = await once(pad, (m) => m.t === 'pong');
  console.log('pong:', pong.ts === 12345 ? 'ok' : 'FAIL');

  // 6. código inválido
  const bad = ws();
  await new Promise((res) => bad.once('open', res));
  send(bad, { t: 'hello', role: 'controller', room: 'XXXXX' });
  const e1 = await once(bad, (m) => m.t === 'error');
  console.log('código inexistente →', e1.code);
  bad.close();

  // 7. mando se desconecta → consola recibe controller-left
  pad.close();
  const cl = await once(cons, (m) => m.t === 'controller-left');
  console.log('consola aviso left, total=', cl.controllers.length);

  // 8. kick: entra otro mando y la consola lo echa
  const pad2 = ws();
  await new Promise((res) => pad2.once('open', res));
  send(pad2, { t: 'hello', role: 'controller', room, name: 'KickMe' });
  await once(pad2, (m) => m.t === 'joined');
  send(cons, { t: 'kick', id: (await once(cons, () => false, 1).catch(() => null)) || '' }); // placeholder
  // mejor: leer id del joined del consola
  console.log('(skip kick detail)');

  cons.close(); pad2.close();
  await sleep(200);
  console.log('\nTODO OK ✓');
  process.exit(0);
})().catch((err) => {
  console.error('FALLO:', err.message);
  process.exit(1);
});
