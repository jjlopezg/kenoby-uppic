const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { chromium } = require("playwright");

// No external traffic or music. The stub implements the SDK events used by the UI.
const sdk = `
window.Spotify = {
  Player: class {
    constructor(options) {
      this.options = options;
      this.listeners = {};
      window.actions = [];
      window.sdk = this;
    }
    addListener(event, callback) { this.listeners[event] = callback; }
    async connect() {
      this.options.getOAuthToken(() => this.listeners.ready({device_id:"panel-test"}));
      return true;
    }
    disconnect() { actions.push("disconnect"); }
    async activateElement() { actions.push("activate"); }
    async previousTrack() { actions.push("previous"); }
    async nextTrack() { actions.push("next"); }
    async togglePlay() { actions.push("toggle"); }
    async setVolume(value) { actions.push(value); }
  }
};
window.onSpotifyWebPlaybackSDKReady();
`;

test("Spotify Premium con autorización y reproductor simulados", { timeout: 45000 }, async t => {
  const server = spawn(process.env.PYTHON || "python", ["-B", "panel.py", "--demo", "--port", "0"], {
    cwd: path.join(__dirname, ".."), windowsHide: true, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => server.kill());
  const base = String((await once(server.stdout, "data"))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  const errors = [], grants = [], commands = [], authHeaders = [];
  let auth;
  const client = "a".repeat(32);
  const redirect = base + "/spotify/callback";
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === base) return route.continue();
    if (url.href.startsWith("https://accounts.spotify.com/authorize?")) {
      auth = url.searchParams;
      const location = redirect + "?code=stub-code&state=" + auth.get("state");
      return route.fulfill({ status: 302, headers: { location } });
    }
    if (url.href === "https://accounts.spotify.com/api/token") {
      grants.push(Object.fromEntries(new URLSearchParams(req.postData())));
      const json = grants.length === 1 ?
        { access_token: "stub-initial", refresh_token: "stub-refresh", expires_in: 20 } :
        { access_token: "stub-current", expires_in: 3600 };
      return route.fulfill({ json });
    }
    if (url.href === "https://sdk.scdn.co/spotify-player.js") {
      return route.fulfill({ contentType: "application/javascript", body: sdk });
    }
    if (url.origin === "https://api.spotify.com") {
      authHeaders.push(req.headers().authorization);
      if (url.pathname === "/v1/me/playlists") {
        const offset = Number(url.searchParams.get("offset"));
        return route.fulfill({ json: {
          items: [{ id: "stub-list", name: offset ? "Segunda" : "Mi lista" }], next: offset ? null : "next",
        } });
      }
      if (url.pathname === "/v1/me/player/play") {
        commands.push([req.method(), url.searchParams.get("device_id"), req.postDataJSON()]);
        return route.fulfill({ status: 204 });
      }
    }
    errors.push(url.origin + url.pathname);
    return route.abort();
  });

  await t.test("Rechaza un retorno sin sesión y retira el código de la barra", async () => {
    await page.goto(redirect + "?code=invalid&state=invalid");
    assert.match(await page.textContent("#status"), /no válida/);
    assert.equal(page.url(), base + "/spotify");
    assert.equal(grants.length, 0);
  });

  await t.test("Conexión desde el panel, PKCE y renovación", async () => {
    await page.goto(base);
    await page.tap("#open-media");
    await page.tap('[data-id="spotify"]');
    await page.tap("#spotify-premium");
    await page.waitForFunction(expected => document.querySelector("#redirect")?.value === expected, redirect);
    assert.equal(await page.inputValue("#redirect"), redirect);
    await page.fill("#client", client);
    await page.tap("#connect");
    await page.waitForSelector("#lists button:enabled");
    assert.equal(auth.get("redirect_uri"), redirect);
    assert.equal(auth.get("client_id"), client);
    assert.equal(auth.get("code_challenge_method"), "S256");
    assert.equal(auth.get("code_challenge"),
      createHash("sha256").update(grants[0].code_verifier).digest("base64url"));
    assert.equal(grants[0].redirect_uri, redirect);
    assert.equal(grants[0].code, "stub-code");
    assert.equal(grants[0].client_secret, undefined);
    assert.equal(grants.length, 2);
    assert.deepEqual(grants[1], { client_id: client, grant_type: "refresh_token", refresh_token: "stub-refresh" });
    assert.equal(page.url(), base + "/spotify");
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /stub-|verifier/);
    assert.equal(commands.length, 0);
  });

  await t.test("Listas paginadas, enlace de pista y controles táctiles", async () => {
    await page.tap("#more");
    await page.getByText("Segunda", { exact: true }).waitFor();
    await page.tap("#back");
    await page.getByText("Mi lista", { exact: true }).tap();
    const id = "1".repeat(22);
    await page.fill("#link", "https://invalid.example/track/" + id);
    await page.tap("#play-link");
    assert.match(await page.textContent("#status"), /open.spotify.com/);
    await page.fill("#link", "https://open.spotify.com/intl-es/track/" + id + "?si=example");
    const response = page.waitForResponse(r => r.url().includes("/player/play?"));
    await page.tap("#play-link");
    await response;
    assert.deepEqual(commands, [
      ["PUT", "panel-test", { context_uri: "spotify:playlist:stub-list" }],
      ["PUT", "panel-test", { uris: ["spotify:track:" + id] }],
    ]);
    assert.ok(authHeaders.every(header => header === "Bearer stub-current"));
    await page.evaluate(() => sdk.listeners.player_state_changed({ paused: false, track_window: {
      current_track: { name: "Prueba", id: "test", artists: [{ name: "Artista" }], album: { images: [] } },
    } }));
    assert.equal(await page.textContent("#title"), "Prueba");
    assert.equal(await page.textContent("#toggle"), "Pausar");
    await page.tap("#toggle");
    await page.tap("#previous");
    await page.tap("#next");
    await page.fill("#gain", "35");
    assert.deepEqual(await page.evaluate(() => actions), ["activate", "activate", "toggle", "previous", "next", 0.35]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= 480));
  });

  await t.test("Cuenta sin Premium, desconexión y vuelta al reproductor por enlace", async () => {
    await page.evaluate(() => sdk.listeners.account_error({}));
    assert.match(await page.textContent("#status"), /necesita Spotify Premium/);
    assert.ok(await page.isDisabled("#play-link"));
    await page.tap("#disconnect");
    await page.waitForSelector("#setup");
    assert.equal(await page.inputValue("#client"), client);
    await page.getByRole("link", { name: "Volver al panel" }).tap();
    await page.waitForSelector("#spotify-premium");
    assert.equal(await page.textContent("#media-heading"), "Spotify");
  });
  assert.deepEqual(errors, []);
});
