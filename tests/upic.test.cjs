const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { tmpdir } = require("node:os");
const { mkdtemp, writeFile, rm, rmdir } = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { chromium } = require("playwright");
const Upic = require("../upic.js");

async function fetchPanelRoute(route) {
  try {
    return await route.fetch();
  } catch (error) {
    if (!/\b(?:ECONNREFUSED|ECONNRESET)\b/.test(error.message)) throw error;
    await route.abort().catch(() => {});
    return null;
  }
}

test("El reloj conserva alarmas, agenda citas y avisa de recordatorios guardados", { timeout: 25000 }, async t => {
  const config = path.join(tmpdir(), `upic-clock-browser-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(7500);
  await page.clock.install({ time: new Date(2030, 0, 10, 9, 0) });
  await page.goto(base);
  await page.tap("#open-clock");
  await page.getByRole("button", { name: "Alarmas", exact: true, pressed: true }).waitFor();
  await page.tap("#new-alarm");
  await page.fill("#alarm-time", "09:01");
  await page.fill("#alarm-label", "Abrir taller");
  await page.getByRole("button", { name: "Añadir alarma", exact: true }).tap();
  await page.locator("#alarm-list").getByText("Abrir taller").waitFor();
  assert.equal(await page.locator("#next-alarm-time").textContent(), "09:01");
  await page.getByRole("button", { name: "Calendario", exact: true }).tap();
  await page.fill("#calendar-event-title", "Visita");
  await page.fill("#calendar-event-time", "12:30");
  await page.getByRole("button", { name: "Añadir al calendario", exact: true }).tap();
  await page.locator("#calendar-events").getByText("Visita", { exact: true }).waitFor();
  assert.equal(await page.locator("#calendar-events").getByText("12:30", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "Mes siguiente" }).tap();
  await page.getByRole("button", { name: "Hoy", exact: true }).tap();
  const addReminder = page.getByRole("button", { name: "Añadir recordatorio", exact: true });
  const action = await addReminder.boundingBox();
  const clockWindow = await page.locator("#clock-tools").boundingBox();
  assert.ok(action.y + action.height <= clockWindow.y + clockWindow.height);
  await addReminder.tap();
  assert.equal(await page.inputValue("#reminder-day"), "2030-01-10");
  await page.fill("#reminder-title", "Revisar el correo");
  await page.fill("#reminder-time", "09:02");
  await page.getByRole("button", { name: "Guardar recordatorio", exact: true }).tap();
  await page.getByText("Recordatorio guardado.", { exact: true }).waitFor();
  await page.reload();
  await page.tap("#open-clock");
  await page.getByRole("button", { name: "Recordatorios", exact: true }).tap();
  await page.locator("#reminder-list").getByText("Revisar el correo", { exact: true }).waitFor();
  await page.clock.fastForward(60_000);
  await page.locator("#alarm-alert-items").getByText("09:01 · Abrir taller", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Silenciar", exact: true }).tap();
  await page.clock.fastForward(60_000);
  await page.locator("#alarm-alert-items").getByText("09:02 · Revisar el correo", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Silenciar", exact: true }).tap();
  await page.locator("#reminder-list").getByText(/Avisado/).waitFor();
  assert.equal(await page.locator("#alarm-alert").isVisible(), false);
});

test("Cada espacio muestra hasta 15 tarjetas compactas en pantalla ancha y 8 en estrecha", { timeout: 20000 }, async t => {
  const config = path.join(tmpdir(), `upic-grid-browser-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 565 }, hasTouch: true });
  await page.addInitScript(() => {
    const cards = ["luz-salon", "weather", "camera:entrada", "enchufe-mesa", "luz-taller", "enchufe-impresora",
      "luz-oficina", "app:multimedia", "app:youtube", "app:spotify", "app:amazon", "app:radio",
      "enchufe-monitor", "scene:cine", "scene:salir", "app:local"];
    localStorage.setItem("kenoby-uppic-layout-v1", JSON.stringify({
      current: "casa", spaces: [{ id: "casa", label: "Casa", cards }],
      weather: { enabled: true, place: { name: "Jaén", latitude: 37.77, longitude: -3.79 } },
      sceneItems: [{ id: "scene:cine", label: "Cine" }, { id: "scene:salir", label: "Salir" }],
    }));
  });
  await page.goto(base);
  const cards = page.locator("#cards .card");
  await cards.nth(14).waitFor();
  assert.equal(await cards.count(), 15);
  const grid = page.locator("#cards[data-condensed]");
  assert.equal(await grid.evaluate(el => el.style.getPropertyValue("--columns")), "3");
  assert.equal(await grid.evaluate(el => el.style.getPropertyValue("--rows")), "5");
  assert.equal(await cards.first().evaluate(el => getComputedStyle(el).flexDirection), "row");
  assert.equal(await cards.first().getByRole("switch").isVisible(), true);
  const camera = page.locator("#cards .camera-card");
  assert.equal(await camera.getByRole("button", { name: /Ver directo/ }).locator(".card-action-icon").isVisible(), true);
  assert.equal(await camera.locator(".camera-preview-toggle").isVisible(), false);
  const weather = page.locator("#cards .weather-card");
  await weather.locator(".weather-now").getByText("22°").waitFor();
  assert.equal(await weather.locator(".weather-days").isVisible(), false);
  await weather.getByRole("button").tap();
  assert.equal(await page.locator("#weather-detail-days .weather-day").count(), 5);
  await page.getByRole("button", { name: "Cerrar previsión" }).tap();
  await page.getByRole("button", { name: "Página 2 de 2" }).tap();
  assert.equal(await cards.count(), 1);
  await cards.first().getByText("Local y USB").waitFor();
  await page.getByRole("button", { name: "Página 1 de 2" }).tap();

  await page.setViewportSize({ width: 390, height: 400 });
  await page.waitForFunction(() => document.querySelectorAll("#cards .card").length === 8);
  assert.ok(await grid.evaluate(el => el.scrollHeight > el.clientHeight));
  await cards.nth(7).scrollIntoViewIfNeeded();
  assert.ok(await grid.evaluate(el => el.scrollTop > 0));
  await page.getByRole("button", { name: "Página 2 de 2" }).tap();
  assert.equal(await cards.count(), 8);
  assert.equal(await grid.evaluate(el => el.scrollTop), 0);
  await cards.first().getByText("YouTube").waitFor();
});

