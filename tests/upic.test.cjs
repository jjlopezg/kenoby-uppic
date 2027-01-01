const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { tmpdir } = require("node:os");
const { mkdtemp, writeFile, rm, rmdir } = require("node:fs/promises");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { chromium } = require("playwright");
const Upic = require("../upic.js");

test("Busca y añade un Shelly y muestra su gráfica de consumo", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-shelly-browser-"));
  const config = path.join(directory, "config.json");
  await writeFile(config, '{"devices":[],"sensors":[]}');
  const fixture = `
from integrations import shelly
from panel import main

shelly.discover = lambda demo: [{'host': '192.168.10.50', 'channel': 1, 'label': 'Shelly de prueba', 'model': 'Shelly Gen3'}]
def rpc(host, method, params=None, secrets=None):
    if method == 'Shelly.GetDeviceInfo':
        return {'model': 'Shelly Gen3', 'gen': 3}
    assert host == '192.168.10.50' and params['id'] == 1
    return {'output': True, 'apower': 42.5, 'aenergy': {'total': 1360}}
shelly.rpc = rpc
main()
`;
  const server = spawn(process.env.PYTHON || "python", ["-B", "-c", fixture, "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    for (const name of ["config.json", ".sensor-history.sqlite3", ".sensor-history.sqlite3-journal"]) {
      await rm(path.join(directory, name), { force: true });
    }
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  await page.goto(base);
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.tap('[data-section="device-settings"]');
  await page.tap("#add-device");
  await page.tap('[data-device-kind="plug"]');
  await page.selectOption("#manual-device-plugin", "shelly");
  await page.tap('#manual-device-form button[type="submit"]');
  await page.getByRole("button", { name: "Buscar IP en la red" }).tap();
  await page.getByRole("button", { name: "Usar IP 192.168.10.50" }).tap();
  assert.equal(await page.inputValue("#connect-channel"), "1");
  await page.getByRole("button", { name: "Probar conexión" }).tap();
  await page.getByRole("button", { name: "Guardar dispositivo" }).tap();
  await page.getByRole("button", { name: "Editar Shelly de prueba" }).waitFor();
  await page.locator("#settings").getByRole("button", { name: "Cerrar Ajustes", exact: true }).tap();
  const card = page.getByRole("button", { name: "Controles de Shelly de prueba" });
  const deviceId = await card.getAttribute("data-id");
  await page.waitForFunction(async id => {
    const query = new URLSearchParams({ id, metric: "total", period: "day" });
    const response = await fetch("/api/energy/history?" + query);
    return (await response.json()).points?.length > 0;
  }, deviceId);
  await card.tap();
  await page.getByText("42,5 W", { exact: true }).waitFor();
  await page.locator("#history-chart").waitFor();
  const week = page.waitForResponse(response => response.url().includes("/api/energy/history") && response.url().includes("period=week"));
  await page.getByRole("button", { name: "7 días" }).tap();
  assert.equal((await (await week).json()).unit, "kWh");
  await page.locator("#history-chart").waitFor();
});

