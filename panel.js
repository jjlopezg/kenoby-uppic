"use strict";

const $ = id => document.getElementById(id);
const storageKey = "kenoby-uppic-layout-v1";
const small = matchMedia("(max-width: 600px)");
const catalog = new Map();
const pending = new Set();
const cameraFields = ["camera-name", "camera-model", "camera-url"].map($);
let saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
let spaces = saved?.spaces;
let cameras = saved?.cameras ?? [];
let current = saved?.current;
let page = 0;
let toastTimer;
let pointerStart;
let refreshing = false;

function node(tag, name, content) {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (content !== undefined) el.textContent = content;
  return el;
}

function icon(name, extra = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", `icon ${extra}`);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function button(text, fn, className = "") {
  const el = node("button", className, text);
  el.type = "button";
  el.addEventListener("click", fn);
  return el;
}

function notify(message) {
  $("message").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("message").textContent = ""; }, 4200);
}

async function request(path, data) {
  const res = await fetch(path, data === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "No se pudo completar la operación.");
  return result;
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ spaces, current, cameras }));
  } catch {
    notify("El navegador no pudo guardar los ajustes.");
  }
}

function activeSpace() { return spaces?.find(space => space.id === current); }

function selectSpace(id) {
  current = id;
  page = 0;
  persist();
  renderSpaces();
  renderCards();
}

function renderSpaces() {
  if (!spaces) return;
  const tabs = spaces.map(space => {
    const tab = button(space.label, () => selectSpace(space.id));
    tab.setAttribute("aria-pressed", String(space.id === current));
    if (space.id === "casa") tab.prepend(icon("home"));
    return tab;
  });
  $("spaces").replaceChildren(...tabs);
  $("spaces").querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderSensors(sensors) {
  const number = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });
  $("sensors").replaceChildren(...sensors.map(sensor => {
    const sensorBox = node("div", "sensor");
    const reading = node("div");
    reading.append(node("div", "sensor-label", sensor.label), node("div", "sensor-value",
      sensor.value == null ? "—" : `${number.format(sensor.value)} ${sensor.unit}`));
    sensorBox.append(icon(sensor.icon), reading);
    return sensorBox;
  }));
}

