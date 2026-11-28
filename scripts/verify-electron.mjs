import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const electronBin = path.join(root, 'node_modules', '.bin', 'electron');
const port = 9229 + Math.floor(Math.random() * 500);
const child = spawn('xvfb-run', [
  '-a',
  electronBin,
  '--no-sandbox',
  '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${port}`,
  '.'
], {
  cwd: root,
  detached: true,
  env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});

let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function waitForTarget() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'));
      if (page) return page;
    } catch {
      // Electron is still starting.
    }
    await sleep(250);
  }
  throw new Error(`Electron debug target did not appear. stderr:\n${stderr}`);
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  return {
    send(method, params = {}) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close() { socket.close(); }
  };
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) throw new Error(`Evaluation failed: ${JSON.stringify(result.exceptionDetails)}`);
  return result.result.value;
}

async function waitFor(client, expression, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(client, expression)) return;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

let client;
try {
  const target = await waitForTarget();
  client = await connect(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  await waitFor(client, `document.readyState === 'complete'`);
  await evaluate(client, `localStorage.clear(); location.reload(); true`);
  await sleep(500);
  await waitFor(client, `document.readyState === 'complete' && !!document.querySelector('[data-testid="viewport"] canvas') && !!window.__mokei`);
  await sleep(1200);

  const initial = await evaluate(client, `({
    title: document.title,
    objectCount: window.__mokei.getScene().objects.length,
    canvasCount: document.querySelectorAll('canvas').length,
    status: document.querySelector('.statusBar')?.textContent ?? '',
    webglPixelProbe: (() => { const c = document.querySelector('[data-testid="viewport"] canvas'); return c ? { width: c.width, height: c.height } : null; })()
  })`);

  const clickResult = await evaluate(client, `(() => {
    const before = window.__mokei.getScene().objects.length;
    const boxButton = [...document.querySelectorAll('button')].find((button) => ['Box','立方体'].includes(button.textContent.trim()));
    if (!boxButton) return { ok: false, reason: 'box button not found' };
    boxButton.click();
    const after = window.__mokei.getScene().objects.length;
    return { ok: after === before + 1, before, after };
  })()`);

  const undoRedo = await evaluate(client, `(() => {
    const before = window.__mokei.getScene().objects.length;
    window.__mokei.undo();
    const afterUndo = window.__mokei.getScene().objects.length;
    window.__mokei.redo();
    const afterRedo = window.__mokei.getScene().objects.length;
    return { before, afterUndo, afterRedo, ok: afterUndo === before - 1 && afterRedo === before };
  })()`);

  const uiOperations = await evaluate(client, `(async () => {
    const buttonByText = (labels) => [...document.querySelectorAll('button')].find((button) => labels.includes(button.textContent.trim()));
    const setInput = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const before = window.__mokei.getScene().objects.length;
    const duplicate = buttonByText(['Duplicate', '複製']);
    const remove = buttonByText(['Delete', '削除']);
    if (!duplicate || !remove) return { ok: false, reason: 'duplicate/delete button not found' };
    duplicate.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterDuplicate = window.__mokei.getScene().objects.length;
    remove.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterDelete = window.__mokei.getScene().objects.length;

    const color = document.querySelector('.colorField input');
    if (color) setInput(color, '#112233');
    const editors = [...document.querySelectorAll('.vectorEditor')];
    if (editors.length >= 3) {
      setInput(editors[0].querySelectorAll('input')[0], 2.25);
      setInput(editors[1].querySelectorAll('input')[0], 30);
      setInput(editors[2].querySelectorAll('input')[0], 1.4);
    }
    const object = window.__mokei.getScene().objects[0];
    const numericOk = Math.abs(object.position.x - 2.25) < 1e-6
      && Math.abs(object.rotation.x - Math.PI / 6) < 1e-6
      && Math.abs(object.scale.x - 1.4) < 1e-6;
    return {
      ok: afterDuplicate === before + 1 && afterDelete === before && object.color === '#112233' && numericOk,
      before,
      afterDuplicate,
      afterDelete,
      color: object.color,
      positionX: object.position.x,
      rotationX: object.rotation.x,
      scaleX: object.scale.x,
      numericOk
    };
  })()`);

  const languageSwitch = await evaluate(client, `(async () => {
    const select = document.querySelector('.languagePicker select');
    if (!select) return { ok: false, reason: 'language select not found' };
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'ja');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const japanese = [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '立方体');
    setter.call(select, 'en');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const english = [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Box');
    return { ok: japanese && english, japanese, english };
  })()`);

  const successScenario = await evaluate(client, `(async () => {
    const closeVec = (a, b) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.z - b.z) < 1e-4;
    window.__mokei.replaceScene({ version: 1, objects: [] });
    const started = performance.now();
    const box = window.__mokei.addPrimitive('box');
    window.__mokei.updateObject(box.id, {
      position: { x: 1.2, y: 0.5, z: -0.4 },
      rotation: { x: 0, y: 0.35, z: 0 },
      scale: { x: 1.6, y: 0.7, z: 1.1 }
    });
    const before = window.__mokei.getScene().objects[0];
    const exported = await window.__mokei.exportScene('glb');
    const imported = await window.__mokei.importFile('glb', exported.data);
    if (!imported.ok) return { ok: false, error: imported.error, elapsedMs: performance.now() - started };
    const after = imported.value.objects[0];
    const same = imported.value.objects.length === 1
      && closeVec(before.position, after.position)
      && closeVec(before.rotation, after.rotation)
      && closeVec(before.scale, after.scale);
    return {
      ok: same && performance.now() - started < 5 * 60 * 1000,
      elapsedMs: performance.now() - started,
      objectCount: imported.value.objects.length,
      before: { position: before.position, rotation: before.rotation, scale: before.scale },
      after: after ? { position: after.position, rotation: after.rotation, scale: after.scale } : null
    };
  })()`);

  const populate = await evaluate(client, `(() => {
    window.__mokei.replaceScene({ version: 1, objects: [] });
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      const object = window.__mokei.addPrimitive(i % 2 === 0 ? 'box' : 'sphere');
      window.__mokei.updateObject(object.id, {
        position: { x: (i % 10) * 1.25, y: 0.5, z: Math.floor(i / 10) * 1.25 },
        scale: { x: 0.75, y: 0.75 + (i % 5) * 0.05, z: 0.75 }
      });
    }
    return { elapsedMs: performance.now() - started, count: window.__mokei.getScene().objects.length };
  })()`);

  await sleep(2500);
  const interaction = await evaluate(client, `(async () => {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const selected = window.__mokei.getScene().objects[0];
      const beforeCount = window.__mokeiRenderStats?.renderCount ?? 0;
      const started = performance.now();
      window.__mokei.updateObject(selected.id, { position: { x: selected.position.x + 0.05, y: selected.position.y, z: selected.position.z } });
      const updateMs = performance.now() - started;
      const deadline = started + 2500;
      while ((window.__mokeiRenderStats?.renderCount ?? 0) === beforeCount && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const rendered = (window.__mokeiRenderStats?.renderCount ?? 0) > beforeCount;
      samples.push({
        updateMs,
        rendered,
        latencyMs: performance.now() - started,
        renderMs: window.__mokeiRenderStats?.lastRenderMs ?? null
      });
    }
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const updateMedianMs = median(samples.map((sample) => sample.updateMs));
    const latencyMedianMs = median(samples.map((sample) => sample.latencyMs));
    const renderMaxMs = Math.max(...samples.map((sample) => sample.renderMs ?? Infinity));
    const renderMedianMs = median(samples.map((sample) => sample.renderMs ?? Infinity));
    return {
      samples,
      updateMedianMs,
      latencyMedianMs,
      renderMedianMs,
      renderMaxMs,
      note: 'latency includes the headless software compositor; update/render are the application-controlled costs',
      ok: samples.every((sample) => sample.rendered) && updateMedianMs < 16 && renderMedianMs < 16
    };
  })()`);
  const renderStats = await evaluate(client, `window.__mokeiRenderStats ?? null`);
  const finalCount = await evaluate(client, `window.__mokei.getScene().objects.length`);

  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('artifacts', { recursive: true });
  fs.writeFileSync('artifacts/mokei-electron.png', Buffer.from(shot.data, 'base64'));

  const report = {
    startupOk: initial.title === 'Mokei' && initial.objectCount === 3 && initial.canvasCount >= 1,
    initial,
    clickResult,
    undoRedo,
    uiOperations,
    languageSwitch,
    successScenario,
    populate,
    interaction,
    renderStats,
    finalCount,
    screenshot: 'artifacts/mokei-electron.png'
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.startupOk || !clickResult.ok || !undoRedo.ok || !uiOperations.ok || !languageSwitch.ok || !successScenario.ok || !interaction.ok || finalCount !== 100) process.exitCode = 1;
} finally {
  try { client?.close(); } catch { /* ignore */ }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}