test("Recupera todos los espacios locales y su orden al volver a una sola lista", { timeout: 20000 }, async t => {
  const config = path.join(tmpdir(), `upic-space-migration-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    const key = "kenoby-uppic-layout-v1";
    if (localStorage.getItem(key)) return;
    const office = { id: "office", label: "Mi oficina", cards: ["enchufe-mesa", "luz-salon"] };
    const garage = { id: "garage", label: "Garaje", cards: ["enchufe-impresora"] };
    localStorage.setItem(key, JSON.stringify({
      current: "garage", spaces: [garage],
      homes: [
        { id: "local-home", spaces: [office] },
        { id: "field", spaces: [garage] },
        { id: "remote", port: 8081, peer: "simulated" },
      ],
    }));
    localStorage.setItem("upic-home-read-remote", "{}");
  });
  await page.goto(base);
  const tabs = page.locator("#spaces");
  await tabs.getByRole("button", { name: "Garaje", exact: true, pressed: true }).waitFor();
  await page.locator("#cards").getByText("Enchufe · Impresora", { exact: true }).waitFor();
  assert.deepEqual(await tabs.getByRole("button").allTextContents(), ["Mi oficina", "Garaje"]);
  await tabs.getByRole("button", { name: "Mi oficina", exact: true }).tap();
  await page.reload();
  await page.locator("#cards .card-title").nth(1).waitFor();
  assert.deepEqual(await page.locator("#cards .card-title").allTextContents(), ["Enchufe · Mesa", "Luz Yeelight · Salón"]);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("kenoby-uppic-layout-v1")).homes), undefined);
  assert.equal(await page.evaluate(() => localStorage.getItem("upic-home-read-remote")), null);
  assert.equal((await page.request.get(base + "/api/homes/local")).status(), 404);
});

test("Crea, prueba y edita una escena visual con brillo y dos espacios", { timeout: 25000 }, async t => {
  const config = path.join(tmpdir(), `upic-scenes-demo-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const openScenes = async () => {
    await page.tap("#home-menu");
    await page.tap("#open-settings");
    await page.getByRole("button", { name: "Escenas", exact: true }).tap();
  };
  await page.goto(base);
  await page.locator("#spaces").getByRole("button", { name: "Taller", exact: true }).waitFor();
  await openScenes();
  await page.getByRole("button", { name: "Nueva escena" }).tap();
  await page.fill("#scene-name", "Cine");
  await page.locator("#scene-icon-options").getByText("Cine", { exact: true }).tap();
  await page.selectOption("#scene-device", "luz-salon");
  await page.getByRole("button", { name: "Añadir equipo" }).tap();
  await page.getByRole("button", { name: "Ajustes de luz" }).tap();
  await page.getByRole("checkbox", { name: "Ajustar brillo" }).check();
  await page.getByRole("slider", { name: "Brillo de la escena" }).fill("35");
  await page.selectOption("#scene-device", "enchufe-mesa");
  await page.getByRole("button", { name: "Añadir equipo" }).tap();
  await page.getByRole("button", { name: "Apagar Enchufe · Mesa", exact: true }).tap();
  await page.locator("#scene-spaces").getByRole("checkbox", { name: "Taller", exact: true }).check();
  await page.check("#scene-in-dock");
  await page.getByRole("button", { name: "Guardar escena" }).tap();
  const preview = page.locator("#scene-list .scene-preview");
  await preview.getByText("Encender · 35 %", { exact: true }).waitFor();
  await preview.getByText("Apagar", { exact: true }).waitFor();
  assert.equal(await preview.locator(".scene-badge use").getAttribute("href"), "#icon-film");
  const applied = page.waitForRequest(item => item.url().endsWith("/api/light") && item.method() === "POST");
  await preview.getByRole("button", { name: "Probar escena Cine" }).tap();
  assert.equal((await applied).postDataJSON().value, 35);
  await page.getByText("Escena «Cine» activada.", { exact: true }).waitFor();

  await page.reload();
  await openScenes();
  await preview.getByRole("button", { name: "Editar escena Cine" }).tap();
  assert.equal(await page.locator("#scene-spaces").getByRole("checkbox", { name: "Taller", exact: true }).isChecked(), true);
  assert.equal(await page.isChecked("#scene-in-dock"), true);
  assert.equal(await page.getByRole("radio", { name: "Cine", exact: true }).isChecked(), true);
  await page.getByRole("button", { name: "Volver a Escenas" }).tap();
  await preview.getByText("Encender · 35 %", { exact: true }).waitFor();
});

test("El monitor de recursos muestra las cuatro tarjetas, componentes y lecturas actualizadas", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-system-monitor-"));
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", path.join(directory, "config.json"), "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(7500);
  let readings = 0;
  await page.route("**/api/system", async route => {
    const response = await route.fetch();
    const info = await response.json();
    if (++readings > 1) {
      info.cpu_usage = 12;
      info.cpu_temperature = null;
    }
    await route.fulfill({ response, json: info });
  });
  await page.goto(base);
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.getByRole("button", { name: "Información de la Pi" }).tap();
  const cards = page.locator(".resource-card");
  await cards.getByText("46 °C", { exact: true }).waitFor();
  assert.deepEqual(await cards.locator("strong").allTextContents(), ["8 %", "920 MiB / 4 GiB", "5,2 GB / 32 GB", "46 °C"]);
  await page.locator("#system-components").getByText("ARM Cortex-A72", { exact: true }).waitFor();
  await page.locator("#system-components").getByText("Micrófono USB", { exact: true }).waitFor();
  await cards.getByText("12 %", { exact: true }).waitFor();
  const temperature = cards.filter({ hasText: "Temperatura" });
  assert.equal(await temperature.locator("meter").isVisible(), false);
  await temperature.getByText("No disponible", { exact: true }).waitFor();
});