test("La cabecera muestra solo las lecturas que se guardan en Ajustes", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-header-sensors-"));
  const config = path.join(directory, "config.json");
  await writeFile(path.join(directory, "readings.json"), '{"temperature":15.5,"humidity":42}');
  await writeFile(config, JSON.stringify({ devices: [], sensors: [
    { id: "exterior", label: "Exterior", unit: "°C", icon: "cloud", demo_value: 10 },
    { id: "temperature", label: "Salón · Temperatura", unit: "°C", icon: "home",
      driver: "json", file: "readings.json", key: "temperature" },
    { id: "humidity", label: "Salón · Humedad", unit: "%", icon: "drop",
      driver: "json", file: "readings.json", key: "humidity" },
  ] }));
  const server = spawn(process.env.PYTHON || "python", ["-B", "panel.py", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    for (const name of ["config.json", "readings.json", ".sensor-history.sqlite3", ".sensor-history.sqlite3-journal"]) {
      await rm(path.join(directory, name), { force: true });
    }
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  const openSensors = async () => {
    await page.tap("#home-menu");
    await page.tap("#open-settings");
    await page.tap('[data-section="sensor-settings"]');
    await page.locator("#add-header-sensor").waitFor();
  };
  await page.goto(base);
  await openSensors();
  assert.equal(await page.locator("#sensors button").count(), 0);
  assert.equal(await page.locator("#sensor-form").isVisible(), false);
  await page.tap("#add-header-sensor");
  await page.locator('#header-sensor-source option[value="temperature"]').waitFor({ state: "attached" });
  assert.deepEqual(await page.locator("#header-sensor-source option").evaluateAll(options =>
    options.map(option => option.value)), ["", "temperature", "humidity"]);
  await page.selectOption("#header-sensor-source", "temperature");
  await page.tap("#save-header-sensor");
  await page.reload();
  await page.locator("#sensors button").getByText("15,5 °C").waitFor();
  assert.equal(await page.locator("#sensors button").count(), 1);
  await openSensors();
  await page.getByRole("button", { name: "Editar Salón · Temperatura" }).tap();
  assert.equal(await page.inputValue("#header-sensor-source"), "temperature");
  await page.fill("#header-sensor-name", "Temperatura del salón");
  await page.tap("#save-header-sensor");
  await page.getByRole("button", { name: "Quitar Temperatura del salón" }).tap();
  await page.reload();
  await openSensors();
  assert.equal(await page.locator("#sensors button").count(), 0);
});

test("Instala go2rtc simulado en modo Real y guarda la cámara", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-go2rtc-browser-"));
  const config = path.join(directory, "config.json");
  await writeFile(config, JSON.stringify({ devices: [], sensors: [] }));
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--config", config, "--port", "0", "--simulate-go2rtc"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    await rm(config, { force: true });
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(base);
  assert.equal(await page.locator("html").getAttribute("data-panel-mode"), "real");
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.tap('[data-section="integration-settings"]');
  await page.tap("#go2rtc-install");
  await page.getByText("Instalación simulada.", { exact: false }).waitFor();
  await page.tap("#go2rtc-add-camera");
  await page.fill("#connect-label", "Cámara Xiaomi de prueba");
  assert.equal(await page.inputValue("#connect-stream"), "entrada");
  await page.getByRole("button", { name: "Probar visor" }).tap();
  await page.frameLocator("#camera-view iframe").getByText("Visor simulado de go2rtc", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Cerrar cámara" }).tap();
  await page.getByRole("button", { name: "Guardar dispositivo" }).tap();
  await page.getByRole("button", { name: "Editar Cámara Xiaomi de prueba" }).waitFor();
  assert.deepEqual(errors, []);
});

test("Conserva el foco al actualizar una tarjeta y permite probar una cámara en Demo",
  { timeout: 20000 }, async t => {
    const config = path.join(tmpdir(), `upic-browser-test-${process.pid}.json`);
    const server = spawn(process.env.PYTHON || "python",
      ["-B", "panel.py", "--config", config, "--demo", "--port", "0"],
      { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => server.kill());
    const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
    let updated = false;
    await page.route("**/api/panel", async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.devices.find(item => item.id === "luz-salon").on = updated;
      await route.fulfill({ response, json });
    });
    await page.goto(base);
    const toggle = page.getByRole("switch", { name: /Luz Yeelight/ });
    await toggle.focus();
    await toggle.evaluate(element => { window.toggleBefore = element; });
    updated = true;
    await page.evaluate(() => refresh());
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    assert.equal(await toggle.evaluate(el => el === window.toggleBefore && el === document.activeElement), true);

    await page.tap("#home-menu");
    await page.tap("#open-settings");
    await page.tap('[data-section="device-settings"]');
    await page.tap("#add-device");
    await page.tap('[data-device-kind="camera"]');
    await page.fill("#connect-label", "Cámara Xiaomi");
    await page.getByRole("button", { name: "Probar visor" }).tap();
    await page.getByText("Directo simulado · Modo Demo").waitFor();
  });

// Non-musical test signals. Never use a real microphone, external radio or API key.
function signal(kind, length = 20) {
  return Array.from({ length }, (_, n) => Float32Array.from({ length: 320 }, (_, i) =>
    kind === "quiet" ? 0 : 0.1 * Math.sin(2 * Math.PI * i *
      (kind === "wake" ? (n < length / 2 ? 400 : 2000) : 850) / 16000)));
}

function feed(detector, frames) {
  return frames.map(frame => detector.push(frame)).filter(Boolean);
}

test("La activación caduca, se cancela al reiniciar y solo entrega la orden posterior", async () => {
  const wake = [...signal("wake"), ...signal("quiet", 16)];
  const command = [...signal("other"), ...signal("quiet", 38)];
  const sample = feed(new Upic.Detector(), wake)[0].sample;
  const detector = new Upic.Detector([sample, sample, sample]);
  assert.equal(feed(detector, command)[0].type, "rejected");
  assert.equal(feed(detector, wake)[0].type, "wake");
  assert.equal(feed(detector, signal("quiet", 250))[0].type, "timeout");
  assert.equal(feed(detector, command)[0].type, "rejected");
  feed(detector, wake);
  detector.reset();
  assert.equal(feed(detector, command)[0].type, "rejected");
  const events = feed(detector, [...wake, ...command, ...command]);
  assert.deepEqual(events.map(event => event.type), ["wake", "command", "rejected"]);
  assert.deepEqual(events[1].speech, signal("other"));
  const wav = Buffer.from(await Upic.wav(events[1].speech).arrayBuffer());
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.equal(feed(detector, [...wake, ...signal("other", 410)])[1].speech.length, 400);
});

test("Recupera la escucha con ruido continuo sin activar al terminar una frase larga", () => {
  const wake = [...signal("wake"), ...signal("quiet", 16)];
  const sample = feed(new Upic.Detector(), wake)[0].sample;
  const detector = new Upic.Detector([sample, sample, sample]);
  const background = signal("other", 130).map(frame => frame.map(x => x * 0.2));
  assert.deepEqual(feed(detector, background), [{ type: "rejected" }]);
  assert.equal(feed(detector, wake)[0].type, "wake");
  detector.reset();
  assert.deepEqual(feed(detector, [...signal("other", 96), ...wake]), [{ type: "rejected" }]);
  assert.equal(feed(detector, [...signal("quiet", 100), ...wake])[0].type, "wake");
});

test("Upic en Chrome con micrófono simulado y AudioWorklet real", { timeout: 50000 }, async t => {
  const server = spawn(process.env.PYTHON || "python", ["-B", "panel.py", "--demo", "--port", "0"], {
    cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  const errors = [], sent = [];
  let available = false;
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/voice") return route.fulfill({ json: { available } });
    if (url.pathname === "/api/voice/key" && req.method() === "POST") {
      available = true;
      return route.fulfill({ json: { available, source: "settings" } });
    }
    if (req.method() === "POST") {
      sent.push({ path: url.pathname, data: req.postDataBuffer() });
      return route.fulfill({ json: { action: "volume", operation: "set", level: 37 } });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    window.micCount = 0;
    const mic = { deviceId: "test", label: "Prueba", kind: "audioinput" };
    navigator.mediaDevices.enumerateDevices = async () => [mic];
    navigator.mediaDevices.getUserMedia = async () => {
      window.micCount++;
      const track = Object.assign(new EventTarget(), {
        readyState: "live", getSettings: () => mic, stop() { this.readyState = "ended"; },
      });
      return { getAudioTracks: () => [track], getTracks: () => [track] };
    };
    // Inject on the capture clock so concurrent tests cannot desynchronise two audio contexts.
    AudioContext.prototype.createMediaStreamSource = function () {
      const context = this;
      const input = context.createGain();
      // A live microphone keeps delivering silent frames between utterances.
      const silence = context.createConstantSource();
      silence.offset.value = 0;
      silence.connect(input);
      silence.start();
      window.inject = async samples => {
        await context.resume();
        const source = context.createBufferSource();
        source.buffer = context.createBuffer(1, samples.length, 16000);
        source.buffer.copyToChannel(Float32Array.from(samples), 0);
        source.connect(input);
        return new Promise(resolve => {
          source.onended = () => resolve();
          source.start();
        });
      };
      return input;
    };
    window.speechSynthesis.speak = utterance => utterance.onend();
    HTMLMediaElement.prototype.play = async function () {};
    HTMLMediaElement.prototype.load = function () {};
  });
  const say = async kind => {
    const samples = signal(kind).flatMap(frame => [...frame]);
    await page.evaluate(data => window.inject(data), samples);
  };
  const waitMessage = async text => {
    try {
      await page.waitForFunction(value => document.getElementById("voice-message").textContent.includes(value), text);
    } catch (error) {
      t.diagnostic("Esperaba " + text + ". Estado de voz: " + await page.textContent("#voice-message"));
      throw error;
    }
  };
  await page.goto(base);
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.tap('[data-section="voice-settings"]');
  assert.equal(await page.evaluate(() => micCount), 0);
  await page.fill("#voice-word", "Taller");
  await page.locator("#voice-word").press("Enter");
  await waitMessage("Di solo «Taller»");
  for (const prompt of ["Muestra 1", "Muestra 2", "Patrón guardado"]) {
    await say("wake");
    await waitMessage(prompt);
  }
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("kenoby-uppic-voice-v2")).word), "Taller");
  await page.tap("#voice-test");
  await waitMessage("Prueba local");
  await say("wake");
  await waitMessage("reconocido");
  await page.tap("#voice-test");
  assert.equal(await page.locator("#voice-enabled").isDisabled(), true);
  assert.equal(await page.isChecked("#voice-enabled"), false);
  await page.fill("#voice-key", "clave-ficticia-de-prueba");
  await page.tap("#voice-key-save");
  await page.check("#voice-enabled");
  await waitMessage("Esperando «Taller»");
  await say("other");
  await page.waitForTimeout(900);
  assert.equal(sent.length, 0);
  await say("wake");
  await waitMessage("Te escucho");
  assert.equal(sent.length, 0);
  await say("other");
  await page.waitForFunction(() => document.getElementById("media-audio").volume === 0.37);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/api/voice/command");
  assert.equal(sent[0].data.toString("ascii", 0, 4), "RIFF");
  await page.tap("#voice-forget");
  assert.ok(await page.isDisabled("#voice-enabled"));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("kenoby-uppic-voice-v2")).templates), []);

  await t.test("Calendario local y confirmación de borrado", async () => {
    const action = operation => page.evaluate(operation => voiceCalendar({
      operation, day: "2027-01-02", time: "16:00", label: "Visita",
    }), operation);
    await action("add");
    assert.match(await action("add"), /ya figura/);
    assert.match(await action("read"), /16:00 Visita/);
    await page.evaluate(() => voiceCalendar({
      operation: "add", day: "2027-01-02", time: "15:00", label: "Visita",
    }));
    assert.match(await page.evaluate(() => voiceCalendar({
      operation: "remove", day: "2027-01-02", label: "Visita",
    })), /coincidencia única/);
    await action("open");
    assert.match(await page.textContent("#calendar-day-title"), /2027/);
    page.once("dialog", dialog => dialog.dismiss());
    assert.match(await action("remove"), /Cancelado/);
    assert.match(await action("read"), /Visita/);
    page.once("dialog", dialog => dialog.accept());
    await action("remove");
    const remaining = await action("read");
    assert.match(remaining, /15:00 Visita/);
    assert.doesNotMatch(remaining, /16:00/);
  });
  await t.test("Emisoras conocidas, parada y límites de volumen", async () => {
    const radio = operation => page.evaluate(operation =>
      multimedia.voiceRadio({ operation, target: "Rock FM" }), operation);
    assert.match(await radio("play"), /Rock FM/);
    assert.match(await radio("next"), /LOS40 Classic/);
    assert.match(await radio("previous"), /Rock FM/);
    assert.match(await radio("pause"), /pausa/);
    assert.match(await radio("resume"), /reanudada/);
    assert.match(await radio("stop"), /apagada/);
    const volume = operation => page.evaluate(operation => multimedia.voiceVolume({ operation, level: 75 }), operation);
    assert.match(await volume("up"), /100 %/);
    assert.match(await volume("mute"), /silenciado/);
    assert.match(await volume("unmute"), /100 %/);
    assert.match(await volume("down"), /25 %/);
    assert.match(await volume("down"), / 0 %/);
  });
  assert.deepEqual(errors, []);
});