function viewerURL(raw) {
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

function showCamera(camera) {
  const view = $("camera-view");
  $("camera-title").textContent = camera.label;
  const url = viewerURL(camera.viewer);
  if (url) {
    const frame = node("iframe", "camera-frame");
    frame.title = camera.label;
    frame.allow = "autoplay; fullscreen";
    frame.referrerPolicy = "no-referrer";
    frame.src = url;
    view.replaceChildren(frame);
  } else {
    view.replaceChildren(node("p", "", "Añade la URL del visor en Ajustes → Cámaras Xiaomi."));
  }
  $("camera").showModal();
}

function registerCameras() {
  for (const [id, card] of catalog) if (card.kind === "camera" && card.custom) catalog.delete(id);
  for (const camera of cameras) catalog.set(camera.id, { ...camera, kind: "camera", custom: true });
}

function renderCard(card) {
  const tile = node("article", "card");
  tile.dataset.on = String(card.on === true);
  tile.append(icon(card.kind === "app" ? "spotify" : card.kind, "device-icon"),
    node("div", "card-title", card.label));
  if (card.kind === "camera" || card.kind === "app") {
    tile.append(button(card.kind === "camera" ? "Ver directo" : "Abrir",
      () => card.kind === "camera" ? showCamera(card) : launch("spotify"), "card-open"));
    return tile;
  }
  const toggle = button("", () => changePower(card), "switch");
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", card.label);
  toggle.setAttribute("aria-checked", String(card.on === true));
  toggle.disabled = card.on == null || pending.has(card.id);
  toggle.append(node("span", "track"));
  tile.append(toggle);
  if (card.status) tile.append(node("div", "card-status", card.status));
  return tile;
}

function pageCount() {
  const count = activeSpace()?.cards.filter(id => catalog.has(id)).length ?? 0;
  return Math.max(1, Math.ceil(count / (small.matches ? 4 : 8)));
}

function selectPage(next) {
  const total = pageCount();
  if (total < 2) return;
  page = (next + total) % total;
  renderCards();
}

function renderCards() {
  if (!spaces) return;
  const grid = $("cards");
  const size = small.matches ? 4 : 8;
  const total = pageCount();
  page = Math.min(page, total - 1);
  const cards = activeSpace().cards.map(id => catalog.get(id)).filter(Boolean)
    .slice(page * size, (page + 1) * size);
  const columns = small.matches ? Math.min(2, cards.length || 1) :
    cards.length > 4 ? Math.ceil(cards.length / 2) : cards.length || 1;
  const rows = Math.max(1, Math.ceil(cards.length / columns));
  grid.style.setProperty("--columns", columns);
  grid.style.setProperty("--rows", rows);
  grid.dataset.compact = String(rows > 1);
  const focused = grid.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
  if (cards.length) {
    grid.replaceChildren(...cards.map(renderCard));
  } else {
    const empty = node("div", "card empty");
    empty.append(node("p", "", "Aún no hay tarjetas en este espacio."),
      button("Añadir tarjetas", openSettings));
    grid.replaceChildren(empty);
  }
  if (focused) [...grid.querySelectorAll(".switch")].find(el => el.getAttribute("aria-label") === focused)?.focus();
  const dots = Array.from({ length: total }, (_, index) => {
    const dot = button("", () => selectPage(index));
    dot.setAttribute("aria-label", `Página ${index + 1} de ${total}`);
    if (index === page) dot.setAttribute("aria-current", "page");
    return dot;
  });
  $("pages").replaceChildren(...dots);
}

async function changePower(card) {
  if (pending.has(card.id)) return;
  pending.add(card.id);
  renderCards();
  try {
    const result = await request("/api/power", { id: card.id, on: !card.on });
    catalog.set(card.id, { ...card, on: result.on, status: "" });
  } catch (error) {
    notify(error.message);
  } finally {
    pending.delete(card.id);
    renderCards();
  }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  // A poll started during a switch command must not overwrite that update.
  const inFlight = new Set(pending);
  try {
    const result = await request("/api/panel");
    for (const device of result.devices) {
      if (!inFlight.has(device.id) && !pending.has(device.id)) catalog.set(device.id, device);
    }
    for (const camera of result.cameras) catalog.set(`camera:${camera.id}`, { ...camera, kind: "camera" });
    registerCameras();
    catalog.set("app:spotify", { kind: "app", label: "Spotify" });
    if (!Array.isArray(spaces) || !spaces.length) {
      spaces = result.spaces?.length ? result.spaces : [
        { id: "casa", label: "Casa", cards: result.devices.map(d => d.id) },
        { id: "taller", label: "Taller", cards: [] },
        { id: "oficina", label: "Oficina", cards: [] },
      ];
    }
    if (!activeSpace()) current = spaces[0].id;
    $("manage-spaces").disabled = false;
    renderSensors(result.sensors);
    if (!$("spaces").children.length) renderSpaces();
    renderCards();
  } catch (error) {
    notify(error.message);
  } finally {
    refreshing = false;
    setTimeout(refresh, 8000);
  }
}

function renderSettings() {
  const space = activeSpace();
  const select = $("space-select");
  select.replaceChildren(...spaces.map(room => new Option(room.label, room.id)));
  select.value = current;
  $("space-name").value = space.label;
  $("delete-space").disabled = spaces.length === 1;
  $("card-options").replaceChildren(...[...catalog].map(([id, card]) => {
    const label = node("label", "option");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.checked = space.cards.includes(id);
    checkbox.addEventListener("change", () => {
      space.cards = checkbox.checked ? [...space.cards, id] : space.cards.filter(item => item !== id);
      page = 0;
      persist();
      renderCards();
    });
    label.append(checkbox, node("span", "", card.label));
    return label;
  }));
}

function openSettings() {
  if (!activeSpace()) return notify("El panel aún está cargando.");
  setHomeMenu(false);
  $("settings-message").textContent = "";
  renderSettings();
  renderCameraSettings();
  $("settings").showModal();
}

function spaceName(input, skip) {
  const label = $(input).value.trim();
  const taken = spaces.some(space => space.id !== skip &&
    space.label.localeCompare(label, "es", { sensitivity: "base" }) === 0);
  $("settings-message").textContent = !label ? "Introduce un nombre." :
    taken ? "Ya hay un espacio con ese nombre." : "";
  return label && !taken ? label : null;
}

$("space-select").addEventListener("change", event => {
  selectSpace(event.target.value);
  renderSettings();
});
$("create-space").addEventListener("submit", event => {
  event.preventDefault();
  const label = spaceName("new-space");
  if (!label) return;
  const id = crypto.randomUUID();
  spaces.push({ id, label, cards: [] });
  selectSpace(id);
  renderSettings();
  event.target.reset();
});
$("rename-space").addEventListener("submit", event => {
  event.preventDefault();
  const label = spaceName("space-name", current);
  if (!label) return;
  activeSpace().label = label;
  persist();
  renderSpaces();
  renderSettings();
});
$("delete-space").addEventListener("click", () => {
  if (spaces.length <= 1 || !confirm(`¿Borrar la pestaña «${activeSpace().label}»?`)) return;
  const index = spaces.findIndex(space => space.id === current);
  spaces.splice(index, 1);
  selectSpace(spaces[Math.max(0, index - 1)].id);
  renderSettings();
});

function renderCameraSettings(id = "") {
  const select = $("camera-select");
  select.replaceChildren(new Option("Nueva cámara", ""),
    ...cameras.map(camera => new Option(camera.label, camera.id)));
  select.value = id;
  const camera = cameras.find(item => item.id === id);
  const values = [camera?.label, camera?.model, camera?.viewer];
  cameraFields.forEach((field, index) => { field.value = values[index] ?? ""; });
  $("delete-camera").disabled = !camera;
}

function cameraInput() {
  const [label, model, input] = cameraFields.map(field => field.value.trim());
  const viewer = viewerURL(input);
  $("camera-message").textContent = !label || !viewer ?
    "Indica el nombre y una URL HTTP o HTTPS del visor, sin credenciales." : "";
  return label && viewer ? { label, model, viewer } : null;
}

$("camera-select").addEventListener("change", event => renderCameraSettings(event.target.value));
$("camera-settings").addEventListener("submit", event => {
  event.preventDefault();
  const data = cameraInput();
  if (!data) return;
  const previous = $("camera-select").value;
  const id = previous || `camera:local-${crypto.randomUUID()}`;
  cameras = [...cameras.filter(camera => camera.id !== id), { id, ...data }];
  if (!previous) activeSpace().cards.push(id);
  registerCameras();
  persist();
  renderCards();
  renderSettings();
  renderCameraSettings(id);
  $("camera-message").textContent = "Cámara guardada.";
});
$("test-camera").addEventListener("click", () => {
  const camera = cameraInput();
  if (camera) showCamera(camera);
});
$("delete-camera").addEventListener("click", () => {
  const id = $("camera-select").value;
  const camera = cameras.find(item => item.id === id);
  if (!camera || !confirm(`¿Eliminar «${camera.label}» del panel?`)) return;
  cameras = cameras.filter(item => item.id !== id);
  for (const space of spaces) space.cards = space.cards.filter(card => card !== id);
  registerCameras();
  persist();
  renderCameraSettings();
  renderSettings();
  renderCards();
});
$("camera").addEventListener("close", () => $("camera-view").replaceChildren());

async function refreshWifi(scan = false) {
  $("refresh-wifi").disabled = true;
  $("wifi-networks").replaceChildren();
  $("wifi-status").textContent = scan ? "Buscando redes…" : "Consultando Wi-Fi…";
  try {
    const { networks } = await request(scan ? "/api/wifi/scan" : "/api/wifi", scan ? {} : undefined);
    const connected = networks.find(network => network.active);
    $("wifi-status").textContent = connected ? `Conectado a ${connected.name}` : "Wi-Fi sin conexión";
    $("wifi-networks").replaceChildren(...networks.map(network =>
      node("li", "", `${network.name} · ${network.signal} %${network.active ? " · Conectada" : ""}`)));
  } catch (error) {
    $("wifi-status").textContent = error.message;
  } finally {
    $("refresh-wifi").disabled = false;
  }
}
$("wifi-settings").addEventListener("toggle", () => {
  if ($("wifi-settings").open) refreshWifi();
});
$("refresh-wifi").addEventListener("click", () => refreshWifi(true));
$("manage-wifi").addEventListener("click", async () => {
  try {
    await request("/api/launch", { app: "wifi" });
    $("wifi-status").textContent = "Gestor de conexiones solicitado. Actualiza la lista al volver.";
  } catch (error) {
    $("wifi-status").textContent = error.message;
  }
});

function setHomeMenu(open) {
  $("home-actions").hidden = !open;
  $("home-menu").setAttribute("aria-expanded", String(open));
}

async function launch(app) {
  try { await request("/api/launch", { app }); } catch (error) { notify(error.message); }
}

$("home-menu").addEventListener("click", () => setHomeMenu($("home-actions").hidden));
$("manage-spaces").addEventListener("click", openSettings);
$("open-settings").addEventListener("click", openSettings);
$("open-shutdown").addEventListener("click", () => {
  setHomeMenu(false);
  $("shutdown-message").textContent = "";
  $("shutdown").showModal();
});
$("confirm-shutdown").addEventListener("click", async () => {
  const submit = $("confirm-shutdown");
  submit.disabled = true;
  try {
    const result = await request("/api/shutdown", { confirm: true });
    $("shutdown").close();
    notify(result.demo ? "Apagado simulado." : "Apagando…");
  } catch (error) {
    $("shutdown-message").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
document.querySelectorAll("[data-app]").forEach(el => el.addEventListener("click", () => launch(el.dataset.app)));
document.querySelectorAll("[data-icon]").forEach(el => el.prepend(icon(el.dataset.icon)));
$("manage-spaces").append(icon("plus"));
$("manage-spaces").disabled = true;
document.addEventListener("click", event => {
  if (!event.target.closest("#home-menu, #home-actions")) setHomeMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") setHomeMenu(false);
});
$("workspace").addEventListener("pointerdown", event => {
  if (event.isPrimary && event.pointerType !== "mouse" && !event.target.closest("button")) {
    pointerStart = { x: event.clientX, y: event.clientY };
  }
});
$("workspace").addEventListener("pointerup", event => {
  if (!pointerStart || !event.isPrimary) return;
  const dx = event.clientX - pointerStart.x;
  const dy = event.clientY - pointerStart.y;
  pointerStart = undefined;
  if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.3) selectPage(dx < 0 ? page + 1 : page - 1);
});
$("workspace").addEventListener("pointercancel", () => { pointerStart = undefined; });
small.addEventListener("change", renderCards);

function updateClock() {
  const now = new Date();
  $("clock").textContent = now.toLocaleTimeString("es", { timeStyle: "short" });
  $("date").textContent = now.toLocaleDateString("es", {
    weekday: "long", day: "numeric", month: "long",
  });
}
updateClock();
setInterval(updateClock, 1000);
refresh();