test("Previsualiza y conserva los temas y el fondo de Apariencia", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-appearance-"));
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", path.join(directory, "config.json"), "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const openAppearance = async () => {
    await page.tap("#home-menu");
    await page.tap("#open-settings");
    await page.getByRole("button", { name: "Apariencia", exact: true }).tap();
  };
  const root = page.locator("html");
  const preview = page.locator("#appearance-preview");
  const save = page.getByRole("button", { name: "Guardar apariencia" });
  await page.goto(base);
  await openAppearance();
  await page.getByRole("radio", { name: "Claro" }).check();
  assert.equal(await preview.getAttribute("data-theme"), "light");
  assert.equal(await root.getAttribute("data-theme"), "dark");
  await save.tap();
  assert.equal(await root.getAttribute("data-theme"), "light");
  await page.getByRole("radio", { name: "Oscuro" }).check();
  await page.getByRole("button", { name: "Cerrar Ajustes" }).tap();
  assert.equal(await root.getAttribute("data-theme"), "light");
  await openAppearance();
  await page.getByRole("radio", { name: "Personalizado" }).check();
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#appearance-file").setInputFiles({
    name: "fondo.png", mimeType: "image/png", buffer: Buffer.from(image, "base64"),
  });
  await page.locator("#appearance-preview[data-wallpaper]").waitFor();
  await page.locator("#appearance-focus-x").fill("75");
  await page.locator("#appearance-shade").fill("48");
  assert.equal(await preview.evaluate(el => el.style.getPropertyValue("--wallpaper-focus")), "75% 50%");
  await page.getByRole("slider", { name: "Transparencia de las tarjetas" }).fill("45");
  assert.equal(await preview.evaluate(el => el.style.getPropertyValue("--card-transparency")), "45%");
  assert.equal(await root.getAttribute("data-wallpaper"), null);
  await save.tap();
  await page.reload();
  await page.locator('html[data-theme="custom"][data-wallpaper]').waitFor();
  assert.equal(await root.evaluate(el => el.style.getPropertyValue("--card-transparency")), "45%");
  assert.equal(await root.evaluate(el => el.style.getPropertyValue("--wallpaper-shade")), "48%");
  await openAppearance();
  await page.getByRole("button", { name: "Quitar fondo" }).tap();
  assert.equal(await preview.getAttribute("data-wallpaper"), null);
  assert.notEqual(await root.getAttribute("data-wallpaper"), null);
  await save.tap();
  assert.equal(await root.getAttribute("data-wallpaper"), null);
  await page.selectOption("#appearance-background", "ambient");
  await page.selectOption("#appearance-ambient-sample", "dusk");
  assert.equal(await preview.getAttribute("data-ambient"), "dusk");
  assert.equal(await root.getAttribute("data-ambient"), null);
  await page.clock.setFixedTime(new Date(2030, 0, 10, 12, 0));
  await save.tap();
  assert.equal(await root.getAttribute("data-ambient"), "day");
  await page.reload();
  assert.equal(await root.getAttribute("data-ambient"), "day");
});

