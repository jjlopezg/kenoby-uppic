const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const { chromium } = require("playwright");

test("800 × 480 · demo, lectura pendiente y actualización tardía", async t => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 480 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const state = {
    demo: true, pending: true, sensors: [], cameras: [],
    devices: [
      { id: "a", label: "Mesa", kind: "plug", on: false },
      { id: "b", label: "Techo", kind: "light", on: null, status: "Consultando…" },
    ],
  };
  const files = { "/": "index.html", "/panel.js": "panel.js", "/panel.css": "panel.css" };
  let hold;
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname;
    if (files[url]) return route.fulfill({ path: path.join(__dirname, "..", files[url]) });
    if (url === "/api/network") return route.fulfill({ json: {} });
    if (url === "/api/power") {
      state.devices[0].on = request.postDataJSON().on;
      return route.fulfill({ json: { on: state.devices[0].on } });
    }
    if (url === "/api/panel") {
      const json = structuredClone(state);
      if (hold) await hold();
      return route.fulfill({ json });
    }
    return route.abort();
  });
  await page.goto("http://127.0.0.1:8765/");
  const mesa = page.getByRole("switch", { name: "Mesa" });
  const techo = page.getByRole("switch", { name: "Techo" });
  await page.locator("#demo-badge").waitFor();
  assert.equal(await techo.isDisabled(), true);
  assert.equal(await mesa.isEnabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 800);
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 480);
  state.pending = false;
  state.devices[1].on = true;
  state.devices[1].status = "";
  await page.locator('[aria-label="Techo"][aria-checked="true"]').waitFor();

  // Capture an outdated response and deliver it after the switch command completes.
  let release;
  const captured = new Promise(resolve => {
    hold = () => new Promise(resume => { release = resume; resolve(); });
  });
  const poll = page.evaluate(() => refresh());
  await captured;
  await mesa.tap();
  await page.locator('[aria-label="Mesa"][aria-checked="true"]').waitFor();
  hold = null;
  release();
  await poll;
  assert.equal(await mesa.isChecked(), true);

  await page.locator("#manage-spaces").tap();
  assert.equal(await page.locator("#settings-demo").isVisible(), true);
  await page.keyboard.press("Escape");
  state.demo = false;
  state.devices[0].on = false;
  await page.evaluate(() => refresh());
  assert.equal(await page.locator("#demo-badge").isVisible(), false);
  assert.equal(await mesa.isChecked(), false);
  assert.deepEqual(errors, []);
});
