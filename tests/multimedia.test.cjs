const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { chromium } = require("playwright");

// A silent mono WAV lets Chrome exercise play, pause and seeking without any music.
function silence() {
  const size = 8000 * 20;
  const wav = Buffer.alloc(44 + size, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(size, 40);
  return wav;
}

test("Multimedia táctil en modo demo", { timeout: 45000 }, async t => {
  const server = spawn(process.env.PYTHON || "python", ["-B", "panel.py", "--demo", "--port", "0"], {
    cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  const errors = [];
  const launches = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === base) {
      if (url.pathname === "/api/launch") {
        launches.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      return route.continue();
    }
    if (route.request().resourceType() === "media") {
      return route.fulfill({ contentType: "audio/wav", body: silence() });
    }
    return route.fulfill({ contentType: "text/html", body: "<p>Proveedor simulado</p>" });
  });
  const source = id => page.tap('#media-sources [data-id="' + id + '"]');
  const setURL = value => page.fill("#media-url", value);
  const loaded = () => page.waitForFunction(() => {
    const audio = document.querySelector("audio");
    return !audio.paused && audio.readyState >= 2 && audio.currentTime > 0;
  });
  await page.goto(base);
  await page.tap("#open-media");
  assert.equal(await page.locator("#media .volume-open").count(), 0);
  assert.equal(await page.locator("#media-return + #media-title").count(), 1);
  for (const selector of ["#media", "#media-sources", "#media-body"]) {
    assert.ok(await page.locator(selector).evaluate(el =>
      el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), selector);
  }

  await t.test("Emisoras de un toque y cambio de directo", async () => {
    const stations = page.locator("#radio-presets button");
    const names = ["Rock FM", "LOS40 Classic", "KISS FM", "Cadena 100"];
    assert.deepEqual(await stations.allTextContents(), names);
    assert.equal(await page.getAttribute("audio", "src"), null);
    const urls = new Set();
    for (const [index, name] of names.entries()) {
      await stations.nth(index).tap();
      await loaded();
      assert.equal(await page.textContent("#media-track"), name);
      assert.equal(await page.inputValue("#media-name"), name);
      const url = await page.getAttribute("audio", "src");
      assert.equal(await page.inputValue("#media-url"), url);
      assert.match(url, /^https:\/\/.+\.mp3$/);
      urls.add(url);
      assert.deepEqual(await page.locator('#radio-presets [aria-current="true"]').allTextContents(), [name]);
      assert.ok(await page.locator("#media-body").evaluate(el => el.scrollHeight <= el.clientHeight));
    }
    assert.equal(urls.size, names.length);
    await page.tap("#media-stop");
    await page.waitForSelector('#radio-presets [aria-current="true"]', { state: "hidden" });
  });

  await t.test("Radio, favoritos y persistencia", async () => {
    await setURL("https://radio.invalid/live");
    await page.fill("#media-name", "Taller");
    await page.tap("#media-save");
    await page.tap("#media-save");
    await page.reload();
    await page.tap("#open-media");
    await source("favorites");
    assert.equal(await page.locator("#media-favorites .media-item").count(), 1);
    await page.tap("#media-favorites .media-item");
    await loaded();
    await page.tap("#media-return");
    await page.tap("#spaces button:nth-child(2)");
    assert.equal(await page.locator("audio").evaluate(el => el.paused), false);
    await page.tap("#open-media");
    await source("favorites");
    await page.tap('[aria-label="Quitar Taller"]');
    assert.equal(await page.locator("#media-favorites .media-item").count(), 0);
  });

  await t.test("Spotify, enlaces no válidos y un solo reproductor activo", async () => {
    await source("spotify");
    await setURL("https://open.spotify.com.invalid/track/0123456789012345678901");
    await page.tap("#media-start");
    assert.equal(await page.locator("#media iframe").count(), 0);
    await setURL("https://open.spotify.com/intl-es/playlist/0123456789012345678901?si=test");
    await page.tap("#media-start");
    assert.equal(await page.getAttribute("#media iframe", "src"),
      "https://open.spotify.com/embed/playlist/0123456789012345678901");
    assert.equal(await page.getAttribute("audio", "src"), null);
    await page.tap("#media-close");
    await page.tap("#open-media");
    assert.equal(await page.locator("#media iframe").count(), 1);
    await page.tap("#media-return");
    assert.equal(await page.locator("#media iframe").count(), 0);
    assert.equal(await page.locator("#media[open]").count(), 1);
    await page.tap("#media-return");
  });

  await t.test("YouTube abre la web o el reproductor según el acceso guardado", async () => {
    const context = page.context();
    const youtube = "https://www.youtube.com/";
    await context.addCookies([{ name: "test_session", value: "active", url: youtube }]);
    let cookie;
    await context.route(youtube, async route => {
      cookie = (await route.request().allHeaders()).cookie;
      await route.fulfill({ contentType: "text/html", body: "<title>YouTube simulado</title>" });
    });
    const opening = context.waitForEvent("page");
    await page.locator("#dock-shortcuts").getByRole("button", { name: "YouTube", exact: true }).tap();
    const tab = await opening;
    await tab.waitForURL(youtube);
    await tab.waitForLoadState();
    assert.equal(cookie, "test_session=active");
    assert.equal(await tab.evaluate(() => window.opener), null);
    assert.equal(await page.locator("#media[open]").count(), 0);
    await tab.close();

    await page.tap("#open-media");
    await source("youtube");
    await setURL("https://youtu.be/01234567890");
    await page.tap("#media-start");
    assert.equal(await page.getAttribute("#media iframe", "src"),
      "https://www.youtube-nocookie.com/embed/01234567890");
    const box = await page.locator("#media iframe").boundingBox();
    assert.ok(box.width >= 480 && box.height >= 270);
    await page.tap("#media-close");
    await page.waitForSelector("#media iframe", { state: "detached" });

    await page.tap("#home-menu");
    await page.tap("#open-settings");
    await page.getByRole("button", { name: "Accesos rápidos", exact: true }).tap();
    const list = page.locator("#managed-shortcuts");
    const youtubeLink = list.getByRole("listitem").filter({ has: page.getByText("YouTube", { exact: true }) });
    await youtubeLink.getByText("Abrir en la web · En barra inferior").waitFor();
    const testingRow = context.waitForEvent("page");
    await youtubeLink.getByRole("button", { name: "Probar YouTube", exact: true }).tap();
    const rowPreview = await testingRow;
    await rowPreview.waitForURL(youtube);
    await rowPreview.close();

    await page.getByRole("button", { name: "Añadir acceso", exact: true }).tap();
    assert.equal(await page.inputValue("#shortcut-name"), "");
    await page.selectOption("#shortcut-app", "youtube");
    assert.equal(await page.inputValue("#shortcut-youtube-mode"), "web");
    const testing = context.waitForEvent("page");
    await page.tap("#try-shortcut");
    const preview = await testing;
    await preview.waitForURL(youtube);
    await preview.close();

    await page.fill("#shortcut-name", "YouTube de prueba");
    await page.getByRole("button", { name: "Guardar acceso", exact: true }).tap();
    const newLink = list.getByRole("listitem").filter({ hasText: "YouTube de prueba" });
    await newLink.getByRole("button", { name: "Editar YouTube de prueba", exact: true }).tap();
    await page.getByRole("button", { name: "Volver a Accesos rápidos" }).tap();
    assert.equal(await newLink.getByRole("button", { name: "Editar YouTube de prueba", exact: true })
      .evaluate(control => control === document.activeElement), true);
    await newLink.getByRole("button", { name: "Editar YouTube de prueba", exact: true }).tap();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Eliminar", exact: true }).tap();
    await page.getByText("Acceso eliminado.").waitFor();
    assert.equal(await newLink.count(), 0);

    await youtubeLink.getByRole("button", { name: "Editar YouTube", exact: true }).tap();
    await page.selectOption("#shortcut-youtube-mode", "panel");
    await page.uncheck("#shortcut-in-dock");
    await page.getByRole("button", { name: "Guardar acceso", exact: true }).tap();
    await youtubeLink.getByText("Abrir en Upic", { exact: true }).waitFor();
    assert.equal(await page.locator("#dock-shortcuts").getByRole("button", { name: "YouTube", exact: true }).count(), 0);
    await youtubeLink.getByRole("button", { name: "Editar YouTube", exact: true }).tap();
    assert.equal(await page.inputValue("#shortcut-youtube-mode"), "panel");
    await page.check("#shortcut-in-dock");
    assert.equal(await page.isChecked("#shortcut-in-dock"), true);
    await page.getByRole("button", { name: "Guardar acceso", exact: true }).tap();
    await page.reload();
    await page.locator("#dock-shortcuts").getByRole("button", { name: "YouTube", exact: true }).tap();
    await page.locator("#media[open]").waitFor();
    assert.equal(await page.getAttribute('#media-sources [data-id="youtube"]', "aria-pressed"), "true");
    await page.tap("#media-close");
  });

  await t.test("Amazon usa el lanzador solo con un destino válido", async () => {
    await page.tap("#open-media");
    await source("amazon");
    await setURL("https://music.amazon.es@invalid.example/");
    await page.tap("#media-start");
    assert.equal(launches.length, 0);
    await setURL("");
    await page.tap("#amazon-fullscreen");
    const response = page.waitForResponse(base + "/api/launch");
    await page.tap("#media-start");
    await response;
    assert.deepEqual(launches, [{ app: "amazon", url: "https://music.amazon.es/", fullscreen: false }]);
  });

  await t.test("Archivos, cola, volumen, silencio y parada", async () => {
    await source("local");
    await page.setInputFiles("#media-input", ["Uno.wav", "Dos.wav"].map(name =>
      ({ name, mimeType: "audio/wav", buffer: silence() })));
    await loaded();
    await page.tap("#media-next");
    assert.equal(await page.textContent("#media-track"), "Dos.wav");
    await page.tap("#media-prev");
    assert.equal(await page.textContent("#media-track"), "Uno.wav");
    await loaded();
    await page.locator("audio").evaluate(el => { el.currentTime = el.duration - 0.1; });
    await page.waitForFunction(() => document.getElementById("media-track").textContent === "Dos.wav");
    await page.tap("#media-return");
    const speaker = page.locator("#voice-indicator + #volume-indicator");
    await speaker.tap();
    assert.equal(await page.locator("#volume[open]").count(), 1);
    await page.waitForSelector("#volume-slider:enabled");
    await page.fill("#volume-slider", "35");
    await page.tap("#volume-mute");
    assert.equal(await page.locator("audio").evaluate(el => el.volume), 0.35);
    assert.equal(await page.locator("audio").evaluate(el => el.muted), true);
    assert.equal(await speaker.locator("use").getAttribute("href"), "#icon-volume-muted");
    await page.getByRole("button", { name: "Quitar silencio", exact: true }).tap();
    assert.equal(await page.locator("audio").evaluate(el => el.muted), false);
    assert.equal(await speaker.locator("use").getAttribute("href"), "#icon-volume");
    await page.keyboard.press("Escape");
    await page.tap("#open-media");
    await page.tap("#media-stop");
    assert.equal(await page.getAttribute("audio", "src"), null);
  });

  await t.test("La barra reduce sus botones hasta mostrar solo los iconos", async () => {
    const dock = page.locator("#dock-shortcuts");
    const youtube = dock.getByRole("button", { name: "YouTube", exact: true });
    const label = youtube.locator(".dock-button-label");
    const original = await youtube.boundingBox();
    assert.equal(await label.isVisible(), true);

    await page.evaluate(() => {
      const key = "kenoby-uppic-layout-v1";
      const layout = JSON.parse(localStorage.getItem(key));
      layout.shortcuts.push(...Array.from({ length: 3 }, (_, index) => ({
        id: "dock-test-" + index, label: "Acceso de prueba " + index, app: "radio", inDock: true,
      })));
      layout.sceneItems.push({ id: "dock-scene", label: "Cine", inDock: true, steps: [] });
      localStorage.setItem(key, JSON.stringify(layout));
    });
    await page.reload();
    const smaller = await youtube.boundingBox();
    assert.ok(smaller.width < original.width);
    assert.equal(await label.isVisible(), true);
    assert.equal(await label.evaluate(el => getComputedStyle(el.parentElement).flexDirection), "column");

    await page.setViewportSize({ width: 360, height: 640 });
    assert.equal(await label.isVisible(), false);
    assert.equal(await youtube.locator("svg").isVisible(), true);
    assert.ok((await youtube.boundingBox()).width >= 44);
    assert.equal(await youtube.getAttribute("title"), "YouTube");
    assert.ok(await dock.evaluate(el => el.scrollWidth > el.clientWidth));
    const scene = dock.getByRole("button", { name: /Activar escena Cine/ });
    assert.equal(await scene.locator(".dock-button-label").isVisible(), false);
    await dock.getByRole("button", { name: "Acceso de prueba 2", exact: true }).scrollIntoViewIfNeeded();
    assert.ok(await dock.evaluate(el => el.scrollLeft > 0));
    await youtube.tap();
    await page.locator("#media[open]").waitFor();
    await page.tap("#media-close");
  });
  assert.deepEqual(errors, []);
});