test("Activa el tiempo desde Reloj, conserva sus espacios y muestra los cinco días", { timeout: 20000 }, async t => {
  const config = path.join(tmpdir(), `upic-weather-browser-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.goto(base);
  await page.getByRole("button", { name: "Oficina", exact: true }).waitFor();
  const weather = page.locator("#cards .weather-card");
  assert.equal(await weather.count(), 0);
  await page.tap("#open-clock");
  await page.getByRole("button", { name: "Tiempo", exact: true }).tap();
  await page.fill("#weather-query", "Valencia");
  await page.locator("#weather-search").getByRole("button", { name: "Buscar" }).tap();
  await page.locator("#weather-places option", { hasText: "Valencia" }).waitFor({ state: "attached" });
  const weatherSpaces = page.locator("#weather-spaces");
  await weatherSpaces.getByRole("checkbox", { name: "Casa", exact: true }).uncheck();
  await weatherSpaces.getByRole("checkbox", { name: "Oficina", exact: true }).check();
  await page.tap("#save-weather");
  await page.getByText("Tarjeta guardada.").waitFor();
  await page.getByRole("button", { name: "Cerrar reloj" }).tap();
  assert.equal(await weather.count(), 0);
  await page.getByRole("button", { name: "Oficina", exact: true }).tap();
  await weather.getByText("Demo · 5 días").waitFor();
  assert.equal(await weather.locator(".card-title").textContent(), "Valencia");
  assert.equal(await weather.locator(".weather-day").count(), 5);
  await page.locator('#cards .light-card[data-on="true"]').waitFor();
  const surfaces = () => page.locator("#cards .card").evaluateAll(cards => cards.map(card => {
    const { backgroundColor, backgroundImage, boxShadow, borderRadius } = getComputedStyle(card);
    return { backgroundColor, backgroundImage, boxShadow, borderRadius };
  }));
  const opaque = await surfaces();
  assert.equal(opaque.length, 3);
  assert.ok(opaque.every(surface => surface.backgroundImage === "none"));
  assert.ok(opaque.every(surface => JSON.stringify(surface) === JSON.stringify(opaque[0])));
  await page.evaluate(() => document.documentElement.style.setProperty("--card-transparency", "60%"));
  const translucent = await surfaces();
  assert.ok(translucent.every(surface => JSON.stringify(surface) === JSON.stringify(translucent[0])));
  assert.match(translucent[0].backgroundColor, /\/ 0\.4\)$/);
  const dayStyles = await weather.locator(".weather-day").evaluateAll(days => days.map(day => {
    const { boxShadow, backgroundColor } = getComputedStyle(day);
    return { boxShadow, backgroundColor };
  }));
  assert.ok(dayStyles.every(style => style.boxShadow === "none" && style.backgroundColor === dayStyles[0].backgroundColor));
  assert.equal(await weather.locator("button").evaluate(el => getComputedStyle(el).opacity), "1");
  assert.match(await page.locator("#home-menu").evaluate(el => getComputedStyle(el).backgroundColor), /\/ 0\.4\)$/);
  assert.equal(await weather.locator(".weather-now strong").textContent(), "22°");
  const thirdDay = weather.locator(".weather-day").nth(2);
  assert.equal(await thirdDay.locator(".weather-high").textContent(), "19°");
  assert.equal(await thirdDay.locator(".weather-low").textContent(), "13°");
  assert.equal(await thirdDay.locator(".weather-rain-chance").textContent(), "80%");
  assert.equal(await thirdDay.locator(".weather-range").isVisible(), true);
  await page.setViewportSize({ width: 360, height: 720 });
  await thirdDay.getByText("80%").waitFor();
  assert.equal(await thirdDay.locator(".weather-range").isVisible(), false);
  const firstDay = await weather.locator(".weather-day").first().boundingBox();
  const fourthDay = await weather.locator(".weather-day").nth(3).boundingBox();
  assert.ok(fourthDay.y >= firstDay.y + firstDay.height);
  await page.setViewportSize({ width: 800, height: 480 });
  await weather.getByRole("button").tap();
  await page.getByText("Datos de demostración.", { exact: false }).waitFor();
  assert.equal(await page.locator("#weather-title").textContent(), "Valencia");
  assert.equal(await page.locator("#weather-current").textContent(), "22° · Despejado · Humedad 48 % · Viento 11 km/h");
  assert.equal(await page.locator("#weather-current use").getAttribute("href"), "#icon-sun");
  assert.equal(await page.locator("#weather-detail-days .weather-day").count(), 5);
  const detailDay = page.locator("#weather-detail-days .weather-day").nth(2);
  assert.equal(await detailDay.locator(".weather-rain-chance").textContent(), "80%");
  assert.equal(await detailDay.locator(".weather-range").isVisible(), true);
  await page.reload();
  await weather.getByText("Demo · 5 días").waitFor();
  await weather.getByRole("button").tap();
  await page.tap("#configure-weather");
  await page.uncheck("#weather-enabled");
  await page.tap("#save-weather");
  await page.getByText("Tarjeta desactivada.").waitFor();
  assert.equal(await weather.count(), 0);
});

test("Muestra la batería y consume el primer toque al salir del reposo", { timeout: 20000 }, async t => {
  const config = path.join(tmpdir(), `upic-energy-browser-${process.pid}.json`);
  const server = spawn(process.env.PYTHON || "python",
    ["-B", "panel.py", "--demo", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.route("**/api/network", route => route.fulfill({ json: { wifi: false, ethernet: true } }));
  await page.goto(base);
  const wifi = page.locator('#network-wifi[data-state="off"]');
  const ethernet = page.locator('#network-ethernet[data-state="on"]');
  await wifi.waitFor();
  await ethernet.waitFor();
  const dot = locator => locator.evaluate(el => getComputedStyle(el, "::after").backgroundColor);
  assert.equal(await dot(wifi), "rgba(0, 0, 0, 0)");
  assert.equal(await dot(ethernet), await ethernet.locator("svg").evaluate(el => getComputedStyle(el).color));
  await page.getByRole("button", { name: /Batería 76/ }).tap();
  await page.selectOption("#screen-timeout", "1");
  await page.tap("#try-screen-sleep");
  await page.locator("#screen-sleep").waitFor();
  await page.tap("#wake-screen");
  await page.locator("#screen-sleep").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#settings").isVisible(), true);
  await page.getByRole("button", { name: "Cerrar Ajustes" }).tap();
  await page.reload();
  await page.clock.fastForward(61_000);
  await page.locator("#screen-sleep").waitFor();
  const clock = await page.locator("#open-clock").boundingBox();
  await page.touchscreen.tap(clock.x + clock.width / 2, clock.y + clock.height / 2);
  await page.locator("#screen-sleep").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#clock-tools").isVisible(), false);
  await page.tap("#open-clock");
  assert.equal(await page.locator("#clock-tools").isVisible(), true);
});

test("Busca y añade un Shelly, distingue la desconexión y muestra las funciones de Tuya", { timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-shelly-browser-"));
  const config = path.join(directory, "config.json");
  const state = path.join(directory, "device-state.txt");
  await writeFile(config, '{"devices":[],"sensors":[]}');
  await writeFile(state, "metered");
  const fixture = `
import sys
from pathlib import Path
from integrations import shelly, tuya
from panel import main

state_file = Path(sys.argv[sys.argv.index('--config') + 1]).with_name('device-state.txt')
shelly.discover = lambda demo: [{'host': '192.168.10.50', 'channel': 1, 'label': 'Shelly de prueba', 'model': 'Shelly Gen3'}]
def rpc(host, method, params=None, secrets=None):
    if method == 'Shelly.GetDeviceInfo':
        return {'model': 'Shelly Gen3', 'gen': 3}
    assert host == '192.168.10.50' and params['id'] == 1
    state = state_file.read_text()
    if state == 'plain':
        return {'output': False}
    if state == 'offline':
        raise TimeoutError()
    return {'output': True, 'apower': 42.5, 'aenergy': {'total': 1360}}
shelly.rpc = rpc
tuya.discover = lambda demo: [{'host': '192.168.10.70', 'device_id': 'energeeks-test', 'version': '3.4', 'label': 'Energeeks de prueba'}]
class Plug:
    def status(self):
        return {'dps': {'1': True, '19': 425, '20': 2301}}
tuya.client = lambda config, secrets: Plug()
main()
`;
  const server = spawn(process.env.PYTHON || "python", ["-B", "-c", fixture, "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  t.after(async () => {
    await browser?.close();
    const closed = once(server, "close");
    if (server.kill()) await closed;
    for (const name of ["config.json", "device-state.txt", ".sensor-history.sqlite3", ".sensor-history.sqlite3-journal"]) {
      await rm(path.join(directory, name), { force: true });
    }
    await rmdir(directory);
  });
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.goto(base);
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.tap('[data-section="device-settings"]');
  await page.tap("#add-device");
  await page.tap('[data-device-kind="plug"]');
  await page.getByLabel("Método de conexión", { exact: true }).selectOption("shelly");
  await page.tap('#manual-device-form button[type="submit"]');
  await page.getByRole("button", { name: "Buscar IP en la red" }).tap();
  await page.getByRole("button", { name: "Usar IP 192.168.10.50" }).tap();
  assert.equal(await page.inputValue("#connect-channel"), "1");
  const save = page.getByRole("button", { name: "Guardar dispositivo" });
  assert.equal(await save.isDisabled(), true);
  await page.getByRole("button", { name: "Probar conexión" }).tap();
  await page.locator(".device-preview").getByText("Encendido y apagado", { exact: true }).waitFor();
  await page.locator(".device-preview").getByText("Consumo acumulado", { exact: true }).waitFor();
  await page.fill("#connect-label", "Shelly de prueba editado");
  assert.equal(await page.locator(".device-preview").isVisible(), false);
  assert.equal(await save.isDisabled(), true);
  await page.fill("#connect-label", "Shelly de prueba");
  await page.getByRole("button", { name: "Probar conexión" }).tap();
  await save.tap();
  await page.getByRole("button", { name: "Editar Shelly de prueba" }).waitFor();
  await page.locator("#settings").getByRole("button", { name: "Cerrar Ajustes", exact: true }).tap();
  const card = page.getByRole("button", { name: "Controles de Shelly de prueba" });
  const deviceId = await card.getAttribute("data-id");
  const query = new URLSearchParams({ id: deviceId, metric: "total", period: "day" });
  let samples = [];
  for (let attempt = 0; attempt < 20 && !samples.length; attempt++) {
    const response = await page.request.get(base + "/api/energy/history?" + query);
    samples = (await response.json()).points ?? [];
    if (!samples.length) await delay(200);
  }
  assert.ok(samples.length, "El historial comienza al guardar el dispositivo");
  await card.tap();
  await page.getByText("42,5 W", { exact: true }).waitFor();
  await page.locator("#history-chart").waitFor();
  const week = page.waitForResponse(response => response.url().includes("/api/energy/history") && response.url().includes("period=week"));
  await page.getByRole("button", { name: "7 días" }).tap();
  assert.equal((await (await week).json()).unit, "kWh");
  await page.locator("#history-chart").waitFor();
  await writeFile(state, "plain");
  await page.getByRole("button", { name: "Actualizar lecturas" }).tap();
  await page.getByText("Conectado. Sin mediciones de consumo disponibles.").waitFor();
  assert.equal(await page.locator("#plug-power").isEnabled(), true);
  await writeFile(state, "offline");
  await page.getByRole("button", { name: "Actualizar lecturas" }).tap();
  await page.getByText("Sin conexión. El dispositivo no respondió.").waitFor();
  assert.equal(await page.locator("#device-energy-empty").isVisible(), false);
  assert.equal(await page.locator("#plug-power").isDisabled(), true);
  await writeFile(state, "metered");
  await page.getByRole("button", { name: "Reintentar conexión" }).tap();
  await page.getByText("42,5 W", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Cerrar ficha" }).tap();
  await page.tap("#home-menu");
  await page.tap("#open-settings");
  await page.tap('[data-section="device-settings"]');
  await page.tap("#add-device");
  await page.tap('[data-device-kind="plug"]');
  await page.getByLabel("Método de conexión", { exact: true }).selectOption("tuya");
  await page.tap('#manual-device-form button[type="submit"]');
  await page.getByRole("button", { name: "Buscar IP en la red" }).tap();
  await page.getByRole("button", { name: "Usar IP 192.168.10.70" }).tap();
  assert.equal(await page.inputValue("#connect-device_id"), "energeeks-test");
  assert.equal(await page.inputValue("#connect-version"), "3.4");
  await page.fill("#connect-local_key", "test-local-key!!");
  await page.getByRole("button", { name: "Probar conexión" }).tap();
  await page.locator(".device-preview").getByText("Potencia actual", { exact: true }).waitFor();
  await page.locator(".device-preview").getByText("Tensión", { exact: true }).waitFor();
  assert.equal(await page.locator(".device-preview").getByText("Consumo acumulado", { exact: true }).count(), 0);
});

test("La cabecera guarda sus lecturas por separado de las tarjetas de los espacios", { timeout: 25000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "upic-header-sensors-"));
  const config = path.join(directory, "config.json");
  await writeFile(path.join(directory, "readings.json"), '{"temperature":15.5,"humidity":42}');
  await writeFile(config, JSON.stringify({ devices: [], spaces: [
    { id: "casa", label: "Casa", cards: ["sensor-ble"] },
    { id: "taller", label: "Taller", cards: ["sensor-ble"] },
  ], sensors: [
    { id: "exterior", label: "Exterior", unit: "°C", icon: "cloud", demo_value: 10 },
    { id: "temperature", label: "Salón · Temperatura", unit: "°C", icon: "home",
      driver: "json", file: "readings.json", key: "temperature" },
    { id: "humidity", label: "Salón · Humedad", unit: "%", icon: "drop",
      driver: "json", file: "readings.json", key: "humidity" },
  ] }));
  const server = spawn(process.env.PYTHON || "python", ["-B", "panel.py", "--config", config, "--port", "0"],
    { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  let browser;
  let page;
  t.after(async () => {
    await page?.unrouteAll({ behavior: "wait" });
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
  page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  await page.route("**/api/panel", async route => {
    const response = await fetchPanelRoute(route);
    if (!response) return;
    const json = await response.json();
    json.devices.push({ id: "sensor-ble", label: "Sensor del taller", kind: "sensor",
      cardType: { icon: "bluetooth", view: "sensor" } });
    json.sensors.push({ id: "sensor-ble:temperature", label: "Sensor del taller · Temperatura",
      device_id: "sensor-ble", unit: "°C", value: 21, icon: "home" });
    await route.fulfill({ response, json });
  });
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
    options.map(option => option.value)), ["", "temperature", "humidity", "sensor-ble:temperature"]);
  await page.selectOption("#header-sensor-source", "temperature");
  assert.equal(await page.locator("#header-sensor-card").isVisible(), false);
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
  await page.tap("#add-header-sensor");
  await page.selectOption("#header-sensor-source", "sensor-ble:temperature");
  const placement = page.getByRole("group", { name: "Mostrar tarjeta en" });
  const house = placement.getByRole("checkbox", { name: "Casa" });
  const workshop = placement.getByRole("checkbox", { name: "Taller" });
  assert.equal(await house.isChecked(), true);
  assert.equal(await workshop.isChecked(), true);
  await house.uncheck();
  await page.tap("#save-header-sensor");
  await page.reload();
  await page.locator("#sensors button").getByText("21 °C").waitFor();
  const sensorCard = page.getByRole("button", { name: "Controles de Sensor del taller" });
  assert.equal(await sensorCard.count(), 0);
  await page.getByRole("button", { name: "Taller", exact: true }).tap();
  await sensorCard.waitFor();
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
  await page.getByRole("button", { name: "Conexiones compartidas", exact: true }).tap();
  await page.getByRole("heading", { name: "Conexiones compartidas", exact: true }).waitFor();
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
  const enableMonitor = page.getByLabel("Activar monitor de cámaras");
  const openMonitor = page.getByRole("button", { name: "Monitor de cámaras", exact: true });
  assert.equal(await openMonitor.isDisabled(), true);
  await enableMonitor.check();
  const monitorOpened = page.waitForEvent("popup");
  await openMonitor.tap();
  const monitor = await monitorOpened;
  await monitor.getByRole("heading", { name: "Cámara Xiaomi de prueba" }).waitFor();
  await monitor.getByRole("button", { name: "Iniciar directo" }).click();
  await monitor.frameLocator("#monitor-cameras iframe").getByText("Visor simulado de go2rtc", { exact: false }).waitFor();
  await monitor.getByRole("button", { name: "Actualizar cámaras" }).click();
  assert.equal(await monitor.locator("#monitor-cameras iframe").count(), 1);
  const monitorClosed = monitor.waitForEvent("close");
  await enableMonitor.uncheck();
  await monitorClosed;
  assert.equal(await openMonitor.isDisabled(), true);
  const steps = [];
  await page.route("**/api/cameras/ptz**", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { directions: ["left", "right"] } });
    steps.push(route.request().postDataJSON().direction);
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: "Ver directo de Cámara Xiaomi de prueba", exact: true }).tap();
  const movement = page.getByRole("group", { name: "Movimiento de la cámara" });
  await movement.waitFor();
  const overlay = await movement.boundingBox();
  const video = await page.locator("#camera-view iframe").boundingBox();
  assert.ok(overlay.y + overlay.height < video.y + video.height * 0.7);
  assert.equal(await movement.evaluate(element => getComputedStyle(element).pointerEvents), "none");
  assert.equal(await movement.getByRole("button").first().evaluate(element => getComputedStyle(element).backgroundColor),
    "rgba(10, 23, 38, 0.55)");
  const step = page.waitForResponse(response => response.url().endsWith("/api/cameras/ptz") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Mover a la izquierda" }).tap();
  await step;
  assert.deepEqual(steps, ["left"]);
  assert.equal(await page.getByRole("button", { name: "Mover arriba" }).count(), 0);
  await page.getByRole("button", { name: "Detener directo" }).tap();
  assert.equal(await page.getByRole("group", { name: "Movimiento de la cámara" }).count(), 0);
  await page.getByRole("button", { name: "Cerrar cámara" }).tap();
  assert.deepEqual(errors, []);
});

test("Conserva el foco al actualizar una tarjeta y permite probar una cámara en Demo",
  { timeout: 20000 }, async t => {
    const config = path.join(tmpdir(), `upic-browser-test-${process.pid}.json`);
    const server = spawn(process.env.PYTHON || "python",
      ["-B", "panel.py", "--config", config, "--demo", "--port", "0"],
      { cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
    let browser;
    let page;
    t.after(async () => {
      await page?.unrouteAll({ behavior: "wait" });
      await browser?.close();
      const closed = once(server, "close");
      if (server.kill()) await closed;
    });
    const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
    page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
    let updated = false;
    await page.route("**/api/panel", async route => {
      const response = await fetchPanelRoute(route);
      if (!response) return;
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

    await page.getByRole("button", { name: /Controles de Luz Yeelight/ }).tap();
    await page.getByLabel("Brillo").waitFor();
    assert.equal(await page.locator(".light-hero").getByRole("button", { name: "Apagar luz" }).count(), 1);
    assert.deepEqual(await page.locator(".light-primary-controls label").allTextContents(),
      ["Brillo", "Temperatura de color", "Color actual"]);
    assert.match(await page.getByLabel("Brillo").evaluate(el => el.style.getPropertyValue("--brightness-fill")), /%$/);
    const bars = await page.locator(".light-bars").boundingBox();
    const color = page.getByLabel("Color actual", { exact: true });
    const colorPicker = await color.boundingBox();
    assert.ok(colorPicker.x >= bars.x + bars.width);
    assert.ok(colorPicker.height > 50);
    const swatch = page.locator(".light-color-picker");
    const swatchBounds = await swatch.boundingBox();
    assert.ok(colorPicker.width >= swatchBounds.width - 2);
    assert.equal(await color.inputValue(), "#ffd19a");
    assert.equal(await page.locator(".light-color-value").textContent(), "#FFD19A");
    assert.equal(await swatch.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 209, 154)");
    await color.fill("#2266cc");
    await page.waitForFunction(() =>
      getComputedStyle(document.querySelector(".light-color-picker")).backgroundColor === "rgb(34, 102, 204)");
    assert.equal(await page.locator(".light-color-value").textContent(), "#2266CC");
    const favorites = page.getByRole("group", { name: "Colores preferidos" });
    await page.getByRole("button", { name: "Guardar color", exact: true }).tap();
    await favorites.getByRole("button", { name: "#2266CC", exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("kenoby-uppic-layout-v1")).favoriteLightColors),
      ["#2266cc"]);
    await favorites.getByRole("button", { name: "Blanco", exact: true }).tap();
    await page.getByText("#FFFFFF", { exact: true }).waitFor();
    assert.equal(await favorites.getByRole("button", { name: "Blanco" }).getAttribute("aria-pressed"), "true");
    for (const [name, value] of [["Cálida", "2700"], ["Neutra", "4000"], ["Fría", "6500"]]) {
      const response = page.waitForResponse(item => item.url().endsWith("/api/light") && item.request().method() === "POST");
      await favorites.getByRole("button", { name, exact: true }).tap();
      const applied = await response;
      assert.equal(applied.request().postDataJSON().setting, "temperature");
      await page.getByText(value + " K", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("Temperatura de color").inputValue(), value);
    }
    await favorites.getByRole("button", { name: "#2266CC", exact: true }).tap();
    await page.getByRole("button", { name: "Quitar color", exact: true }).tap();
    assert.equal(await favorites.getByRole("button", { name: "#2266CC", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Cerrar ficha" }).tap();
    const lightCard = page.locator(".light-card").filter({ has: toggle });
    assert.equal(await lightCard.innerText(), "Luz Yeelight · Salón");
    const cameraCard = page.locator(".camera-card");
    const cameraMedia = cameraCard.locator(".camera-card-media");
    assert.equal(await cameraMedia.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
    assert.equal(await cameraCard.locator(".camera-card-preview").isVisible(), false);
    const iconPosition = await cameraMedia.boundingBox();
    const namePosition = await cameraCard.locator(".card-title").boundingBox();
    assert.ok(Math.abs((iconPosition.x + iconPosition.width / 2) - (namePosition.x + namePosition.width / 2)) < 2);
    await page.getByRole("button", { name: "Vista previa de Cámara Xiaomi · Entrada" }).tap();
    await page.getByText("Vista previa simulada").waitFor();
    const preview = await page.locator(".camera-card-preview:not([hidden])").elementHandle();
    await page.evaluate(() => refresh());
    assert.equal(await preview.evaluate(element => element.isConnected && !element.hidden), true);
    await page.locator(".camera-card-media").tap();
    await page.getByText("Directo simulado · Modo Demo").waitFor();
    assert.equal(await preview.evaluate(element => element.hidden), true);
    await page.getByRole("button", { name: "Cerrar cámara" }).tap();

    const openOrder = page.getByRole("button", { name: "Ordenar tarjetas" });
    const ordered = page.locator("#card-order-list li");
    await openOrder.tap();
    const originalOrder = await ordered.evaluateAll(rows => rows.map(row => row.dataset.id));
    await page.getByRole("button", { name: /Subir Luz Xiaomi/ }).tap();
    assert.equal(await ordered.first().getAttribute("data-id"), "luz-taller");
    await page.getByRole("button", { name: "Cancelar", exact: true }).tap();
    assert.equal(await page.locator("#cards .device-card-open").first().getAttribute("data-id"), originalOrder[0]);
    await openOrder.tap();
    const handle = await ordered.nth(1).locator(".card-order-handle").boundingBox();
    const destination = await ordered.first().boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(destination.x + 45, destination.y + 8, { steps: 6 });
    await page.mouse.up();
    assert.equal(await ordered.first().getAttribute("data-id"), "luz-taller");
    await page.locator("#save-card-order").tap();
    await page.reload();
    await page.locator("#cards .device-card-open").first().waitFor();
    assert.equal(await page.locator("#cards .device-card-open").first().getAttribute("data-id"), "luz-taller");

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
  const spoken = [];
  const speech = Buffer.from(await Upic.wav(signal("quiet", 4)).arrayBuffer());
  let available = false;
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/voice") return route.fulfill({ json: { available, assistantAvailable: false } });
    if (url.pathname === "/api/voice/prepare" && req.method() === "POST") {
      available = true;
      return route.fulfill({ json: { available, local: true } });
    }
    if (url.pathname === "/api/voice/speech") {
      spoken.push(req.postDataJSON().text);
      return route.fulfill({ contentType: "audio/wav", body: speech });
    }
    if (req.method() === "POST") {
      sent.push({ path: url.pathname, data: req.postDataBuffer(), assistant: req.headers()["x-upic-voice-assistant"] });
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
  assert.equal(await page.locator("#voice-key-form").isVisible(), false);
  await page.tap("#voice-prepare");
  await page.getByText("Vosk y Piper listos.").waitFor();
  await page.check("#voice-enabled");
  await waitMessage("Esperando «Taller»");
  await say("other");
  await page.waitForTimeout(900);
  assert.equal(sent.length, 0);
  await say("wake");
  await waitMessage("Te escucho");
  assert.equal(sent.length, 0);
  const spoke = page.waitForResponse(response => response.url().endsWith("/api/voice/speech"));
  await say("other");
  await page.waitForFunction(() => document.getElementById("media-audio").volume === 0.37);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/api/voice/command");
  assert.equal(sent[0].assistant, "local");
  assert.equal(sent[0].data.toString("ascii", 0, 4), "RIFF");
  await spoke;
  assert.match(spoken[0], /37/);
  await page.tap("#voice-forget");
  assert.ok(await page.isDisabled("#voice-enabled"));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("kenoby-uppic-voice-v2")).templates), []);
  await page.selectOption("#voice-assistant", "claude");
  await page.getByLabel("Clave de la API de Claude").waitFor();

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
