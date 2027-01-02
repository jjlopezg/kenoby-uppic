"use strict";

const $ = id => document.getElementById(id);
const panelMode = document.documentElement.dataset.panelMode;
const storageKey = "kenoby-uppic-layout-v1";
const small = matchMedia("(max-width: 600px)");
const catalog = new Map();
const pending = new Set();
const removedDeviceIds = new Set();
const visibleCardNodes = new Map();
const visibleSensorNodes = new Map();
const sensorNumber = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });
const lastSeenFormat = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "short" });
let configuredCameras = new Map();
const shortcutTargets = {
  ictest: ["ICTest", "lab"],
  youtube: ["YouTube", "video"],
  browser: ["Chrome", "browser"],
  spotify: ["Spotify", "spotify"],
  multimedia: ["Multimedia", "music"],
  amazon: ["Amazon Music", "amazon"],
  radio: ["Radio online", "radio"],
  local: ["Local y USB", "music"],
  web: ["Dirección web", "browser"],
  program: ["Programa local", "device"],
};
const sceneGlyphs = new Map([
  ["star", "Estrella"], ["film", "Cine"], ["moon", "Noche"], ["sun", "Día"], ["home", "Casa"],
]);
function sceneGlyph(scene) {
  return sceneGlyphs.has(scene?.icon) ? scene.icon : "star";
}
let saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
let spaces = saved?.spaces;
let cameras = saved?.cameras ?? [];
const whiteLightColor = "#ffffff";
let favoriteLightColors = Array.isArray(saved?.favoriteLightColors)
  ? [...new Set(saved.favoriteLightColors.filter(value => typeof value === "string" && /^#[\da-f]{6}$/i.test(value))
    .map(value => value.toLowerCase()))].filter(value => value !== whiteLightColor)
  : [];
const defaultShortcuts = ["ictest", "youtube", "browser"].map(app => ({
  id: app, label: shortcutTargets[app][0], app, inDock: true,
}));
const savedShortcuts = saved?.shortcuts ?? [];
let shortcuts = saved?.dockCustomized ? savedShortcuts : [...defaultShortcuts, ...savedShortcuts];
let headerSensors = Array.isArray(saved?.headerSensors) ? saved.headerSensors : [];
let editingHeaderSensor = "";
let alarms = saved?.alarms ?? [];
let calendarEvents = saved?.calendarEvents ?? [];
let reminders = Array.isArray(saved?.reminders) ? saved.reminders : [];
let sceneItems = Array.isArray(saved?.sceneItems) ? saved.sceneItems : [];
let sensorSources = new Map();
let current = saved?.current;
let page = 0;
let toastTimer;
let pointerStart;
let cardSwipeUntil = 0;
let refreshing = false;
let refreshTimer;
let protectedReads;
let nextConnectionRefresh = 0;
let bluetoothAvailable = false;
let cameraPreview;
let cameraMonitor;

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

function updateText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function syncVisibleNodes(container, entries, nodes, keyFor, create, update) {
  const active = document.activeElement;
  const label = container.contains(active) ? active.getAttribute("aria-label") : null;
  const ids = new Set(entries.map(entry => entry.id));
  for (const [id, { element }] of nodes) {
    if (!ids.has(id)) {
      element.remove();
      nodes.delete(id);
    }
  }
  entries.forEach((entry, index) => {
    const key = keyFor(entry);
    let current = nodes.get(entry.id);
    if (current?.key !== key) {
      const element = create(entry);
      current?.element.replaceWith(element);
      current = { key, element };
      nodes.set(entry.id, current);
    }
    if (container.children[index] !== current.element) {
      container.insertBefore(current.element, container.children[index] ?? null);
    }
    update(current.element, entry);
  });
  if (label && document.activeElement !== active) {
    [...container.querySelectorAll("button")].find(control => control.getAttribute("aria-label") === label)
      ?.focus({ preventScroll: true });
  }
}

function lastSeenText(value) {
  return value ? `Última respuesta: ${lastSeenFormat.format(new Date(value))}` : "";
}

function notify(message) {
  $("message").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("message").textContent = ""; }, 4200);
}

async function panelFetch(path, options = {}) {
  const headers = new Headers(options.headers);
  if (panelMode) headers.set("X-Upic-Mode", panelMode);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 409) {
    const result = await response.clone().json().catch(() => null);
    if (result?.modeChanged) {
      location.reload();
      throw new Error(result.error);
    }
  }
  return response;
}

async function request(path, data) {
  const res = await panelFetch(path, data === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error || "No se pudo completar la operación."), {
    offline: result.offline === true,
  });
  return result;
}

function reportDiagnostic(event) {
  request("/api/diagnostics", { event }).catch(() => {});
}

function startDeviceUpdate(id) {
  pending.add(id);
  protectedReads?.add(id);
}

function updateDevicePower(id, on) {
  const card = catalog.get(id);
  if (card && on != null) {
    catalog.set(id, { ...card, on, status: "", loading: false, offline: false, lastSeen: undefined });
  }
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      spaces, current, cameras, shortcuts, dockCustomized: true, headerSensors, alarms, calendarEvents, sceneItems,
      favoriteLightColors, reminders,
      weather: weatherSettings,
    }));
  } catch {
    notify("El navegador no pudo guardar los ajustes.");
  }
}

function migrateSavedSpaces() {
  if (!Array.isArray(saved?.homes)) return;
  const localSpaces = new Map();
  for (const home of saved.homes) {
    if (!home?.port && Array.isArray(home?.spaces)) {
      for (const space of home.spaces) {
        if (!localSpaces.has(space.id)) localSpaces.set(space.id, space);
      }
    }
    if (home?.id) {
      try { localStorage.removeItem("upic-home-read-" + home.id); } catch {}
    }
  }
  if (localSpaces.size) spaces = [...localSpaces.values()];
  persist();
}

function activeSpace() { return spaces?.find(space => space.id === current); }

function cardPlacementInputs(container, id) {
  return new Map((spaces ?? []).map(space => {
    const choice = node("label", "option");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.checked = space.cards.includes(id);
    choice.append(checkbox, document.createTextNode(space.label));
    container.append(choice);
    return [space, checkbox];
  }));
}

function applyCardPlacement(id, placement) {
  for (const [space, checkbox] of placement) {
    if (checkbox.checked && !space.cards.includes(id)) space.cards.push(id);
    else if (!checkbox.checked) space.cards = space.cards.filter(card => card !== id);
  }
}

function selectSpace(id) {
  stopCameraPreview();
  current = id;
  page = 0;
  $("cards").scrollTop = 0;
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

function renderSensors() {
  const container = $("sensors");
  const entries = headerSensors.filter(entry => sensorSources.has(entry.source)).map(entry => {
    const sensor = sensorSources.get(entry.source);
    return { ...entry, sensor, label: entry.label || sensor?.label || "Sensor no disponible",
      glyph: entry.icon || sensor?.icon || "device" };
  });
  syncVisibleNodes(container, entries, visibleSensorNodes, entry => JSON.stringify([entry.source, entry.label, entry.glyph]),
    entry => {
    const sensorBox = button("", () => sensorHistory.openSensor(entry.source, sensorSources.get(entry.source),
      entry.label, () => visibleSensorNodes.get(entry.id)?.element.focus({ preventScroll: true })), "sensor");
    sensorBox.dataset.id = entry.id;
    sensorBox.setAttribute("aria-haspopup", "dialog");
    const reading = node("span");
    reading.append(node("span", "sensor-label", entry.label), node("span", "sensor-value"));
    sensorBox.append(icon(entry.glyph), reading);
    return sensorBox;
  }, (sensorBox, { sensor, label }) => {
    const value = sensor?.value == null ? "—" : `${sensorNumber.format(sensor.value)} ${sensor.unit}`;
    const status = sensor?.offline ? ["Sin conexión", lastSeenText(sensor.lastSeen)].filter(Boolean).join(" · ") : "";
    updateText(sensorBox.querySelector(".sensor-value"), value);
    if (sensorBox.disabled !== !sensor) sensorBox.disabled = !sensor;
    if (sensorBox.title !== status) sensorBox.title = status;
    const description = [`Ver historial de ${label}`, value, status].filter(Boolean).join(" · ");
    if (sensorBox.getAttribute("aria-label") !== description) sensorBox.setAttribute("aria-label", description);
  });
  container.hidden = !entries.length;
  if (typeof sensorHistory !== "undefined") sensorHistory.updateSensors(sensorSources);
}

function renderSensorList() {
  $("header-sensor-empty").hidden = headerSensors.length > 0;
  $("header-sensor-list").replaceChildren(...headerSensors.map(entry => {
    const sensor = sensorSources.get(entry.source);
    const label = entry.label || sensor?.label || "Sensor no disponible";
    const row = node("li", "device-row");
    const badge = node("span", "device-row-icon");
    badge.append(icon(entry.icon || sensor?.icon || "device"));
    const info = node("div", "device-row-info");
    info.append(node("strong", "", label));
    if (!sensor || sensor.label !== label) info.append(node("small", "", sensor?.label || "Origen no disponible"));
    const actions = node("div", "device-row-actions");
    const edit = button("Editar", () => openSensorEditor(entry), "quiet");
    const remove = button("Quitar", () => {
      headerSensors = headerSensors.filter(item => item.id !== entry.id);
      persist();
      renderSensors();
      renderSensorList();
      $("add-header-sensor").focus();
      $("header-sensor-message").textContent = "Lectura retirada de la cabecera.";
    }, "quiet");
    edit.setAttribute("aria-label", "Editar " + label);
    remove.setAttribute("aria-label", "Quitar " + label);
    actions.append(edit, remove);
    row.append(badge, info, actions);
    return row;
  }));
}

function renderSensorSettings() {
  $("header-sensor-overview").hidden = false;
  $("sensor-form").hidden = true;
  $("settings-title").textContent = "Sensores";
  $("header-sensor-message").textContent = "";
  setSettingsBack();
  renderSensorList();
}

let headerCardPlacement = new Map();
function renderHeaderCardPlacement(source) {
  const id = sensorSources.get(source)?.device_id;
  const choices = $("header-sensor-card-spaces");
  choices.replaceChildren();
  headerCardPlacement = catalog.get(id)?.cardType?.view === "sensor" ? cardPlacementInputs(choices, id) : new Map();
  $("header-sensor-card").hidden = !headerCardPlacement.size;
}

function openSensorEditor(entry) {
  editingHeaderSensor = entry?.id ?? "";
  $("header-sensor-overview").hidden = true;
  $("sensor-form").hidden = false;
  $("settings-title").textContent = entry ? "Editar lectura" : "Añadir lectura";
  setSettingsBack("Volver a Sensores", () => {
    renderSensorSettings();
    $("add-header-sensor").focus();
  });
  const source = $("header-sensor-source");
  source.replaceChildren(new Option("Selecciona un sensor", ""), ...[...sensorSources].map(([key, sensor]) =>
    new Option(`${sensor.label} · ${sensor.unit}`, key)));
  source.value = entry?.source ?? "";
  $("header-sensor-name").value = entry?.label ?? "";
  $("header-sensor-name").placeholder = sensorSources.get(source.value)?.label ?? "";
  $("header-sensor-icon").value = entry?.icon ?? "";
  renderHeaderCardPlacement(source.value);
  $("save-header-sensor").disabled = !sensorSources.size;
  $("header-sensor-message").textContent = sensorSources.size ? "" : "No hay sensores disponibles.";
  source.focus();
}

$("add-header-sensor").addEventListener("click", () => openSensorEditor());
$("header-sensor-source").addEventListener("change", event => {
  $("header-sensor-name").placeholder = sensorSources.get(event.target.value)?.label ?? "";
  renderHeaderCardPlacement(event.target.value);
});
$("sensor-form").addEventListener("submit", event => {
  event.preventDefault();
  const source = $("header-sensor-source").value;
  if (!sensorSources.has(source)) return;
  const id = editingHeaderSensor;
  const entry = {
    id: id || crypto.randomUUID(), source, label: $("header-sensor-name").value.trim(),
    icon: $("header-sensor-icon").value,
  };
  headerSensors = id ? headerSensors.map(item => item.id === id ? entry : item) : [...headerSensors, entry];
  applyCardPlacement(sensorSources.get(source).device_id, headerCardPlacement);
  persist();
  renderSensors();
  if (activeSpace()) renderSettings();
  renderCards();
  renderSensorSettings();
  $("add-header-sensor").focus();
  $("header-sensor-message").textContent = "Lectura guardada.";
});

function viewerURL(raw) {
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

function showCamera(camera) {
  stopCameraPreview();
  const dialog = $("camera");
  const view = $("camera-view");
  const actions = $("camera-actions");
  const status = $("camera-status");
  $("camera-title").textContent = camera.label;
  const url = viewerURL(camera.viewer);
  const demo = panelMode === "demo";
  let playing = false;
  const movement = node("div", "camera-movement");
  movement.setAttribute("role", "group");
  movement.setAttribute("aria-label", "Movimiento de la cámara");
  movement.hidden = true;
  const movementStatus = node("output", "camera-movement-status");
  movementStatus.setAttribute("aria-live", "polite");
  const play = button("Detener directo", () => {
    if (playing) {
      playing = false;
      view.replaceChildren(node("p", "", "Directo detenido."));
      updateActions();
    } else {
      start();
    }
  });
  const reload = button("Recargar", start, "quiet");
  const fullscreen = button("Pantalla completa", async () => {
    try {
      await view.requestFullscreen();
      status.textContent = "";
    } catch {
      status.textContent = "No se pudo abrir la pantalla completa.";
    }
  }, "quiet");

  function updateActions() {
    play.textContent = playing ? "Detener directo" : "Iniciar directo";
    reload.hidden = demo || !playing;
    fullscreen.hidden = demo || !playing || !document.fullscreenEnabled;
    status.textContent = "";
  }

  function start() {
    playing = true;
    updateActions();
    if (demo) {
      view.replaceChildren(node("p", "", "Directo simulado · Modo Demo"));
      return;
    }
    const frame = node("iframe", "camera-frame");
    frame.title = camera.label;
    frame.allow = "autoplay; fullscreen";
    frame.referrerPolicy = "no-referrer";
    frame.src = url;
    view.replaceChildren(frame, movement);
  }

  actions.replaceChildren();
  status.textContent = "";
  if (demo || url) {
    actions.append(play, reload, fullscreen);
    start();
  } else {
    view.replaceChildren(node("p", "", "Configura esta cámara en Ajustes → Dispositivos."));
  }
  dialog.showModal();
  if (!demo && url && camera.id) {
    request("/api/cameras/ptz?id=" + encodeURIComponent(camera.id)).then(({ directions }) => {
      if (!dialog.open || !directions.length) return;
      const buttons = [];
      for (const [direction, arrow, label] of [
        ["up", "↑", "Mover arriba"], ["left", "←", "Mover a la izquierda"],
        ["right", "→", "Mover a la derecha"], ["down", "↓", "Mover abajo"],
      ]) {
        if (!directions.includes(direction)) continue;
        const control = button(arrow, async () => {
          if (!playing || !dialog.open) return;
          for (const item of buttons) item.disabled = true;
          movementStatus.textContent = "";
          try {
            await request("/api/cameras/ptz", { id: camera.id, direction });
          } catch (error) {
            movementStatus.textContent = error.message;
          } finally {
            for (const item of buttons) item.disabled = false;
          }
        });
        control.dataset.direction = direction;
        control.setAttribute("aria-label", label);
        buttons.push(control);
      }
      if (buttons.length) {
        movement.replaceChildren(...buttons, movementStatus);
        movement.hidden = false;
      }
    }).catch(() => {});
  }
  dialog.addEventListener("close", () => {
    view.replaceChildren();
    actions.replaceChildren();
    restoreCardFocus(camera.id);
  }, { once: true });
}

function registerCameras() {
  for (const [id, card] of catalog) if (card.kind === "camera" && card.custom) catalog.delete(id);
  for (const camera of cameras) catalog.set(camera.id, { ...camera, kind: "camera", custom: true });
}

function stopCameraPreview() {
  if (!cameraPreview) return;
  const { tile, area, toggle } = cameraPreview;
  const video = area.querySelector("video");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  area.replaceChildren();
  area.hidden = true;
  toggle.textContent = "Vista previa";
  toggle.setAttribute("aria-pressed", "false");
  delete tile.dataset.preview;
  cameraPreview = undefined;
}

function addCameraPreview(tile, card, mediaArea, actions) {
  const viewer = viewerURL(card.viewer);
  const demo = panelMode === "demo";
  const url = viewer && new URL(viewer);
  const source = url?.searchParams.get("src");
  if (!demo && (!url?.pathname.endsWith("/stream.html") || !/^[\p{L}\p{N}_. -]{1,80}$/u.test(source ?? ""))) return;
  const area = node("div", "camera-card-preview");
  area.hidden = true;
  const toggle = button("Vista previa", () => {
    const active = cameraPreview?.tile === tile;
    stopCameraPreview();
    if (active) return;
    cameraPreview = { tile, area, toggle };
    area.hidden = false;
    tile.dataset.preview = "true";
    toggle.textContent = "Detener";
    toggle.setAttribute("aria-pressed", "true");
    if (demo) {
      area.append(node("span", "", "Vista previa simulada"));
      return;
    }
    const video = node("video");
    video.defaultMuted = true;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.addEventListener("error", () => {
      if (cameraPreview?.tile === tile) area.replaceChildren(node("span", "", "Vista previa no disponible"));
    }, { once: true });
    const media = new URL("api/stream.mp4", url);
    media.search = new URLSearchParams({ src: source, video: "" });
    video.src = media.href;
    area.append(video);
    video.play().catch(() => {});
  }, "camera-preview-toggle");
  toggle.setAttribute("aria-label", "Vista previa de " + card.label);
  toggle.setAttribute("aria-pressed", "false");
  mediaArea.append(area);
  actions.prepend(toggle);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopCameraPreview();
});

const monitorSetting = $("camera-monitor-enabled");
const monitorLaunch = $("open-camera-monitor");
const monitorKey = "upic-camera-monitor-enabled";
try { monitorSetting.checked = localStorage.getItem(monitorKey) === "true"; } catch {}
monitorLaunch.disabled = !monitorSetting.checked;
monitorSetting.addEventListener("change", () => {
  try { localStorage.setItem(monitorKey, String(monitorSetting.checked)); }
  catch {
    monitorSetting.checked = !monitorSetting.checked;
    return notify("No se pudo guardar el ajuste del monitor.");
  }
  monitorLaunch.disabled = !monitorSetting.checked;
  if (!monitorSetting.checked) cameraMonitor?.close();
});
monitorLaunch.addEventListener("click", () => {
  cameraMonitor = window.open("/cameras", "upic-camera-monitor", "popup,width=1000,height=660");
  if (cameraMonitor) cameraMonitor.focus();
  else notify("Permite las ventanas emergentes para abrir el monitor de cámaras.");
});

const energyMetrics = {
  power: ["Potencia actual", "W"],
  today: ["Consumo de hoy", "kWh"],
  month: ["Consumo del mes", "kWh"],
  total: ["Consumo acumulado", "kWh"],
  since_reboot: ["Consumo desde el reinicio", "kWh"],
  voltage: ["Tensión", "V"],
  current: ["Corriente", "A"],
  frequency: ["Frecuencia", "Hz"],
};

const deviceControlLabels = {
  brightness: "Brillo", temperature: "Temperatura de color", color: "Color", effect: "Efecto",
  mode: "Modo", preset: "Ajuste predefinido", white: "Usar luz blanca", flash: "Parpadeo breve",
  auto_off: "Apagado automático", auto_off_minutes: "Apagar tras (minutos)", led: "Indicador LED",
  child_lock: "Bloquear botón físico", power_restore: "Al volver la corriente",
};

function restoreCardFocus(id) {
  [...$("cards").querySelectorAll(".device-card-open")].find(button => button.dataset.id === id)?.focus();
}

function showDeviceControls(card) {
  const dialog = $("device-controls");
  const fields = $("device-fields");
  const output = $("device-status");
  const energy = $("device-energy");
  const emptyEnergy = $("device-energy-empty");
  const refreshEnergy = $("refresh-energy");
  const light = card.kind === "light";
  const endpoint = light ? "/api/light" : "/api/plug";
  const noun = light ? "luz" : "enchufe";
  const refreshLabel = light ? "Actualizar estado" : "Actualizar lecturas";
  const path = endpoint + "?id=" + encodeURIComponent(card.id);
  let state;
  let busy = false;
  let meterShown = false;
  let meterPolling = false;
  let updateVersion = 0;
  $("device-title").textContent = card.label;
  dialog.dataset.kind = card.kind;
  const lightIcon = $("light-header-icon");
  const lightPower = $("light-header-power");
  const heading = dialog.querySelector(".dialog-heading");
  lightIcon.hidden = lightPower.hidden = !light;
  lightPower.replaceChildren();
  heading.classList.toggle("light-hero", light);
  fields.replaceChildren();
  energy.hidden = true;
  emptyEnergy.hidden = true;
  refreshEnergy.onclick = () => update();
  refreshEnergy.textContent = refreshLabel;
  output.textContent = "";
  dialog.showModal();
  let open = true;
  dialog.addEventListener("close", () => {
    open = false;
    clearInterval(meterTimer);
    if (!dialog.open) {
      sensorHistory.closeEnergy(card.id);
      restoreCardFocus(card.id);
    }
  }, { once: true });

  const meterTimer = setInterval(async () => {
    if (!meterShown || meterPolling || busy || document.hidden || pending.has(card.id)) return;
    const version = updateVersion;
    meterPolling = true;
    try {
      const current = await request(path);
      if (open && version === updateVersion) {
        const reconnecting = state?.on == null;
        acceptReading(current);
        if (reconnecting) paint();
        else paintEnergy();
      }
    } catch (error) {
      if (open && version === updateVersion) {
        showFailure(error, true);
        paint();
      }
    } finally {
      meterPolling = false;
    }
  }, 8000);

  function colorFavorites(value, temperature) {
    const currentColor = value?.toLowerCase();
    const section = node("div", "light-favorites");
    const title = node("span", "light-favorites-title", "Colores preferidos");
    const palette = node("div", "light-favorite-colors");
    palette.setAttribute("role", "group");
    palette.setAttribute("aria-label", title.textContent);
    for (const color of value === undefined ? [] : [whiteLightColor, ...favoriteLightColors]) {
      const name = color === whiteLightColor ? "Blanco" : color.toUpperCase();
      const apply = button("", () => update({ setting: "color", value: color }), "quiet");
      const chip = node("span", "light-favorite-chip");
      chip.style.backgroundColor = color;
      apply.append(chip);
      if (color === whiteLightColor) apply.append(node("span", "", name));
      apply.id = "favorite-light-" + color.slice(1);
      apply.title = name;
      apply.setAttribute("aria-label", name);
      apply.setAttribute("aria-pressed", String(currentColor === color));
      apply.disabled = busy || state.on == null;
      palette.append(apply);
    }
    if (temperature) {
      const { min, max, step } = temperature;
      const maxStep = Math.floor((max - min) / step);
      const closestStep = kelvin => min + step * Math.max(0, Math.min(maxStep, Math.round((kelvin - min) / step)));
      const seen = new Set();
      for (const [name, kelvin, tone] of [
        ["Cálida", 2700, "#ffc879"], ["Neutra", 4000, "#fff1d9"], ["Fría", 6500, "#d8ecff"],
      ]) {
        const target = closestStep(kelvin);
        if (seen.has(target)) continue;
        seen.add(target);
        const apply = button(name, () => update({ setting: "temperature", value: target }), "quiet");
        const chip = node("span", "light-favorite-chip");
        chip.style.backgroundColor = tone;
        chip.setAttribute("aria-hidden", "true");
        apply.prepend(chip);
        apply.id = "favorite-light-temperature-" + target;
        apply.title = target + " K";
        apply.disabled = busy || state.on == null;
        palette.append(apply);
      }
    }
    section.append(title, palette);
    if (currentColor && currentColor !== whiteLightColor) {
      const saved = favoriteLightColors.includes(currentColor);
      const save = button(saved ? "Quitar color" : "Guardar color", () => {
        favoriteLightColors = saved ? favoriteLightColors.filter(color => color !== currentColor)
          : [...favoriteLightColors, currentColor];
        persist();
        paint();
      }, "quiet light-favorite-save");
      save.id = "favorite-light-save";
      save.disabled = busy || state.on == null;
      section.append(save);
    }
    return section;
  }

  function paint() {
    if (!open || !dialog.open || !state) return;
    const focused = document.activeElement;
    const focus = fields.contains(focused) || lightPower.contains(focused) ? focused.id : "";
    const advancedWasOpen = fields.querySelector(".light-advanced")?.open;
    const power = button((state.on ? "Apagar " : "Encender ") + noun, () => update(null));
    power.id = card.kind + "-power";
    power.disabled = busy || state.on == null;
    fields.replaceChildren();
    if (!light) fields.append(power);
    const primarySettings = ["brightness", "temperature", "color"];
    const settings = Object.entries(state.controls);
    const lightControls = node("div", "light-primary-controls");
    const lightBars = node("div", "light-bars");
    const advanced = node("details", "light-advanced");
    advanced.append(node("summary", "", "Más funciones"));
    advanced.open = !!advancedWasOpen;
    if (light) {
      lightIcon.style.removeProperty("--lamp-color");
      const tint = state.controls.color?.value;
      if (state.on && /^#[\da-f]{6}$/i.test(tint ?? "")) lightIcon.style.setProperty("--lamp-color", tint);
      power.setAttribute("aria-label", power.textContent);
      power.replaceChildren(icon("power"), node("span", "", state.on ? "Apagar" : "Encender"));
      heading.dataset.on = String(state.on === true);
      lightPower.replaceChildren(power);
      const priority = new Map(primarySettings.map((setting, index) => [setting, index]));
      settings.sort(([left], [right]) => (priority.get(left) ?? primarySettings.length)
        - (priority.get(right) ?? primarySettings.length));
    }
    for (const [setting, info] of settings) {
      const labelText = deviceControlLabels[setting];
      if (!labelText) continue;
      const group = !light ? fields : setting === "color" ? lightControls :
        primarySettings.includes(setting) ? lightBars : advanced;
      if (info.type === "action") {
        const action = button(labelText, () => update({ setting, value: true }), "quiet");
        action.id = card.kind + "-" + setting;
        action.disabled = busy || state.on == null;
        group.append(action);
        continue;
      }
      const wrapper = node("div", "device-setting");
      if (light) wrapper.dataset.setting = setting;
      const lightColor = light && setting === "color";
      const label = node("label", "", lightColor ? "Color actual" : labelText);
      const control = node(info.options ? "select" : "input");
      control.id = card.kind + "-" + setting;
      label.htmlFor = control.id;
      control.disabled = busy || state.on == null;
      wrapper.append(label);
      let controlContainer = wrapper;
      if (info.options) {
        control.append(new Option("Selecciona una opción", "", false, false));
        for (const option of info.options) {
          control.append(new Option(info.option_labels?.[option] ?? option, option));
        }
        control.value = info.value ?? "";
      } else if (setting === "color") {
        control.type = "color";
        const tint = /^#[\da-f]{6}$/i.test(info.value ?? "") ? info.value : "";
        if (tint) control.value = tint;
        else control.disabled = true;
        if (lightColor) {
          control.title = "Cambiar color";
          const swatch = node("div", "light-color-picker");
          swatch.style.backgroundColor = tint;
          if (tint) swatch.append(node("span", "", "Cambiar color"));
          const reading = node("output", "light-color-value", tint ? tint.toUpperCase() : "Sin lectura");
          reading.htmlFor = control.id;
          wrapper.append(reading, swatch, colorFavorites(tint, state.controls.temperature));
          controlContainer = swatch;
        }
      } else if (info.type === "toggle") {
        control.type = "checkbox";
        control.checked = info.value;
      } else if (info.type === "number") {
        control.type = "number";
        control.min = info.min;
        control.max = info.max;
        control.step = 1;
        control.value = info.value;
      } else {
        control.type = "range";
        control.min = info.min;
        control.max = info.max;
        control.step = info.step;
        control.value = info.value;
        const displayed = node("output");
        displayed.htmlFor = control.id;
        const paintValue = () => {
          displayed.textContent = control.value + (setting === "brightness" ? (light ? " %" : "%") : " K");
          if (light && setting === "brightness") {
            const span = Number(control.max) - Number(control.min);
            const progress = span > 0 ? 100 * (control.valueAsNumber - Number(control.min)) / span : 0;
            control.style.setProperty("--brightness-fill", progress + "%");
          }
        };
        paintValue();
        control.addEventListener("input", paintValue);
        wrapper.append(displayed);
      }
      control.addEventListener("change", () => {
        if (control.type === "checkbox") return update({ setting, value: control.checked });
        if (control.type === "number") {
          if (!control.value || !control.reportValidity()) {
            control.value = info.value;
            return;
          }
          return update({ setting, value: control.valueAsNumber });
        }
        if (control.type !== "range" && !control.value) return;
        update({ setting, value: control.type === "range" ? Number(control.value) : control.value });
      });
      controlContainer.append(control);
      if (light && control.type === "range" && primarySettings.includes(setting)) {
        const scale = node("div", "light-scale");
        scale.setAttribute("aria-hidden", "true");
        scale.append(node("span", "", setting === "brightness" ? control.min + " %" : "Cálida"),
          node("span", "", setting === "brightness" ? control.max + " %" : "Fría"));
        wrapper.append(scale);
      }
      group.append(wrapper);
    }
    if (light) {
      if (lightBars.childElementCount) lightControls.prepend(lightBars);
      if (!state.controls.color && state.controls.temperature) {
        lightControls.append(colorFavorites(undefined, state.controls.temperature));
      }
      if (lightControls.childElementCount) fields.append(lightControls);
      if (advanced.childElementCount > 1) fields.append(advanced);
    }
    paintEnergy();
    if (focus) document.getElementById(focus)?.focus();
  }

  function paintEnergy() {
    if (!open || !dialog.open || !state) return;
    const readings = [];
    for (const [key, [label, unit]] of Object.entries(energyMetrics)) {
      const value = state.metrics?.[key];
      if (!Number.isFinite(value)) continue;
      const row = node("div");
      const formatted = value.toLocaleString("es-ES", { maximumFractionDigits: unit === "kWh" || unit === "A" ? 3 : 1 });
      row.append(node("dt", "", label), node("dd", "", formatted + " " + unit));
      readings.push(row);
    }
    $("energy-readings").replaceChildren(...readings);
    emptyEnergy.hidden = light || state.on == null || readings.length > 0;
    emptyEnergy.textContent = "Conectado. Sin mediciones de consumo disponibles.";
    refreshEnergy.disabled = busy;
    if (!meterShown && readings.length) {
      meterShown = true;
      energy.hidden = false;
      sensorHistory.openEnergy(card, state.metrics);
    } else if (meterShown) {
      sensorHistory.updateEnergy(card.id, state.metrics ?? {});
    }
  }

  function acceptReading(current) {
    state = current;
    updateDevicePower(card.id, state.on);
    refreshEnergy.textContent = refreshLabel;
    output.textContent = state.on == null ? "Configura el dispositivo en Ajustes → Dispositivos." :
      state.demo ? "Modo Demo" : "";
  }

  function showFailure(error, reading) {
    if (reading || error.offline) {
      state = { ...state, on: null, controls: state?.controls ?? {}, metrics: {} };
      refreshEnergy.textContent = "Reintentar conexión";
    }
    output.textContent = error.message;
  }

  async function update(change) {
    if (busy || pending.has(card.id)) return;
    updateVersion++;
    busy = true;
    startDeviceUpdate(card.id);
    for (const field of fields.querySelectorAll("button, input, select")) field.disabled = true;
    if (lightPower.firstElementChild) lightPower.firstElementChild.disabled = true;
    refreshEnergy.disabled = true;
    output.textContent = change === undefined ? "Consultando dispositivo…" : "Aplicando ajuste…";
    try {
      if (change === null) {
        const power = await request("/api/power", { id: card.id, on: !state.on });
        state.on = power.on;
        updateDevicePower(card.id, power.on);
      }
      const current = change ? await request(endpoint, { id: card.id, ...change }) : await request(path);
      if (open && dialog.open) acceptReading(current);
      else updateDevicePower(card.id, current.on);
    } catch (error) {
      if (open && dialog.open) showFailure(error, change === undefined);
    } finally {
      pending.delete(card.id);
      busy = false;
      renderCards();
      paint();
    }
  }
  update();
}

function setCardAction(control, label) {
  control.setAttribute("aria-label", label);
  control.replaceChildren(node("span", "card-action-label", control.textContent), icon("play", "card-action-icon"));
  return control;
}

function renderCard(card) {
  const tile = node("article", "card");
  if (card.kind === "scene") return renderSceneCard(tile, card);
  if (card.kind === "weather") return renderWeatherCard(tile, card);
  const glyph = icon(card.kind === "app" ? shortcutTargets[card.app][1] :
    card.cardType?.icon ?? (card.kind === "switch" ? "power" : card.kind), "device-icon");
  const title = node("span", "card-title", card.label);
  const camera = card.kind === "camera";
  const light = card.kind === "light";
  if (light) tile.classList.add("light-card");
  const actionable = card.cardType?.view === "actions";
  const sensor = card.cardType?.view === "sensor";
  if (camera || actionable || sensor || card.kind === "light" || card.kind === "plug") {
    const open = button("", event => {
      if (event.detail === 0 || performance.now() >= cardSwipeUntil) {
        const latest = catalog.get(card.id);
        if (camera) showCamera(latest);
        else if (actionable) showActionCard(latest);
        else if (sensor) {
          const measurements = sensorMeasurements(card.id);
          if (measurements.length) sensorHistory.openSensorGroup(measurements, latest.label, () => restoreCardFocus(card.id));
          else notify("Todavía no hay lecturas de este sensor.");
        } else showDeviceControls(latest);
      }
    }, "device-card-open");
    open.dataset.id = card.id;
    open.setAttribute("aria-haspopup", "dialog");
    open.setAttribute("aria-label", "Controles de " + card.label);
    if (camera) {
      tile.classList.add("camera-card");
      const media = node("div", "camera-card-media");
      media.append(glyph);
      const footer = node("div", "camera-card-footer");
      const actions = node("div", "camera-card-actions");
      open.classList.add("camera-direct");
      open.textContent = "Ver directo";
      setCardAction(open, "Ver directo de " + card.label + " desde el panel");
      for (const target of [media, title]) target.addEventListener("click", () => {
        if (performance.now() >= cardSwipeUntil) open.click();
      });
      actions.append(open);
      footer.append(title, actions);
      tile.append(media, footer);
      addCameraPreview(tile, card, media, actions);
      return tile;
    }
    open.append(glyph, title);
    tile.append(open);
  } else {
    tile.append(glyph, title);
  }
  if (actionable || sensor) {
    tile.append(node("div", "card-status"));
    return tile;
  }
  if (card.kind === "app") {
    tile.append(setCardAction(button("Abrir", () => launch(card.app), "card-open"), "Abrir " + card.label));
    return tile;
  }
  const toggle = button("", () => changePower(catalog.get(card.id)), "switch");
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", card.label);
  if (light) {
    toggle.classList.add("light-power");
    toggle.append(icon("power"));
  } else {
    toggle.append(node("span", "track"));
  }
  tile.append(toggle);
  tile.append(node("div", "card-status"));
  return tile;
}

function sensorMeasurements(id) {
  return [...sensorSources].filter(([, reading]) => reading.device_id === id);
}

function updateCard(tile, card) {
  if (card.kind === "weather") return updateWeatherCard(tile);
  const on = String(card.on === true);
  if (tile.dataset.on !== on) tile.dataset.on = on;
  if (card.kind === "scene") {
    const activate = tile.querySelector("button");
    const running = runningScenes.has(card.id);
    if (activate.disabled !== running) activate.disabled = running;
    updateText(activate.querySelector(".card-action-label"), running ? "Aplicando…" : "Activar");
    return;
  }
  const busy = pending.has(card.id);
  const open = tile.querySelector(".device-card-open");
  if (open && open.disabled !== busy) open.disabled = busy;
  const toggle = tile.querySelector(".switch");
  if (toggle) {
    if (toggle.getAttribute("aria-checked") !== on) toggle.setAttribute("aria-checked", on);
    const disabled = card.on == null || busy;
    if (toggle.disabled !== disabled) toggle.disabled = disabled;
  }
  const status = tile.querySelector(".card-status");
  if (!status) return;
  let text = card.status || (card.loading ? "Consultando…" : "");
  let lastSeen = card.lastSeen;
  if (card.cardType?.view === "sensor") {
    const measurements = sensorMeasurements(card.id).map(([, reading]) => reading);
    const current = measurements.filter(reading => reading.value != null).slice(0, 2);
    text = current.map(reading => `${sensorNumber.format(reading.value)} ${reading.unit}`).join(" · ");
    if (!text) {
      text = measurements.some(reading => reading.offline) ? "Sin lecturas recientes" : "Esperando lecturas";
      lastSeen = measurements.map(reading => reading.lastSeen).filter(Boolean).sort().at(-1);
    }
  }
  const detail = [text, lastSeenText(lastSeen)].filter(Boolean).join(" · ");
  updateText(status, detail);
  if (status.hidden !== !detail) status.hidden = !detail;
}

function showActionCard(card) {
  const dialog = $("action-card");
  const controls = $("action-card-buttons");
  const output = $("action-card-message");
  const stateLabel = $("action-card-state");
  const readings = $("action-card-readings");
  const path = "/api/devices/card";
  let busy = false;
  let open = true;
  $("action-card-title").textContent = card.label;
  stateLabel.textContent = "Consultando estado…";
  controls.replaceChildren();
  readings.replaceChildren();
  output.textContent = "";
  dialog.showModal();
  const timer = setInterval(() => { if (!document.hidden) update(); }, 3500);
  dialog.addEventListener("close", () => {
    open = false;
    clearInterval(timer);
    if (!dialog.open) restoreCardFocus(card.id);
  }, { once: true });

  async function update(action) {
    if (!open || !dialog.open || busy) return;
    busy = true;
    if (action) {
      startDeviceUpdate(card.id);
      for (const control of controls.children) control.disabled = true;
    }
    try {
      const state = action ? await request(path, { id: card.id, action: action.id, confirmed: action.confirm }) :
        await request(path + "?id=" + encodeURIComponent(card.id));
      if (!open || !dialog.open) return;
      stateLabel.textContent = state.status;
      const saved = catalog.get(card.id);
      if (saved && state.status !== saved.status) {
        protectedReads?.add(card.id);
        catalog.set(card.id, { ...saved, status: state.status, loading: false, offline: false, lastSeen: undefined });
        renderCards();
      }
      readings.replaceChildren(...(state.readings ?? []).flatMap(reading =>
        [node("dt", "", reading.label), node("dd", "", reading.value)]));
      const focus = document.activeElement?.dataset.cardAction;
      if (action || controls.children.length !== state.actions.length || state.actions.some((item, index) =>
        controls.children[index]?.dataset.cardAction !== item.id)) {
        controls.replaceChildren(...state.actions.map(item => {
          const control = button(item.label, () => {
            if (!busy && (!item.confirm || confirm(item.label + " · " + card.label + " ¿Confirmas?"))) update(item);
          });
          control.dataset.cardAction = item.id;
          return control;
        }));
        if (focus) [...controls.children].find(control => control.dataset.cardAction === focus)?.focus();
      }
      output.textContent = state.demo ? "Modo Demo" : "";
    } catch (error) {
      if (open && dialog.open) {
        stateLabel.textContent = "Estado no disponible";
        controls.replaceChildren();
        readings.replaceChildren();
        output.textContent = error.message;
      }
    } finally {
      if (action) pending.delete(card.id);
      busy = false;
      if (action) renderCards();
    }
  }
  update();
}

function cardsPerPage() {
  return small.matches ? 8 : 15;
}

function pageCount() {
  const count = activeSpace()?.cards.filter(id => catalog.has(id)).length ?? 0;
  return Math.max(1, Math.ceil(count / cardsPerPage()));
}

function selectPage(next) {
  stopCameraPreview();
  const total = pageCount();
  if (total < 2) return;
  page = (next + total) % total;
  $("cards").scrollTop = 0;
  renderCards();
}

function renderCards() {
  if (!spaces) return;
  const grid = $("cards");
  const size = cardsPerPage();
  const total = pageCount();
  page = Math.min(page, total - 1);
  const cards = activeSpace().cards.filter(id => catalog.has(id)).slice(page * size, (page + 1) * size)
    .map(id => ({ ...catalog.get(id), id }));
  $("order-cards").disabled = activeSpace().cards.filter(id => catalog.has(id)).length < 2;
  const condensed = cards.length > (small.matches ? 4 : 8);
  const columns = small.matches ? Math.min(2, cards.length || 1) : condensed ? 3 :
    cards.length > 4 ? Math.ceil(cards.length / 2) : cards.length || 1;
  const rows = Math.max(1, Math.ceil(cards.length / columns));
  if (grid.style.getPropertyValue("--columns") !== String(columns)) grid.style.setProperty("--columns", columns);
  if (grid.style.getPropertyValue("--rows") !== String(rows)) grid.style.setProperty("--rows", rows);
  if (grid.dataset.compact !== String(rows > 1)) grid.dataset.compact = String(rows > 1);
  grid.toggleAttribute("data-condensed", condensed);
  const placeholder = grid.querySelector(".empty");
  if (cards.length) placeholder?.remove();
  syncVisibleNodes(grid, cards, visibleCardNodes, card => card.kind === "scene" ? JSON.stringify(card) :
    JSON.stringify([card.kind, card.label, card.app, card.cardType, card.viewer, card.place]), renderCard, updateCard);
  if (cameraPreview && (condensed || !cameraPreview.tile.isConnected)) stopCameraPreview();
  if (!cards.length && !placeholder) {
    const empty = node("div", "card empty");
    empty.append(node("p", "", "Aún no hay tarjetas en este espacio."),
      button("Añadir tarjetas", openSettings));
    grid.append(empty);
  }
  const pages = $("pages");
  if (pages.children.length !== total) {
    pages.replaceChildren(...Array.from({ length: total }, (_, index) => {
      const dot = button("", () => selectPage(index));
      dot.setAttribute("aria-label", `Página ${index + 1} de ${total}`);
      return dot;
    }));
  }
  for (const [index, dot] of [...pages.children].entries()) {
    if (index === page && !dot.hasAttribute("aria-current")) dot.setAttribute("aria-current", "page");
    else if (index !== page && dot.hasAttribute("aria-current")) dot.removeAttribute("aria-current");
  }
  refreshWeather();
}

function openCardOrder() {
  stopCameraPreview();
  const space = activeSpace();
  const dialog = $("card-order");
  const list = $("card-order-list");
  const status = $("card-order-status");
  $("card-order-title").textContent = "Ordenar tarjetas · " + space.label;
  status.textContent = "";
  let dragged;
  let target;

  function updateButtons() {
    [...list.children].forEach((row, index, rows) => {
      row.querySelector(".order-up").disabled = index === 0;
      row.querySelector(".order-down").disabled = index === rows.length - 1;
    });
  }

  function move(row, destination, forward) {
    if (!destination || destination === row) return;
    list.insertBefore(row, forward ? destination.nextElementSibling : destination);
    updateButtons();
    status.textContent = `${catalog.get(row.dataset.id)?.label}, posición ${[...list.children].indexOf(row) + 1}.`;
  }

  list.replaceChildren(...space.cards.filter(id => catalog.has(id)).map(id => {
    const row = node("li", "card-order-row");
    row.dataset.id = id;
    const label = catalog.get(id).label;
    const handle = node("span", "card-order-handle", "⠿");
    handle.setAttribute("aria-hidden", "true");
    handle.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0) return;
      dragged = row;
      handle.setPointerCapture(event.pointerId);
      row.dataset.dragging = "true";
    });
    handle.addEventListener("pointermove", event => {
      if (dragged !== row) return;
      const hovered = document.elementFromPoint(event.clientX, event.clientY)?.closest(".card-order-row");
      target?.removeAttribute("data-drop-target");
      target = hovered?.parentElement === list && hovered !== row ? hovered : undefined;
      if (target) target.dataset.dropTarget = "true";
    });
    const finish = event => {
      if (dragged !== row) return;
      const destination = target;
      target?.removeAttribute("data-drop-target");
      row.removeAttribute("data-dragging");
      dragged = target = undefined;
      if (event.type === "pointerup" && destination) {
        move(row, destination, event.clientY >= destination.getBoundingClientRect().top + destination.offsetHeight / 2);
      }
    };
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(event, finish);
    const up = button("↑", () => {
      move(row, row.previousElementSibling, false);
      (up.disabled ? down : up).focus();
    }, "quiet order-up");
    const down = button("↓", () => {
      move(row, row.nextElementSibling, true);
      (down.disabled ? up : down).focus();
    }, "quiet order-down");
    up.setAttribute("aria-label", "Subir " + label);
    down.setAttribute("aria-label", "Bajar " + label);
    row.append(handle, node("span", "", label), up, down);
    return row;
  }));
  updateButtons();
  $("save-card-order").onclick = () => {
    const order = [...list.children].map(row => row.dataset.id);
    const reordered = new Set(order);
    space.cards = [...order, ...space.cards.filter(id => !reordered.has(id))];
    persist();
    renderCards();
  };
  dialog.showModal();
}

$("order-cards").addEventListener("click", openCardOrder);

async function changePower(card) {
  if (pending.has(card.id)) return;
  startDeviceUpdate(card.id);
  renderCards();
  try {
    const result = await request("/api/power", { id: card.id, on: !card.on });
    updateDevicePower(card.id, result.on);
  } catch (error) {
    notify(error.message);
  } finally {
    pending.delete(card.id);
    renderCards();
  }
}

async function refresh() {
  if (refreshing) return;
  clearTimeout(refreshTimer);
  refreshing = true;
  if (Date.now() >= nextConnectionRefresh) {
    nextConnectionRefresh = Date.now() + 8000;
    refreshNetwork();
    refreshBluetoothStatus();
  }
  // Protect commands that were active at any point during this request.
  protectedReads = new Set(pending);
  let delay = 8000;
  try {
    const result = await request("/api/panel");
    if (result.pendingReadings) delay = 1000;
    const versionLabel = $("panel-version");
    versionLabel.hidden = typeof result.version !== "string";
    if (!versionLabel.hidden) versionLabel.textContent = "v" + result.version;
    for (const device of result.devices) {
      if (!protectedReads.has(device.id) && !removedDeviceIds.has(device.id)
          && (!device.loading || !catalog.has(device.id))) {
        catalog.set(device.id, device);
      }
    }
    configuredCameras = new Map(result.cameras.filter(camera => !removedDeviceIds.has(`camera:${camera.id}`)).map(camera => [
      `camera:${camera.id}`, { ...camera, id: `camera:${camera.id}`, kind: "camera" },
    ]));
    for (const [id, camera] of configuredCameras) catalog.set(id, camera);
    registerCameras();
    for (const app of ["multimedia", "spotify", "youtube", "amazon", "radio", "local"]) {
      catalog.set(`app:${app}`, { kind: "app", app, label: shortcutTargets[app][0] });
    }
    if (!Array.isArray(spaces) || !spaces.length) {
      spaces = result.spaces?.length ? result.spaces : [
        { id: "casa", label: "Casa", cards: result.devices.map(d => d.id) },
        { id: "taller", label: "Taller", cards: [] },
        { id: "oficina", label: "Oficina", cards: [] },
      ];
    }
    if (!activeSpace()) current = spaces[0].id;
    $("manage-spaces").disabled = false;
    const hadSources = sensorSources.size > 0;
    sensorSources = new Map(result.sensors.map((sensor, index) =>
      [sensor.id || `sensor:${sensor.label}:${index}`, sensor]));
    renderSensors();
    if (!hadSources && sensorSources.size && !$("sensor-settings").hidden) {
      if ($("sensor-form").hidden) renderSensorList();
      else openSensorEditor(headerSensors.find(entry => entry.id === editingHeaderSensor));
    }
    if (!$("scene-settings").hidden && !$("scene-form").hidden) refreshSceneChoices();
    if (!$("spaces").children.length) renderSpaces();
    renderCards();
  } catch (error) {
    notify(error.message);
  } finally {
    refreshing = false;
    protectedReads = undefined;
    refreshTimer = setTimeout(refresh, delay);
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

const settingsButtons = [...$("settings-menu").querySelectorAll("button")];
let settingsSection;
let settingsSubpageBack;

function setSettingsBack(label, action) {
  settingsSubpageBack = action;
  const control = $("settings-back");
  const text = label ?? (settingsSection ? "Volver a Ajustes" : "Salir de Ajustes");
  control.setAttribute("aria-label", text);
  control.title = text;
}

function showSettingsSection(id) {
  if (id === "space-settings" && !activeSpace()) return;
  const selected = settingsButtons.find(tab => tab.dataset.section === id);
  const previous = settingsSection;
  settingsSection = selected?.dataset.section;
  for (const tab of settingsButtons) {
    $(tab.dataset.section).hidden = tab !== selected;
  }
  const dialog = $("settings");
  $("settings-menu").hidden = Boolean(selected);
  $("panel-mode-settings").hidden = Boolean(selected) || !panelMode;
  setSettingsBack();
  $("settings-title").textContent = selected ? selected.textContent.trim() : "Ajustes";
  dialog.scrollTop = 0;
  if (dialog.open) {
    const focus = selected ? $("settings-back") : settingsButtons.find(tab => tab.dataset.section === previous);
    focus?.focus();
  }
  dialog.dispatchEvent(new CustomEvent("settingssectionchange", { detail: settingsSection }));
  if (id === "wifi-settings") refreshConnectionSettings();
  if (id === "bluetooth-settings") refreshBluetoothDevices();
  if (id === "shortcut-settings") showShortcutList();
  if (id === "device-settings") refreshDevices();
  if (id === "integration-settings") refreshIntegrations();
  if (id === "sensor-settings") renderSensorSettings();
  if (id === "diagnostic-settings") refreshDiagnostics();
  if (id === "scene-settings") showSceneList();
}

for (const tab of settingsButtons) {
  tab.addEventListener("click", () => showSettingsSection(tab.dataset.section));
}
if (panelMode) {
  const toggle = $("panel-mode-toggle");
  const nextMode = panelMode === "demo" ? "real" : "demo";
  toggle.textContent = panelMode === "demo" ? "Modo Demo · Cambiar a Real" : "Modo Real · Cambiar a Demo";
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    $("panel-mode-message").textContent = "";
    try {
      await request("/api/panel-mode", { mode: nextMode });
      location.reload();
    } catch (error) {
      $("panel-mode-message").textContent = error.message;
      toggle.disabled = false;
    }
  });
}
$("settings-back").addEventListener("click", () => {
  if (settingsSubpageBack) settingsSubpageBack();
  else if (settingsSection) showSettingsSection();
  else $("settings").close();
});

function openSettings(section) {
  stopCameraPreview();
  setHomeMenu(false);
  $("settings-message").textContent = "";
  if (activeSpace()) renderSettings();
  showSettingsSection(section);
  $("settings").showModal();
}

function youtubeShortcutMode(shortcut) {
  return shortcut.youtubeMode ?? (shortcut.inDock ? "web" : "panel");
}

async function openShortcut(shortcut) {
  const { app, url, program } = shortcut;
  if (app === "web" || (app === "youtube" && youtubeShortcutMode(shortcut) === "web")) {
    const address = viewerURL(app === "web" ? url : multimedia.webAddress(app));
    if (!address) throw new Error("Introduce una dirección HTTP o HTTPS sin credenciales.");
    window.open(address, "_blank", "noopener,noreferrer");
    return "Enlace enviado al navegador.";
  }
  if (app === "program") {
    const result = await request("/api/shortcuts/program/run", { id: program?.id });
    return result.demo ? "Apertura simulada del programa." : "Programa iniciado.";
  }
  if (app === "multimedia" || multimedia.hasSource(app)) {
    multimedia.open(app);
    return "Aplicación abierta en Upic.";
  }
  if (panelMode === "demo") return "Apertura simulada de " + shortcutTargets[app][0] + ".";
  await request("/api/launch", { app });
  return "Aplicación iniciada.";
}

function renderShortcuts() {
  function setDockContent(control, glyph, label) {
    const content = node("span", "dock-button-content");
    content.append(glyph, node("span", "dock-button-label", label));
    control.replaceChildren(content);
    control.title = label;
    if (!control.hasAttribute("aria-label")) control.setAttribute("aria-label", label);
  }

  function shortcutButton(item, inDock = false) {
    const shortcut = button(item.label, async () => {
      setHomeMenu(false);
      try {
        const message = await openShortcut(item);
        if (panelMode === "demo" && message.startsWith("Apertura simulada")) notify(message);
      } catch (error) {
        notify(error.message);
      }
    });
    const glyph = icon(shortcutTargets[item.app]?.[1] ?? "device");
    if (inDock) setDockContent(shortcut, glyph, item.label);
    else shortcut.prepend(glyph);
    return shortcut;
  }
  $("home-shortcuts").replaceChildren(...shortcuts.map(item => shortcutButton(item)));
  const dock = $("dock-shortcuts");
  const scroll = dock.scrollLeft;
  const sceneButtons = sceneItems.filter(scene => scene.inDock).map(scene => {
    const control = button(scene.label, () => {
      setHomeMenu(false);
      applyScene(scene);
    });
    control.setAttribute("aria-label", "Activar escena " + scene.label + " desde la barra inferior");
    setDockContent(control, icon(sceneGlyph(scene)), scene.label);
    return control;
  });
  const dockButtons = shortcuts.filter(item => item.inDock).map(item => shortcutButton(item, true));
  dock.replaceChildren(...sceneButtons, ...dockButtons);
  dock.parentElement.style.setProperty("--dock-count", dock.childElementCount + 1);
  dock.style.setProperty("--dock-shortcut-count", Math.max(1, dock.childElementCount));
  dock.scrollLeft = scroll;
}

let shortcutProgram;
let shortcutEditorVersion = 0;
let editingShortcutId;

function shortcutSummary(shortcut) {
  const { app, url, program, inDock } = shortcut;
  let destination = shortcutTargets[app]?.[0] ?? "Aplicación de Upic";
  if (app === "web") {
    const address = viewerURL(url ?? "");
    destination = address ? new URL(address).host : "Página web";
  } else if (app === "program") {
    destination = program?.path?.split(/[\\/]/).pop() || "Programa local";
  } else if (app === "youtube") {
    destination = youtubeShortcutMode(shortcut) === "web" ? "Abrir en la web" : "Abrir en Upic";
  }
  return inDock ? destination + " · En barra inferior" : destination;
}

function showShortcutList(message = "", focusId) {
  shortcutEditorVersion++;
  editingShortcutId = undefined;
  $("shortcut-overview").hidden = false;
  $("shortcut-form").hidden = true;
  $("shortcut-message").textContent = message;
  $("shortcut-empty").hidden = shortcuts.length > 0;
  setSettingsBack();
  let focus = $("add-managed-shortcut");
  $("managed-shortcuts").replaceChildren(...shortcuts.map(shortcut => {
    const row = node("li", "device-row");
    const badge = node("span", "device-row-icon");
    badge.append(icon(shortcutTargets[shortcut.app]?.[1] ?? "device"));
    const info = node("div", "device-row-info");
    info.append(node("strong", "", shortcut.label), node("small", "", shortcutSummary(shortcut)));
    const actions = node("div", "device-row-actions");
    const test = button("Probar", () => testShortcut(test, () => shortcut), "quiet");
    test.setAttribute("aria-label", "Probar " + shortcut.label);
    const edit = button("Editar", () => editShortcut(shortcut), "quiet");
    edit.setAttribute("aria-label", "Editar " + shortcut.label);
    if (shortcut.id === focusId) focus = edit;
    actions.append(test, edit);
    row.append(badge, info, actions);
    return row;
  }));
  focus.focus();
}

function updateShortcutDestination() {
  const type = $("shortcut-type").value;
  const isWeb = type === "web";
  const isYouTube = type === "app" && $("shortcut-app").value === "youtube";
  $("shortcut-upic").hidden = type !== "app";
  $("shortcut-app").disabled = type !== "app";
  $("shortcut-youtube-options").hidden = !isYouTube;
  $("shortcut-youtube-mode").disabled = !isYouTube;
  $("shortcut-web").hidden = !isWeb;
  $("shortcut-url").required = isWeb;
  $("shortcut-url").disabled = !isWeb;
  $("shortcut-program").hidden = type !== "program";
  $("shortcut-path").value = shortcutProgram?.path ?? "";
}

function editShortcut(shortcut) {
  shortcutEditorVersion++;
  editingShortcutId = shortcut?.id;
  $("shortcut-overview").hidden = true;
  $("shortcut-form").hidden = false;
  $("shortcut-editor-title").textContent = shortcut ? "Editar acceso" : "Añadir acceso";
  setSettingsBack("Volver a Accesos rápidos", () => showShortcutList("", shortcut?.id));
  $("shortcut-name").value = shortcut?.label ?? "";
  const type = ["web", "program"].includes(shortcut?.app) ? shortcut.app : "app";
  $("shortcut-type").value = type;
  $("shortcut-app").value = type === "app" ? shortcut?.app ?? "ictest" : "ictest";
  $("shortcut-youtube-mode").value = shortcut?.app === "youtube" ? youtubeShortcutMode(shortcut) : "web";
  $("shortcut-url").value = shortcut?.url ?? "";
  shortcutProgram = shortcut?.program;
  $("shortcut-in-dock").checked = Boolean(shortcut?.inDock);
  $("delete-shortcut").hidden = !shortcut;
  $("shortcut-message").textContent = "";
  updateShortcutDestination();
  $("shortcut-editor-title").focus();
}

async function refreshNetwork() {
  let status = {};
  try { status = await request("/api/network"); } catch {}
  paintNetworkIndicators(status);
}

const networkTypes = [["wifi", "Wi-Fi"], ["ethernet", "LAN (Ethernet)"]];

function paintNetworkIndicators(status) {
  const descriptions = networkTypes.map(([key, label]) => {
    const indicator = $(`network-${key}`);
    const connected = status[key];
    indicator.dataset.state = connected === true ? "on" : connected === false ? "off" : "unknown";
    indicator.title = `${label}: ${connected === true ? "conectada" :
      connected === false ? "desconectada" : "estado desconocido"}`;
    return indicator.title;
  });
  $("network-indicators").setAttribute("aria-label", `${descriptions.join(". ")}. Abrir ajustes de red.`);
}

function paintBluetoothStatus(data) {
  const available = Boolean(data.available);
  const control = $("bluetooth-indicator");
  control.hidden = !available;
  control.dataset.state = data.powered ? "on" : "off";
  control.title = data.powered ? "Bluetooth activado" : "Bluetooth apagado";
  control.setAttribute("aria-label", control.title + ". Abrir Bluetooth.");
  $("bluetooth-settings-tab").hidden = !available;
  $("add-bluetooth-device").hidden = !available;
  if (available !== bluetoothAvailable) {
    bluetoothAvailable = available;
    if (!$("device-find").hidden) renderDeviceTypes();
  }
}

async function refreshBluetoothStatus() {
  try { paintBluetoothStatus(await request("/api/bluetooth")); } catch {}
}

async function refreshBluetoothDevices() {
  const control = $("refresh-bluetooth");
  if (control.disabled) return;
  control.disabled = true;
  try {
    const data = await request("/api/bluetooth?details=1");
    paintBluetoothStatus(data);
    $("manage-bluetooth").disabled = !data.manager;
    const status = !data.available ? "No se detectó un adaptador Bluetooth." : !data.powered ? "Bluetooth apagado." :
      !data.manager && !data.devices.length ? "Puedes buscar sensores desde Añadir dispositivo." :
        data.devices.length ? "Dispositivos emparejados" : "No hay dispositivos Bluetooth emparejados.";
    $("bluetooth-status").textContent = [status, data.demo ? "Modo Demo" : ""].filter(Boolean).join(" · ");
    $("bluetooth-devices").replaceChildren(...data.devices.map(device => {
      const row = node("li", "device-row");
      row.append(node("strong", "", device.name), node("span", "", device.connected ? "Conectado" : "Desconectado"));
      return row;
    }));
  } catch (error) {
    $("bluetooth-status").textContent = error.message;
  } finally {
    control.disabled = false;
  }
}

function openBluetooth(fromDevice = false) {
  if (!fromDevice) return openSettings("bluetooth-settings");
  showSettingsSection("bluetooth-settings");
  setSettingsBack("Volver a Añadir dispositivo", () => {
    showSettingsSection("device-settings");
    showDeviceStep("find");
    $("device-find-title").focus();
  });
}

$("bluetooth-indicator").addEventListener("click", () => openBluetooth());
$("add-bluetooth-device").addEventListener("click", () => openBluetooth(true));
$("refresh-bluetooth").addEventListener("click", refreshBluetoothDevices);
$("manage-bluetooth").addEventListener("click", async () => {
  try {
    await request("/api/launch", { app: "bluetooth" });
    $("bluetooth-status").textContent = panelMode === "demo" ? "Gestor Bluetooth simulado." : "Gestor Bluetooth abierto.";
  } catch (error) {
    $("bluetooth-status").textContent = error.message;
  }
});

let integrationState = { plugins: [], deviceTypes: [], connections: [], connectionProviders: [], demo: false };
let manualDeviceKind = "";

function appendIntegrationField(form, field, prefix, value = "") {
  const caption = node("label", "", field.label);
  const control = node(field.options ? "select" : "input");
  control.id = prefix + "-" + field.id;
  control.name = field.id;
  caption.htmlFor = control.id;
  control.required = true;
  if (field.options) {
    control.replaceChildren(...field.options.map(([key, text]) => new Option(text, key)));
  } else {
    control.type = field.type ?? "text";
    control.placeholder = field.placeholder ?? "";
    if (field.maxLength) control.maxLength = field.maxLength;
    if (field.type === "number") {
      control.min = field.min ?? 1;
      control.max = field.max ?? 65535;
    }
    if (field.type === "password") {
      control.autocomplete = "new-password";
      if (field.length) control.minLength = control.maxLength = field.length;
      if (field.pattern) control.pattern = field.pattern;
    }
  }
  if (value !== "") control.value = value;
  const wrapper = node("div", "integration-field");
  wrapper.append(caption, control);
  if (field.hint) {
    const hint = node("small", "integration-hint", field.hint);
    hint.id = control.id + "-hint";
    control.setAttribute("aria-describedby", hint.id);
    wrapper.append(hint);
  }
  if (field.guidance) {
    const help = node("details");
    help.append(node("summary", "", field.guidance.label), node("p", "", field.guidance.text));
    const link = node("a", "", field.guidance.link.label);
    link.href = field.guidance.link.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    help.append(link);
    wrapper.append(help);
  }
  form.append(wrapper);
  return { wrapper, control };
}

function showDeviceStep(step, editing = false) {
  $("device-overview").hidden = step !== "overview";
  $("device-find").hidden = step !== "find";
  $("device-connect").hidden = step !== "connect";
  if (step !== "connect") $("device-connect").replaceChildren();
  $("device-message").textContent = "";
  if (settingsSection === "device-settings") {
    if (step === "overview") setSettingsBack();
    else if (step === "find" || editing) {
      setSettingsBack("Volver a Dispositivos", () => {
        showDeviceStep("overview");
        $("add-device").focus();
      });
    } else {
      setSettingsBack("Volver a Añadir dispositivo", () => {
        showDeviceStep("find");
        $("device-find-title").focus();
      });
    }
  }
}

async function testSavedDevice(device, control, result) {
  control.disabled = true;
  try {
    const { on, demo } = await request("/api/integrations/test?id=" + encodeURIComponent(device.id));
    result.textContent = device.label + ": " + (on ? "encendido" : "apagado") +
      (demo ? " (simulación)." : ".");
  } catch (error) {
    result.textContent = error.message;
  } finally {
    control.disabled = false;
  }
}

function addHostDiscovery(plugin, host, field, selectDevice) {
  const results = node("ul", "integration-devices");
  const status = node("output");
  status.setAttribute("aria-live", "polite");
  const bluetooth = plugin.transport === "bluetooth";
  const find = button(bluetooth ? "Buscar por Bluetooth" : "Buscar IP en la red", async () => {
    find.disabled = true;
    results.replaceChildren();
    status.textContent = "Buscando equipos compatibles…";
    try {
      const { devices, unavailable } = await request("/api/integrations/discover", { plugin: plugin.id });
      for (const device of devices) {
        const address = device[field.id];
        if (!address) continue;
        const row = node("li", "field-row");
        const select = button(bluetooth ? "Seleccionar" : "Usar esta IP", () => {
          if (host.control.value !== address) {
            host.control.value = address;
            host.control.dispatchEvent(new Event("input", { bubbles: true }));
          }
          selectDevice(device);
          status.textContent = plugin.identify ? "IP seleccionada. Introduce el token y pulsa Consultar modelo." :
            "Equipo seleccionado. Pulsa Probar conexión.";
          results.replaceChildren();
          host.control.focus();
        }, "quiet");
        select.setAttribute("aria-label", (bluetooth ? "Seleccionar sensor " : "Usar IP ") + address);
        const channel = Number.isInteger(device.channel) ? `Salida ${device.channel + 1}` : "";
        row.append(node("span", "", [address, device.model, device.miotModel, channel].filter(Boolean).join(" · ")), select);
        results.append(row);
      }
      status.textContent = unavailable.length ? "La búsqueda de este protocolo no está disponible en este equipo." :
        devices.length ? (bluetooth ? "Selecciona el sensor que quieres configurar." : "Elige la IP del equipo que quieres configurar.") :
          bluetooth ? "No se detectaron sensores Xiaomi. Acerca el sensor al equipo que ejecuta Upic y vuelve a buscar." :
            "Sin respuestas. Comprueba que el equipo esté encendido y en la misma red, o introduce su IP.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      find.disabled = false;
    }
  }, "quiet");
  host.wrapper.append(find, results, status);
}

function connectDevice(plugin, device = {}, editing = false, goBack) {
  const { demo, connections } = integrationState;
  const supportedKinds = plugin.deviceKinds ?? [plugin.kind];
  const camera = plugin.kind === "camera";
  const actionCard = integrationState.deviceTypes?.some(type => type.id === plugin.kind && type.view === "actions");
  const sensorCard = integrationState.deviceTypes?.some(type => type.id === plugin.kind && type.view === "sensor");
  const fixedDeviceKind = Boolean(device.modeChange && device.kind !== "device");
  const requireTest = !editing || Boolean(device.verifyConnection || device.modeChange || device.replacementDriver === plugin.id);
  const demoNotice = panelMode === "demo" ? "Cambia a modo Real para guardar la conexión." : "";
  showDeviceStep("connect", editing);
  if (goBack) setSettingsBack("Volver a la ficha del dispositivo", goBack);
  const section = $("device-connect");
  const heading = node("h2", "", (editing && !device.modeChange ? "Editar " : "Conectar con ") + plugin.label);
  const form = node("form", "camera-settings");
  const name = appendIntegrationField(form, { id: "label", label: camera ? "Nombre de la cámara" : "Nombre del dispositivo", maxLength: 45 },
    "connect", device.label ?? "").control;
  section.replaceChildren(heading);
  if (plugin.help) section.append(node("p", "", plugin.help));
  if (plugin.documentation) {
    const link = node("a", "", plugin.documentation.label);
    link.href = plugin.documentation.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    section.append(link);
  }
  const profiles = connections.filter(item => item.driver === plugin.connectionDriver);
  const cameraProvider = camera && integrationState.connectionProviders.find(item => item.id === plugin.connectionDriver);
  if (cameraProvider && !profiles.length && !demo) {
    section.append(button("Configurar servidor go2rtc", () => {
      showSettingsSection("integration-settings");
      editConnection(cameraProvider);
    }, "quiet"));
  }
  let profile;
  const controls = new Map();
  if (plugin.connectionDriver) {
    const direct = camera ? "Usar URL del visor" : requireTest ? "Configurar en este dispositivo" : "Credencial del dispositivo";
    const options = [["", direct],
      ...profiles.map(item => [item.id, item.label])];
    profile = appendIntegrationField(form, { id: "connection_id", label: "Conexión", options },
      "connect", device.connection_id ?? "").control;
    profile.required = false;
    if ((plugin.browse || camera) && requireTest && profiles.length && !profile.value) profile.value = profiles[0].id;
  }
  const advanced = node("details");
  advanced.append(node("summary", "", "Configuración avanzada"));
  const advancedFields = node("div", "camera-settings");
  advanced.append(advancedFields);
  for (const field of plugin.fields.filter(field => !demo || field.options || field.demo)) {
    const target = field.advanced ? advancedFields : form;
    const secret = field.secret || field.type === "password";
    const value = secret ? "" : device[field.id] ?? "";
    const typeField = field.id === "kind" && field.options;
    const fixedKind = fixedDeviceKind && typeField;
    const descriptor = fixedKind ? { ...field, options: field.options.filter(([kind]) => kind === device.kind) } : field;
    const input = appendIntegrationField(target, descriptor, "connect", value);
    if (typeField && !editing) {
      const otherTypes = integrationState.deviceTypes.filter(type => !supportedKinds.includes(type.id));
      if (otherTypes.length) {
        const group = node("optgroup");
        group.label = "Con otros métodos de conexión";
        group.disabled = true;
        group.append(...otherTypes.map(type => new Option(type.label, type.id)));
        input.control.append(group);
        input.wrapper.append(button("Ver todos los tipos y métodos de conexión", showAddDevices, "quiet"));
      }
    }
    if (demo && field.realOnly) input.control.placeholder = "No se utiliza una credencial real en la demo";
    controls.set(field.id, { ...input, secret, field });
    if (field.discover && plugin.discovery) addHostDiscovery(plugin, input, field, found => {
      if (!name.value && found.label) {
        name.value = found.label.slice(0, 45);
        name.dispatchEvent(new Event("input", { bubbles: true }));
      }
      for (const [id, { control, field: descriptor, secret }] of controls) {
        if (descriptor.discovered && !secret && found[id] != null) {
          control.value = String(found[id]);
          control.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    });
    if (target === advancedFields) input.control.addEventListener("invalid", () => { advanced.open = true; });
  }
  if (advancedFields.children.length) form.append(advanced);
  if (demo && plugin.discovery && !controls.has("host")) {
    const host = node("input");
    host.type = "hidden";
    host.name = "host";
    host.value = device.host ?? "";
    form.append(host);
  }
  let placement;
  if (!editing && spaces?.length) {
    placement = appendIntegrationField(form, {
      id: "placement", label: "Espacio",
      options: [["", "Elegir después"], ...spaces.map(item => [item.id, item.label])],
    }, "connect", current ?? "").control;
    placement.required = false;
  }
  const result = node("output");
  result.setAttribute("aria-live", "polite");
  const detected = node("section", "device-preview");
  detected.hidden = true;
  const status = text => { result.textContent = text; };
  const testLabel = camera ? "Probar visor" : "Probar conexión";
  const testHint = demoNotice || "Pulsa «" + testLabel + "» para habilitar «" + (editing ? "Guardar cambios" : "Guardar dispositivo") + "».";
  if (requireTest || demoNotice) status(testHint);
  const submit = node("button", "", editing ? "Guardar cambios" : "Guardar dispositivo");
  submit.type = "submit";
  submit.disabled = requireTest || Boolean(demoNotice);
  const actions = node("div", "field-row");
  function payload() {
    const data = Object.fromEntries(new FormData(form));
    delete data.placement;
    if (!data.kind && supportedKinds.includes(device.kind)) data.kind = device.kind;
    return { ...data, plugin: plugin.id, ...(editing ? { id: device.id } : {}),
      ...(device.modeChange ? { previous_driver: device.modeChange.driver } : {}) };
  }
  function updateConnection() {
    const selected = profiles.find(item => item.id === profile?.value);
    for (const [key, { wrapper, control, secret, field }] of controls) {
      const covered = field.when ? field.when !== (selected ? "connection" : "direct") :
        Boolean(selected && (secret || (key === "host" && selected.host)));
      wrapper.hidden = covered;
      control.disabled = covered || Boolean(demo && field.realOnly);
      control.required = !control.disabled && !field.optional && !(demo && field.demoOptional) && (!secret || requireTest);
    }
  }
  updateConnection();
  profile?.addEventListener("change", updateConnection);
  let version = 0;
  let tested = null;
  function changed() {
    version++;
    tested = null;
    detected.hidden = true;
    submit.disabled = requireTest || Boolean(demoNotice);
    status(requireTest || demoNotice ? testHint : "");
  }
  form.addEventListener("input", event => {
    if (event.target !== placement) changed();
  });
  function showDetected(response, kind) {
    const controls = [];
    if (camera) controls.push("Ver directo");
    if (typeof response.on === "boolean") controls.push("Encendido y apagado");
    controls.push(...Object.keys(response.controls ?? {}).map(key => deviceControlLabels[key]).filter(Boolean));
    controls.push(...(response.capabilities ?? response.actions ?? []).map(action => action.label));
    if (sensorCard) {
      const { temperature, humidity, battery } = response.readings;
      controls.push(...[["Temperatura", temperature], ["Humedad", humidity], ["Batería", battery]]
        .filter(([, value]) => Number.isFinite(value)).map(([label]) => label));
    }
    const metrics = Object.entries(energyMetrics).filter(([key]) => Number.isFinite(response.metrics?.[key]))
      .map(([, [label]]) => label);
    const items = [...controls, ...metrics];
    const list = node("ul");
    list.append(...items.map(label => node("li", "", label)));
    detected.replaceChildren(node("h3", "", "Funciones detectadas"), list);
    if (kind === "plug" && !metrics.length) detected.append(node("p", "", "Sin mediciones de consumo disponibles."));
    detected.hidden = !items.length && kind !== "plug";
  }
  let identify;
  const test = button(testLabel, async () => {
    if (identify && [...controls.values()].some(({ control, field }) => field.advanced && control.required && !control.value)) {
      status("Pulsa «Consultar modelo» para rellenar el SIID y el PIID. Si ya conoces esos valores, introdúcelos en Configuración avanzada.");
      identify.focus();
      return;
    }
    if (!form.reportValidity()) return;
    const snapshot = payload();
    const attempt = version;
    test.disabled = true;
    detected.hidden = true;
    if (requireTest) {
      tested = null;
      submit.disabled = true;
    }
    status(camera ? "Preparando el visor…" : "Consultando el estado del dispositivo…");
    try {
      const response = await request("/api/devices/preview", snapshot);
      if (version !== attempt) return;
      tested = JSON.stringify(snapshot);
      submit.disabled = Boolean(demoNotice);
      showDetected(response, snapshot.kind || plugin.kind);
      if (camera) {
        showCamera({ label: snapshot.label, viewer: response.viewer });
        status(["Comprueba la imagen en el visor.", demoNotice].filter(Boolean).join(" "));
      } else if (actionCard) {
        status([`Conexión verificada. Estado: ${response.status}.`, demoNotice].filter(Boolean).join(" "));
      } else if (sensorCard) {
        const { temperature, humidity } = response.readings;
        const readings = [temperature == null ? "" : `${temperature.toLocaleString("es")} °C`,
          humidity == null ? "" : `${humidity.toLocaleString("es")} %`].filter(Boolean).join(" · ");
        status([`Lecturas recibidas · ${readings}`, demoNotice].filter(Boolean).join(" "));
      } else {
        status("Conexión verificada. Estado: " + (response.on ? "encendido" : "apagado") +
          (response.demo ? " (simulación)." : ".") + (demoNotice ? " " + demoNotice : ""));
      }
    } catch (error) {
      if (version === attempt) status(error.message);
    } finally {
      test.disabled = false;
    }
  });
  actions.append(test);
  if (plugin.identify) {
    const choices = node("ul", "integration-devices");
    form.append(choices);
    identify = button("Consultar modelo", async () => {
      const inputs = [...controls.values()].filter(({ field, secret }) => field.discover || secret);
      if (!inputs.every(({ control }) => control.reportValidity())) return;
      const requestVersion = version;
      identify.disabled = true;
      choices.replaceChildren();
      try {
        const result = await request("/api/integrations/identify", payload());
        if (requestVersion !== version) return;
        const modelText = result.model ? "Modelo: " + result.model + "." : "El dispositivo no indicó su modelo.";
        const apply = choice => {
          for (const [id, value] of Object.entries(choice.values)) {
            const input = controls.get(id);
            if (input && !input.secret && !(fixedDeviceKind && id === "kind")) {
              input.control.value = String(value);
            }
          }
          changed();
          choices.replaceChildren();
          status(modelText + " Control seleccionado. Pulsa Probar conexión.");
        };
        const allMatches = result.choices ?? [];
        const matches = fixedDeviceKind ? allMatches.filter(choice => choice.values.kind === device.kind) : allMatches;
        if (!matches.length && allMatches.length) {
          status(modelText + " Los controles encontrados son de otro tipo. Vuelve a elegir el tipo de dispositivo.");
          return;
        }
        if (matches.length === 1) {
          apply(matches[0]);
        } else if (matches.length) {
          status(modelText + " Selecciona el control que quieres usar.");
          for (const choice of matches) {
            const row = node("li", "field-row");
            row.append(node("span", "", choice.label), button("Seleccionar", () => {
              if (requestVersion === version) apply(choice);
              else choices.replaceChildren();
            }, "quiet"));
            choices.append(row);
          }
        } else {
          if (advancedFields.children.length) advanced.open = true;
          status([modelText, result.message].filter(Boolean).join(" "));
        }
      } catch (error) {
        if (requestVersion === version) status(error.message);
      } finally {
        identify.disabled = false;
      }
    }, "quiet");
    actions.prepend(identify);
  }
  if (plugin.browse) {
    const choices = node("ul", "integration-devices");
    const browse = button("Buscar en Home Assistant", async () => {
      browse.disabled = true;
      choices.replaceChildren();
      try {
        const { devices } = await request("/api/integrations/browse", payload());
        const kind = payload().kind;
        const domain = kind === "light" ? "light." :
          ["plug", "switch"].includes(kind) ? "switch." : "";
        const matches = devices.filter(item => !domain || item.id.startsWith(domain));
        for (const item of matches) {
          const row = node("li", "field-row");
          row.append(node("span", "", item.label + " · " + item.id), button("Seleccionar", () => {
            controls.get("entity").control.value = item.id;
            name.value = item.label.slice(0, 45);
            changed();
            name.focus();
          }, "quiet"));
          choices.append(row);
        }
        status(matches.length ? "Selecciona el equipo que quieres añadir." : "No se encontraron equipos compatibles en esta integración.");
      } catch (error) {
        status(error.message);
      } finally {
        browse.disabled = false;
      }
    }, "quiet");
    actions.prepend(browse);
    form.append(choices);
  }
  if (camera && device.custom && device.configured) {
    actions.append(button("Quitar visor local", async () => {
      if (!confirm("¿Quitar el visor local de «" + device.label + "»?")) return;
      cameras = cameras.filter(item => item.id !== device.id);
      catalog.set(device.id, configuredCameras.get(device.id));
      persist();
      renderCards();
      await refreshDevices();
      $("device-message").textContent = "Visor local retirado.";
    }, "quiet"));
  }
  if (plugin.alternate && !editing) {
    const alternate = integrationState.plugins.find(item => item.id === plugin.alternate.id);
    if (alternate) actions.append(button(plugin.alternate.label, () =>
      connectDevice(alternate, { label: name.value, kind: payload().kind }), "quiet"));
  }
  form.append(actions, result, detected, submit);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (demoNotice) return;
    const fields = payload();
    if (requireTest && tested !== JSON.stringify(fields)) {
      status("Prueba la conexión antes de guardar.");
      return;
    }
    submit.disabled = true;
    try {
      let saved;
      if (camera && (device.custom || device.configured)) {
        const preview = await request("/api/devices/preview", fields);
        const updated = { id: device.id, label: fields.label.trim(), model: preview.model,
          viewer: preview.viewer, connection_id: fields.connection_id, stream: fields.stream };
        cameras = [...cameras.filter(item => item.id !== device.id), updated];
        saved = { ...updated, kind: "camera", custom: true };
        persist();
      } else {
        saved = await request("/api/integrations", fields);
      }
      protectedReads?.add(saved.id);
      catalog.set(saved.id, saved);
      const space = spaces?.find(item => item.id === placement?.value);
      if (space && !space.cards.includes(saved.id)) {
        space.cards.push(saved.id);
        persist();
      }
      if (activeSpace()) {
        renderSettings();
        renderCards();
      }
      await refreshDevices();
      $("device-message").textContent = saved.label + (space ? " se añadió a " + space.label + "." :
        editing ? ": cambios guardados." : " guardado. Puedes colocarlo desde Espacios y tarjetas.");
    } catch (error) {
      status(error.message);
    } finally {
      submit.disabled = false;
    }
  });
  section.append(form);
  name.focus();
}

async function refreshDevices() {
  showDeviceStep("overview");
  const list = $("managed-devices");
  try {
    integrationState = await request("/api/integrations");
    const { plugins, unmanaged, cameras: savedCameras, demo } = integrationState;
    const cameraPlugin = plugins.find(plugin => plugin.view);
    const localCameras = new Map(savedCameras.map(camera => [
      `camera:${camera.id}`, { ...camera, id: `camera:${camera.id}`, configured: true },
    ]));
    for (const camera of cameras) {
      localCameras.set(camera.id, { ...localCameras.get(camera.id), ...camera, custom: true });
    }
    const devices = [
      ...unmanaged.map(device => ({ ...device, test: demo && !device.replacementDriver })),
      ...plugins.flatMap(plugin => plugin.devices.map(device => ({ ...device, plugin, test: !plugin.view }))),
      ...[...localCameras.values()].map(device => ({ ...device, kind: "camera", plugin: cameraPlugin })),
    ];
    devices.sort((left, right) => left.label.localeCompare(right.label, "es"));
    list.replaceChildren(...devices.map(deviceRow));
    if (!devices.length) $("device-message").textContent = "Todavía no hay dispositivos guardados.";
    renderDeviceTypes();
    $("discover-devices").disabled = !plugins.some(plugin => plugin.discovery);
  } catch (error) {
    $("device-message").textContent = error.message;
  }
}

function deviceType(kind) {
  return integrationState.deviceTypes?.find(item => item.id === kind);
}

function renderDeviceTypes() {
  const types = integrationState.deviceTypes ?? [];
  $("device-type-picker").replaceChildren(...types.map(type => {
    const control = button(type.label, () => {
      manualDeviceKind = type.id;
      const methods = integrationState.plugins.filter(plugin => (plugin.deviceKinds ?? [plugin.kind]).includes(type.id));
      renderDeviceTypes();
      if (methods.length === 1) connectDevice(methods[0], { kind: type.id });
      else $("manual-device-plugin").focus();
    }, "quiet");
    control.dataset.deviceKind = type.id;
    control.setAttribute("aria-pressed", String(type.id === manualDeviceKind));
    control.prepend(icon(type.icon));
    if (type.requiresBluetooth && !bluetoothAvailable) {
      control.disabled = true;
      control.append(node("small", "", "Requiere adaptador Bluetooth"));
    }
    return control;
  }));
  const matching = integrationState.plugins.filter(plugin => (plugin.deviceKinds ?? [plugin.kind]).includes(manualDeviceKind));
  $("manual-device-form").hidden = matching.length < 2;
  $("manual-device-plugin").replaceChildren(new Option("Selecciona cómo conectar el equipo", ""),
    ...matching.map(plugin => new Option(plugin.label, plugin.id)));
}

function deviceRow(device) {
  const row = node("li", "device-row");
  const badge = node("span", "device-row-icon");
  badge.append(icon(deviceType(device.kind)?.icon ?? "device"));
  const info = node("div", "device-row-info");
  const rooms = (spaces ?? []).filter(space => space.cards.includes(device.id)).map(space => space.label);
  info.append(node("strong", "", device.label), node("small", "", rooms.join(", ") || "Sin espacio"));
  const actions = node("div", "device-row-actions");
  if (device.plugin?.view || device.kind === "camera") {
    const view = button("Ver directo", () => showCamera(device), "quiet");
    view.setAttribute("aria-label", "Ver directo de " + device.label);
    actions.append(view);
  } else if (deviceType(device.kind)?.view === "actions") {
    actions.append(button("Ver controles", () => showActionCard(device), "quiet"));
  }
  const edit = button("Editar", () => editSavedDevice(device, edit), "quiet");
  edit.setAttribute("aria-label", "Editar " + device.label);
  actions.append(edit);
  row.append(badge, info, actions);
  return row;
}

function editSavedDevice(device, editButton) {
  showDeviceStep("connect", true);
  setSettingsBack("Volver a Dispositivos", () => {
    showDeviceStep("overview");
    editButton.focus();
  });
  const section = $("device-connect");
  const form = node("form", "camera-settings");
  const { control: name } = appendIntegrationField(form, {
    id: "label", label: "Nombre del dispositivo", maxLength: 45,
  }, "saved-device", device.label);
  const membership = node("fieldset", "device-spaces");
  membership.append(node("legend", "", "Espacios"));
  const placement = cardPlacementInputs(membership, device.id);
  if (placement.size) form.append(membership);

  const result = node("output");
  result.setAttribute("aria-live", "polite");
  const actions = node("div", "device-editor-actions");
  const save = node("button", "", "Guardar cambios");
  save.type = "submit";
  actions.append(save);
  if (device.test) {
    const test = button("Probar conexión", () => testSavedDevice(device, test, result), "quiet");
    actions.append(test);
  }
  if (device.plugin?.view || device.kind === "camera") {
    actions.append(button("Ver directo", () => showCamera(device), "quiet"));
  }
  const remove = button("Eliminar", async () => {
    if (!confirm(`¿Eliminar «${device.label}» del panel y de sus espacios?`)) return;
    remove.disabled = save.disabled = true;
    try {
      if (!device.custom || device.configured) await request("/api/devices/remove", { id: device.id });
      cameras = cameras.filter(camera => camera.id !== device.id);
      configuredCameras.delete(device.id);
      removedDeviceIds.add(device.id);
      catalog.delete(device.id);
      for (const space of spaces ?? []) space.cards = space.cards.filter(id => id !== device.id);
      persist();
      if (activeSpace()) renderSettings();
      renderCards();
      await refreshDevices();
      $("add-device").focus();
      $("device-message").textContent = "Dispositivo eliminado.";
    } catch (error) {
      result.textContent = error.message;
    } finally {
      remove.disabled = save.disabled = false;
    }
  }, "danger");
  actions.append(remove);
  form.append(actions, result);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const label = name.value.trim();
    if (!label) {
      result.textContent = "Indica un nombre para el dispositivo.";
      name.focus();
      return;
    }
    save.disabled = remove.disabled = true;
    try {
      if (label !== device.label && (!device.custom || device.configured)) {
        await request("/api/devices/rename", { id: device.id, label });
      }
      if (device.custom) cameras = cameras.map(camera => camera.id === device.id ? { ...camera, label } : camera);
      protectedReads?.add(device.id);
      catalog.set(device.id, { ...catalog.get(device.id), id: device.id, kind: device.kind, label });
      applyCardPlacement(device.id, placement);
      persist();
      if (activeSpace()) renderSettings();
      renderCards();
      await refreshDevices();
      $("add-device").focus();
      $("device-message").textContent = "Cambios guardados.";
    } catch (error) {
      result.textContent = error.message;
    } finally {
      save.disabled = remove.disabled = false;
    }
  });
  const connection = integrationState.connections.find(item => item.id === device.connection_id);
  const details = [deviceType(device.kind)?.label ?? "Dispositivo", device.plugin?.label, connection?.label];
  if (!device.plugin) details.push(device.replacementDriver ? "Pendiente de conectar por IP" : "Sin integración");
  section.replaceChildren(node("h2", "", device.label),
    node("p", "", [...new Set(details.filter(Boolean))].join(" · ")), form);
  const reopen = () => editSavedDevice(device, editButton);
  const currentDriver = device.plugin?.id ?? device.driver;
  const modes = integrationState.plugins.filter(plugin => plugin.id !== currentDriver &&
    ((plugin.deviceKinds ?? [plugin.kind]).includes(device.kind) ||
      (device.kind === "device" && !plugin.view && deviceType(plugin.kind)?.view !== "actions")));
  const modeActions = node("div", "device-editor-actions");
  if (device.plugin) {
    const changeWithinPlugin = !modes.length && Boolean(device.plugin.connectionDriver);
    const label = changeWithinPlugin ? "Cambiar modo de conexión" : "Configurar conexión";
    modeActions.append(button(label, () => connectDevice(device.plugin,
      { ...device, verifyConnection: changeWithinPlugin }, true, reopen), "quiet"));
  }
  if (modes.length) modeActions.append(button("Cambiar modo de conexión", () =>
    chooseDeviceMode(device, modes, reopen), "quiet"));
  if (modeActions.children.length) section.append(modeActions);
  name.focus();
}

function chooseDeviceMode(device, modes, goBack) {
  const section = $("device-connect");
  const form = node("form", "device-add-option");
  const { control: mode } = appendIntegrationField(form, {
    id: "mode", label: "Nuevo modo", options: [["", "Selecciona un modo de conexión"],
      ...modes.map(plugin => [plugin.id, plugin.label])],
  }, "device");
  const submit = node("button", "", "Continuar");
  submit.type = "submit";
  form.append(submit);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const plugin = modes.find(item => item.id === mode.value);
    if (!plugin) return;
    connectDevice(plugin, {
      id: device.id, label: device.label, kind: device.kind,
      modeChange: { driver: device.plugin?.id ?? device.driver ?? null },
    }, true, () => chooseDeviceMode(device, modes, goBack));
    setSettingsBack("Volver a los modos de conexión", () => chooseDeviceMode(device, modes, goBack));
  });
  section.replaceChildren(node("h2", "", "Cambiar modo de conexión"), form);
  setSettingsBack("Volver a la ficha del dispositivo", goBack);
  mode.focus();
}

function editConnection(provider, existing) {
  const container = $("connection-editor");
  const form = node("form", "camera-settings");
  const prefix = "integration-connection";
  const name = appendIntegrationField(form, { id: "label", label: "Nombre de la conexión", maxLength: 45 },
    prefix, existing?.label ?? "").control;
  for (const field of provider.fields.filter(field => !integrationState.demo || field.demo)) {
    const secret = field.secret || field.type === "password";
    const { control } = appendIntegrationField(form, field, prefix, secret ? "" : existing?.[field.id] ?? "");
    if (existing && secret) {
      control.required = false;
      control.placeholder = "Deja vacío para conservarla";
    }
    if (existing && field.id === "host") control.readOnly = true;
  }
  const save = node("button", "", "Guardar conexión");
  save.type = "submit";
  save.disabled = panelMode === "demo";
  const actions = node("div", "field-row");
  actions.append(save);
  setSettingsBack("Volver a Conexiones compartidas", () => {
    container.replaceChildren();
    container.hidden = true;
    setSettingsBack();
    $("add-connection").focus();
  });
  form.append(actions);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (panelMode === "demo") return;
    save.disabled = true;
    try {
      const info = await request("/api/connections", {
        ...Object.fromEntries(new FormData(form)), provider: provider.id, ...(existing ? { id: existing.id } : {}),
      });
      await refreshIntegrations();
      $("integration-message").textContent = info.label + ": conexión guardada.";
    } catch (error) {
      $("integration-message").textContent = error.message;
    } finally {
      save.disabled = false;
    }
  });
  container.replaceChildren(node("h2", "", provider.label), form);
  if (panelMode === "demo") form.append(node("p", "", "Cambia a modo Real para guardar la conexión."));
  container.hidden = false;
  name.focus();
}

async function refreshIntegrations() {
  $("connection-editor").hidden = true;
  $("connection-editor").replaceChildren();
  $("integration-message").textContent = "";
  if (settingsSection === "integration-settings") setSettingsBack();
  refreshGo2RTC();
  try {
    integrationState = await request("/api/integrations");
    const providers = integrationState.connectionProviders;
    $("connection-plugin").replaceChildren(...providers.map(provider => new Option(provider.label, provider.id)));
    $("saved-connections").replaceChildren(...integrationState.connections.map(connection => {
      const provider = providers.find(item => item.id === connection.driver);
      const row = node("li", "field-row");
      row.append(node("span", "", [connection.label, provider?.label, connection.host].filter(Boolean).join(" · ")));
      if (provider) row.append(button("Editar conexión", () => editConnection(provider, connection), "quiet"));
      return row;
    }));
  } catch (error) {
    $("integration-message").textContent = error.message;
  }
}

let go2rtcStatus;
let go2rtcRequest = 0;
let go2rtcInstalling = false;
const go2rtcMessages = {
  available: "Instala el servidor para conectar cámaras desde el panel.",
  stopped: "go2rtc está instalado. Inícialo para configurar cámaras.",
  demo: "Cambia a modo Real para instalar go2rtc.",
  unsupported: "La instalación automática está disponible en Raspberry Pi OS desde el usuario del escritorio.",
  occupied: "El puerto 1984 ya está en uso. Si tienes go2rtc, guarda su URL como conexión.",
  installing: "Preparando go2rtc con control de movimiento. La compilación puede tardar varios minutos.",
  unavailable: "No se pudo consultar el servicio de go2rtc.",
};

function paintGo2RTC(result) {
  go2rtcStatus = result;
  const ready = result.state === "ready";
  const install = $("go2rtc-install");
  install.hidden = !result.needsUpdate && !["available", "stopped"].includes(result.state);
  install.textContent = result.needsUpdate ? "Actualizar go2rtc" :
    result.state === "stopped" ? "Iniciar go2rtc" : "Instalar go2rtc";
  const setup = $("go2rtc-setup");
  setup.hidden = !ready;
  $("go2rtc-add-camera").hidden = !ready;
  if (ready) setup.href = result.host;
  else setup.removeAttribute("href");
  const message = ready ? (result.simulated ? "Instalación simulada. Puedes probar la fuente «entrada»." :
    result.needsUpdate ? "go2rtc está activo. Actualízalo para habilitar el movimiento de las cámaras compatibles." :
      "go2rtc está activo con el control de movimiento.") : go2rtcMessages[result.state];
  $("go2rtc-install-status").textContent = result.simulated && result.state === "available" ?
    "Prueba en modo Real con un instalador simulado." : message;
  if (result.state === "installing" && !go2rtcInstalling) {
    setTimeout(() => {
      if (settingsSection === "integration-settings" && go2rtcStatus?.state === "installing") refreshGo2RTC();
    }, 1000);
  }
}

async function refreshGo2RTC() {
  const revision = ++go2rtcRequest;
  try {
    const result = await request("/api/go2rtc");
    if (revision === go2rtcRequest) paintGo2RTC(result);
  } catch {
    if (revision === go2rtcRequest) paintGo2RTC({ state: "unavailable" });
  }
}

$("go2rtc-install").addEventListener("click", async () => {
  if (go2rtcInstalling) return;
  const previous = go2rtcStatus;
  const revision = ++go2rtcRequest;
  go2rtcInstalling = true;
  paintGo2RTC({ state: "installing" });
  try {
    const result = await request("/api/go2rtc", {});
    if (revision === go2rtcRequest) paintGo2RTC(result);
  } catch (error) {
    if (revision === go2rtcRequest) {
      paintGo2RTC(previous);
      $("go2rtc-install-status").textContent = error.message;
    }
  } finally {
    go2rtcInstalling = false;
    if (go2rtcStatus?.state === "installing" && settingsSection === "integration-settings") refreshGo2RTC();
  }
});

$("go2rtc-add-camera").addEventListener("click", async () => {
  const setup = go2rtcStatus;
  const action = $("go2rtc-add-camera");
  if (setup?.state !== "ready") return;
  action.disabled = true;
  try {
    const current = await request("/api/integrations");
    let connection = current.connections.find(item => item.driver === "go2rtc" && item.host === setup.host);
    if (!connection) {
      connection = await request("/api/connections", { provider: "go2rtc", host: setup.host,
        label: setup.simulated ? "go2rtc de prueba" : "go2rtc de la Pi" });
      current.connections.push(connection);
    }
    if (settingsSection !== "integration-settings") return;
    integrationState = current;
    const plugin = current.plugins.find(item => item.id === "go2rtc");
    showSettingsSection("device-settings");
    connectDevice(plugin, { kind: "camera", connection_id: connection.id, stream: setup.simulated ? "entrada" : "" });
  } catch (error) {
    $("go2rtc-install-status").textContent = error.message;
  } finally {
    action.disabled = false;
  }
});

$("add-connection").addEventListener("click", () => {
  const provider = integrationState.connectionProviders.find(item => item.id === $("connection-plugin").value);
  if (provider) editConnection(provider);
});
function showAddDevices() {
  manualDeviceKind = "";
  renderDeviceTypes();
  showDeviceStep("find");
  $("device-find-title").focus();
}
$("add-device").addEventListener("click", showAddDevices);
$("manual-device-form").addEventListener("submit", event => {
  event.preventDefault();
  const plugin = integrationState.plugins.find(item => item.id === $("manual-device-plugin").value);
  if (plugin) connectDevice(plugin, { kind: manualDeviceKind });
});
$("settings").addEventListener("close", () => {
  showDeviceStep("overview");
  $("connection-editor").replaceChildren();
  $("connection-editor").hidden = true;
});
$("discover-devices").addEventListener("click", async () => {
  const search = $("discover-devices");
  const list = $("discovered-devices");
  const status = $("discovery-status");
  search.disabled = true;
  list.replaceChildren();
  list.hidden = true;
  status.textContent = "Buscando dispositivos en la red…";
  try {
    const { devices, unavailable } = await request("/api/integrations/discover", {});
    for (const device of devices) {
      const plugin = integrationState.plugins.find(item => item.id === device.plugin);
      if (!plugin) continue;
      const row = node("li", "field-row");
      row.append(node("span", "", [device.label, device.pluginLabel, device.model, device.host].filter(Boolean).join(" · ")),
        button("Configurar", () => connectDevice(plugin, device), "quiet"));
      list.append(row);
    }
    list.hidden = !list.children.length;
    status.textContent = list.hidden ? "No se encontraron equipos nuevos. Si tienes los datos del equipo, usa la configuración manual." :
      "Pulsa «Configurar» junto al equipo que quieres añadir.";
    if (unavailable.length) status.textContent += " Búsqueda no disponible: " + unavailable.join(", ") + ".";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    search.disabled = false;
  }
});

async function refreshSystemInfo() {
  const refresh = $("refresh-system");
  if (refresh.disabled) return;
  refresh.disabled = true;
  try {
    const info = await request("/api/system");
    const format = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });
    const size = (value, base) => {
      const gibibytes = base === 1024;
      const large = value >= base ** 3;
      const unit = large ? (gibibytes ? "GiB" : "GB") : (gibibytes ? "MiB" : "MB");
      return `${format.format(value / base ** (large ? 3 : 2))} ${unit}`;
    };
    const paint = (id, value, meter, detail = "") => {
      const card = $("system-settings").querySelector(`[data-resource="${id}"]`);
      updateText(card.querySelector("strong"), value ?? "—");
      const gauge = card.querySelector("meter");
      gauge.hidden = !Number.isFinite(meter);
      if (!gauge.hidden) gauge.value = Math.max(0, Math.min(100, meter));
      updateText(card.querySelector("small"), detail || (value == null ? "No disponible" : ""));
    };
    const usage = (id, available, total, base) => {
      if (!Number.isFinite(available) || !Number.isFinite(total) || total <= 0) {
        paint(id, null, null);
        return;
      }
      const free = Math.max(0, Math.min(total, available));
      const used = total - free;
      paint(id, `${size(used, base)} / ${size(total, base)}`, 100 * used / total, `${size(free, base)} disponibles`);
    };
    paint("cpu", Number.isFinite(info.cpu_usage) ? `${format.format(info.cpu_usage)} %` : null, info.cpu_usage);
    usage("ram", info.memory_available, info.memory_total, 1024);
    usage("storage", info.disk_free, info.disk_total, 1000);
    paint("temperature", Number.isFinite(info.cpu_temperature) ? `${format.format(info.cpu_temperature)} °C` : null,
      info.cpu_temperature);

    const model = info.model || info.hostname;
    updateText($("resource-model"), model ?? "");
    $("resource-model").hidden = !model;
    const uptime = info.uptime_seconds;
    const elapsed = !Number.isFinite(uptime) ? null :
      `${Math.floor(uptime / 86400)} d ${Math.floor(uptime / 3600) % 24} h ${Math.floor(uptime / 60) % 60} min`;
    const join = values => Array.isArray(values) ? values.join(", ") || "Sin dispositivos detectados" : null;
    const details = (id, rows) => $(id).replaceChildren(...rows.filter(([, value]) => value).flatMap(([label, value]) =>
      [node("dt", "", label), node("dd", "", value)]));
    details("system-components", [
      ["Procesador", info.cpu_model], ["Procesadores lógicos", info.cpu_cores], ["Revisión de placa", info.board_revision],
      ["Unidad donde está Upic", [info.disk_device, info.disk_filesystem].filter(Boolean).join(" · ")],
      ["Red", join(info.network_adapters)], ["Bluetooth", join(info.bluetooth_adapters)], ["USB", join(info.usb_devices)],
    ]);
    details("system-info", [["Nombre del equipo", info.hostname], ["Sistema operativo", info.os],
      ["Arquitectura", info.architecture], ["Tiempo encendido", elapsed]]);
    updateText($("system-message"), info.demo ? "Datos simulados." : "");
  } catch (error) {
    $("system-message").textContent = error.message;
  } finally {
    refresh.disabled = false;
  }
}
$("refresh-system").addEventListener("click", refreshSystemInfo);
let systemRefreshTimer;
$("settings").addEventListener("settingssectionchange", event => {
  clearInterval(systemRefreshTimer);
  if (event.detail !== "system-settings") return;
  refreshSystemInfo();
  systemRefreshTimer = setInterval(() => {
    if ($("settings").open && !document.hidden) refreshSystemInfo();
  }, 4000);
});
$("settings").addEventListener("close", () => clearInterval(systemRefreshTimer));

let diagnosticEvents = [];
const diagnosticLevels = { error: "Error", warning: "Aviso", info: "Información" };
const diagnosticTime = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "medium" });

function renderDiagnostics() {
  const level = $("diagnostic-level").value;
  const events = diagnosticEvents.filter(event => level === "all" || event.level === level);
  $("diagnostic-events").replaceChildren(...events.map(event => {
    const item = node("li", "diagnostic-event");
    item.dataset.level = event.level;
    const time = node("time", "", diagnosticTime.format(new Date(event.time)));
    time.dateTime = event.time;
    const details = [event.mode === "demo" ? "Demo" : "Real"];
    if (event.status != null) details.push(`HTTP ${event.status}`);
    if (event.count > 1) details.push(`${event.count} veces`);
    const meta = node("small");
    meta.append(time, ` · ${details.join(" · ")}`);
    item.append(node("strong", "", `${diagnosticLevels[event.level]} · ${event.area}`),
      node("p", "", event.message), meta);
    return item;
  }));
  $("diagnostic-message").textContent = events.length ? "" : "No hay eventos de este tipo.";
}

async function refreshDiagnostics() {
  const control = $("refresh-diagnostics");
  control.disabled = true;
  $("diagnostic-message").textContent = "Cargando el registro…";
  try {
    diagnosticEvents = (await request("/api/diagnostics")).events;
    renderDiagnostics();
  } catch {
    $("diagnostic-message").textContent = "No se pudo actualizar el registro. Comprueba que Upic esté en ejecución.";
  } finally {
    control.disabled = false;
  }
}

$("refresh-diagnostics").addEventListener("click", refreshDiagnostics);
$("diagnostic-level").addEventListener("change", renderDiagnostics);

$("shortcut-app").replaceChildren(...Object.entries(shortcutTargets)
  .filter(([id]) => !["web", "program"].includes(id)).map(([id, [label]]) => new Option(label, id)));
$("shortcut-type").addEventListener("change", () => {
  shortcutEditorVersion++;
  $("shortcut-message").textContent = "";
  updateShortcutDestination();
});
$("shortcut-app").addEventListener("change", updateShortcutDestination);
$("add-managed-shortcut").addEventListener("click", () => editShortcut());
function shortcutDraft() {
  const type = $("shortcut-type").value;
  if (type === "program") {
    if (!shortcutProgram || (panelMode === "real" && shortcutProgram.id === "demo")) {
      throw new Error("Elige un programa de este equipo con Examinar.");
    }
    return { app: "program", program: shortcutProgram };
  }
  if (type === "web") {
    const url = viewerURL($("shortcut-url").value.trim());
    if (!url) throw new Error("Introduce una dirección HTTP o HTTPS sin credenciales.");
    return { app: "web", url };
  }
  const app = $("shortcut-app").value;
  return app === "youtube" ? { app, youtubeMode: $("shortcut-youtube-mode").value } : { app };
}

$("shortcut-choose-program").addEventListener("click", async event => {
  const control = event.currentTarget;
  const version = shortcutEditorVersion;
  const currentEditor = () => version === shortcutEditorVersion && settingsSection === "shortcut-settings" && $("settings").open;
  control.disabled = true;
  $("shortcut-message").textContent = panelMode === "demo" ? "Preparando ejemplo…" : "Selecciona un ejecutable en el escritorio.";
  try {
    const { program } = await request("/api/shortcuts/program/choose", {});
    if (!currentEditor()) return;
    if (program) {
      shortcutProgram = program;
      updateShortcutDestination();
    }
    $("shortcut-message").textContent = program ? "Programa seleccionado." : "Selección cancelada.";
  } catch (error) {
    if (currentEditor()) $("shortcut-message").textContent = error.message;
  } finally {
    control.disabled = false;
  }
});

async function testShortcut(control, readShortcut) {
  const version = shortcutEditorVersion;
  const output = $("shortcut-message");
  control.disabled = true;
  output.textContent = "";
  try {
    const message = await openShortcut(readShortcut());
    if (version === shortcutEditorVersion) output.textContent = message;
  } catch (error) {
    if (version === shortcutEditorVersion) output.textContent = error.message;
  } finally {
    control.disabled = false;
  }
}

$("try-shortcut").addEventListener("click", event => testShortcut(event.currentTarget, shortcutDraft));

$("shortcut-form").addEventListener("submit", event => {
  event.preventDefault();
  const label = $("shortcut-name").value.trim();
  let destination;
  try {
    if (!label) throw new Error("Introduce un nombre para el acceso.");
    destination = shortcutDraft();
  } catch (error) {
    $("shortcut-message").textContent = error.message;
    return;
  }
  const selected = editingShortcutId;
  const shortcut = { id: selected || crypto.randomUUID(), label, ...destination, inDock: $("shortcut-in-dock").checked };
  shortcuts = selected ? shortcuts.map(item => item.id === selected ? shortcut : item) :
    [...shortcuts, shortcut];
  persist();
  renderShortcuts();
  showShortcutList("Acceso guardado.", shortcut.id);
});
$("delete-shortcut").addEventListener("click", () => {
  const shortcut = shortcuts.find(item => item.id === editingShortcutId);
  if (!shortcut || !confirm(`¿Eliminar el acceso «${shortcut.label}»?`)) return;
  shortcuts = shortcuts.filter(item => item.id !== shortcut.id);
  persist();
  renderShortcuts();
  showShortcutList("Acceso eliminado.");
});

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


async function refreshConnectionSettings() {
  const control = $("refresh-network");
  if (control.disabled) return;
  control.disabled = true;
  const output = $("network-status");
  try {
    const data = await request("/api/network?details=1");
    paintNetworkIndicators(data);
    const groups = networkTypes.map(([key, label]) => {
      const group = node("section", "network-interface-group");
      const title = node("h2");
      title.append(icon(key), label);
      group.append(title);
      const items = data.interfaces?.[key] ?? [];
      if (!items.length) group.append(node("p", "", data.available ? "Sin adaptador detectado" : "Estado no disponible"));
      for (const item of items) {
        const row = node("div", "network-interface");
        row.dataset.state = item.state;
        const states = { on: "Conectada", off: "Desconectada", busy: "Conectando…", unknown: "Estado desconocido" };
        row.append(node("p", "network-link-state", item.name + " · " + states[item.state]));
        if (item.connection) row.append(node("p", "", item.connection));
        if (item.addresses?.length) {
          const addresses = node("dl", "network-addresses");
          for (const address of item.addresses) {
            addresses.append(node("dt", "", address.includes(":") ? "IPv6" : "IPv4"), node("dd", "", address));
          }
          row.append(addresses);
        } else {
          row.append(node("p", "", item.addresses === null ? "IP no disponible" : "Sin dirección IP"));
        }
        group.append(row);
      }
      return group;
    });
    $("network-interfaces").replaceChildren(...groups);
    output.textContent = panelMode === "demo" ? "Direcciones simuladas · Modo Demo" : "";
  } catch (error) {
    output.textContent = error.message;
  } finally {
    control.disabled = false;
  }
  await refreshWifi();
}

async function refreshWifi(scan = false) {
  if ($("refresh-wifi").disabled) return;
  $("refresh-wifi").disabled = true;
  $("wifi-status").textContent = scan ? "Buscando redes…" : "Consultando Wi-Fi…";
  try {
    const { networks } = await request(scan ? "/api/wifi/scan" : "/api/wifi", scan ? {} : undefined);
    $("wifi-status").textContent = networks.length ? "" : "No se encontraron redes Wi-Fi.";
    $("wifi-networks").replaceChildren(...networks.map(network => {
      const row = node("li");
      row.append(node("span", "", network.name),
        node("span", "", `${network.active ? "Conectada · " : ""}${network.signal} %`));
      return row;
    }));
  } catch (error) {
    $("wifi-status").textContent = error.message;
  } finally {
    $("refresh-wifi").disabled = false;
  }
}
$("refresh-network").addEventListener("click", refreshConnectionSettings);
$("refresh-wifi").addEventListener("click", () => refreshWifi(true));
window.addEventListener("focus", () => {
  if ($("settings").open && settingsSection === "wifi-settings") refreshConnectionSettings();
});
$("manage-wifi").addEventListener("click", async event => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await request("/api/launch", { app: "wifi" });
    $("network-status").textContent = panelMode === "demo" ? "Gestor de conexiones simulado." : "Gestor de conexiones abierto.";
  } catch (error) {
    $("network-status").textContent = error.message;
  } finally {
    control.disabled = false;
  }
});

function setHomeMenu(open) {
  $("home-actions").hidden = !open;
  $("home-menu").setAttribute("aria-expanded", String(open));
}

async function launch(app) {
  if (app === "multimedia" || multimedia.hasSource(app)) return multimedia.open(app);
  try { await request("/api/launch", { app }); } catch (error) { notify(error.message); }
}

$("home-menu").addEventListener("click", () => setHomeMenu($("home-actions").hidden));
$("manage-spaces").addEventListener("click", () => openSettings("space-settings"));
$("open-settings").addEventListener("click", () => openSettings());
$("network-indicators").addEventListener("click", () => openSettings("wifi-settings"));
$("add-shortcut").addEventListener("click", () => {
  openSettings("shortcut-settings");
  editShortcut();
  $("shortcut-name").focus();
});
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
  const control = event.target.closest("button");
  if (event.isPrimary && event.pointerType !== "mouse" && (!control || control.matches(".device-card-open"))) {
    pointerStart = { x: event.clientX, y: event.clientY };
  }
});
$("workspace").addEventListener("pointerup", event => {
  if (!pointerStart || !event.isPrimary) return;
  const dx = event.clientX - pointerStart.x;
  const dy = event.clientY - pointerStart.y;
  pointerStart = undefined;
  if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
    cardSwipeUntil = performance.now() + 300;
    selectPage(dx < 0 ? page + 1 : page - 1);
  }
});
$("workspace").addEventListener("pointercancel", () => { pointerStart = undefined; });
small.addEventListener("change", renderCards);

let editingAlarm;
let editingEvent;
let editingReminder;
let alarmAudio;
let ringTimer;
let ringStop;
let lastClockMinute;
let clockSection = "alarms";
let calendarDate = new Date();
const calendarDateFormat = new Intl.DateTimeFormat("es", { dateStyle: "full" });
const calendarMonthFormat = new Intl.DateTimeFormat("es", { month: "long", year: "numeric" });
const clockTimeFormat = new Intl.DateTimeFormat("es", { timeStyle: "short" });
const clockDateFormat = new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" });

function localDay(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function localMinute(date) {
  return [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
}

function resetAlarmForm() {
  editingAlarm = undefined;
  $("alarm-form").reset();
  $("save-alarm").textContent = "Añadir alarma";
  $("cancel-alarm").hidden = true;
  $("alarm-form").hidden = true;
  $("new-alarm").hidden = false;
}

function openAlarmEditor() {
  $("alarm-form").hidden = false;
  $("new-alarm").hidden = true;
  $("cancel-alarm").hidden = false;
  $("alarm-time").focus();
}

function nextClockAlarm(now = new Date()) {
  const day = localDay(now);
  const time = localMinute(now);
  return alarms.filter(alarm => alarm.enabled).map(alarm => ({
    alarm, tomorrow: alarm.time < time || alarm.lastDay === day,
  })).sort((a, b) => Number(a.tomorrow) - Number(b.tomorrow) || a.alarm.time.localeCompare(b.alarm.time))[0];
}

function renderNextAlarm(now) {
  const next = nextClockAlarm(now);
  $("next-alarm").hidden = !next;
  if (!next) return;
  $("next-alarm-time").dateTime = next.alarm.time;
  updateText($("next-alarm-time"), next.alarm.time);
  updateText($("next-alarm-label"), `${next.tomorrow ? "Mañana" : "Hoy"} · ${next.alarm.label}`);
}

function renderAlarms() {
  updateAlarmIndicator();
  renderNextAlarm();
  const rows = [...alarms].sort((a, b) => a.time.localeCompare(b.time)).map(alarm => {
    const row = node("li", "clock-row alarm-row");
    row.dataset.enabled = String(alarm.enabled);
    const info = node("div", "clock-row-info");
    const time = node("time", "alarm-time", alarm.time);
    time.dateTime = alarm.time;
    info.append(time, node("strong", "", alarm.label), node("small", "", alarm.repeat ? "Cada día" : "Una vez"));
    const actions = node("div", "clock-row-actions");
    const toggle = button(alarm.enabled ? "Desactivar" : "Activar", () => {
      alarm.enabled = !alarm.enabled;
      persist();
      renderAlarms();
    }, "quiet alarm-toggle");
    toggle.setAttribute("aria-label", `Alarma ${alarm.label} a las ${alarm.time}`);
    toggle.setAttribute("aria-pressed", String(alarm.enabled));
    actions.append(toggle, button("Editar", () => {
        editingAlarm = alarm.id;
        $("alarm-time").value = alarm.time;
        $("alarm-label").value = alarm.label;
        $("alarm-repeat").checked = alarm.repeat;
        $("save-alarm").textContent = "Guardar cambios";
        openAlarmEditor();
      }, "quiet"), button("Quitar", () => {
        alarms = alarms.filter(item => item.id !== alarm.id);
        if (editingAlarm === alarm.id) resetAlarmForm();
        persist();
        renderAlarms();
      }, "quiet"));
    row.append(info, actions);
    return row;
  });
  $("alarm-list").replaceChildren(...(rows.length ? rows : [node("li", "clock-empty", "No hay alarmas programadas.")]));
}

function updateAlarmIndicator() {
  const active = alarms.filter(alarm => alarm.enabled).length;
  const pendingReminders = reminders.filter(reminder => !reminder.alerted).length;
  const indicator = $("alarm-indicator");
  indicator.hidden = !active && !pendingReminders;
  const label = [
    active && (active === 1 ? "1 alarma activa" : `${active} alarmas activas`),
    pendingReminders && (pendingReminders === 1 ? "1 recordatorio pendiente" : `${pendingReminders} recordatorios pendientes`),
  ].filter(Boolean).join(" · ");
  indicator.setAttribute("aria-label", `${label}. Abrir ${active ? "alarmas" : "recordatorios"}.`);
  indicator.title = label;
}

function activateAlarmAudio() {
  if (!globalThis.AudioContext) return;
  alarmAudio ??= new AudioContext();
  if (alarmAudio.state === "suspended") alarmAudio.resume().catch(() => {});
}

function beepAlarm() {
  if (alarmAudio?.state !== "running") return;
  const tone = alarmAudio.createOscillator();
  const volume = alarmAudio.createGain();
  const at = alarmAudio.currentTime;
  tone.frequency.value = 880;
  volume.gain.setValueAtTime(0.001, at);
  volume.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
  volume.gain.exponentialRampToValueAtTime(0.001, at + 0.25);
  tone.connect(volume).connect(alarmAudio.destination);
  tone.start(at);
  tone.stop(at + 0.25);
}

function stopAlarmAudio() {
  clearInterval(ringTimer);
  clearTimeout(ringStop);
}

function checkAlarms(now) {
  const day = localDay(now);
  const minute = localMinute(now);
  const due = alarms.filter(alarm => alarm.enabled && alarm.time === minute && alarm.lastDay !== day);
  const dueReminders = reminders.filter(item => !item.alerted && new Date(item.day + "T" + item.time) <= now);
  if (!due.length && !dueReminders.length) return;
  for (const alarm of due) {
    alarm.lastDay = day;
    if (!alarm.repeat) alarm.enabled = false;
  }
  for (const reminder of dueReminders) reminder.alerted = true;
  persist();
  updateAlarmIndicator();
  if ($("clock-tools").open) renderClockSection();
  const alert = $("alarm-alert");
  const items = $("alarm-alert-items");
  if (!alert.open) {
    document.dispatchEvent(new Event("upic-attention"));
    items.replaceChildren();
    $("alarm-alert-title").textContent = due.length && dueReminders.length ? "Avisos" :
      due.length ? (due.length === 1 ? "Alarma" : "Alarmas") :
        dueReminders.length === 1 ? "Recordatorio" : "Recordatorios";
    alert.showModal();
  } else {
    $("alarm-alert-title").textContent = "Avisos";
  }
  items.append(...due.map(alarm => node("li", "", `${alarm.time} · ${alarm.label}`)),
    ...dueReminders.map(reminder => node("li", "", `${reminder.time} · ${reminder.title}`)));
  stopAlarmAudio();
  beepAlarm();
  ringTimer = setInterval(beepAlarm, 1400);
  ringStop = setTimeout(stopAlarmAudio, 60000);
}

function resetCalendarForm() {
  editingEvent = undefined;
  $("calendar-form").reset();
  $("save-calendar-event").textContent = "Añadir";
  $("save-calendar-event").setAttribute("aria-label", "Añadir al calendario");
  $("cancel-calendar-event").hidden = true;
}

function calendarEntryParts(title) {
  const match = /^(\d\d:\d\d) (.+)$/.exec(title);
  return match ? { time: match[1], title: match[2] } : { time: "", title };
}

function openReminderEditor(day = localDay(new Date()), item) {
  editingReminder = item?.id;
  $("reminder-form").reset();
  $("reminder-day").value = day;
  $("reminder-time").value = item?.time ?? "";
  $("reminder-title").value = item?.title ?? "";
  $("reminder-status").textContent = "";
  $("save-reminder").textContent = item ? "Guardar cambios" : "Guardar recordatorio";
  $("cancel-reminder").hidden = !item;
}

function renderReminders() {
  updateAlarmIndicator();
  const ordered = [...reminders].sort((left, right) =>
    Number(!!left.alerted) - Number(!!right.alerted) || (left.day + left.time).localeCompare(right.day + right.time));
  const rows = ordered.map(item => {
    const row = node("li", "clock-row");
    const info = node("div", "clock-row-info");
    const date = calendarDateFormat.format(new Date(item.day + "T12:00:00"));
    info.append(node("strong", "", item.title),
      node("small", "", `${date} · ${item.time}${item.alerted ? " · Avisado" : ""}`));
    const actions = node("div", "clock-row-actions");
    actions.append(button("Editar", () => {
      openReminderEditor(item.day, item);
      $("reminder-title").focus();
    }, "quiet"), button("Quitar", () => {
      reminders = reminders.filter(reminder => reminder.id !== item.id);
      if (editingReminder === item.id) openReminderEditor();
      persist();
      renderReminders();
    }, "quiet"));
    row.append(info, actions);
    return row;
  });
  $("reminder-list").replaceChildren(...(rows.length ? rows : [node("li", "clock-empty", "No hay recordatorios.")]));
}

function renderCalendar(focusDay = false) {
  const year = calendarDate.getFullYear();
  const month = calendarDate.getMonth();
  const selected = localDay(calendarDate);
  const today = localDay(new Date());
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const grid = $("calendar-days");
  $("calendar-month").textContent = calendarMonthFormat.format(calendarDate);
  grid.replaceChildren();
  for (let blank = 0; blank < (first.getDay() + 6) % 7; blank++) grid.append(node("span"));
  const eventDays = new Set(calendarEvents.map(event => event.day));
  const reminderDays = new Set(reminders.map(item => item.day));
  for (let day = 1; day <= days; day++) {
    const date = new Date(year, month, day);
    const key = localDay(date);
    const control = button(String(day), () => {
      calendarDate = date;
      resetCalendarForm();
      renderCalendar(true);
    }, eventDays.has(key) ? "quiet has-events" : "quiet");
    if (reminderDays.has(key)) control.classList.add("has-reminders");
    const marker = [eventDays.has(key) && "con citas", reminderDays.has(key) && "con recordatorios"].filter(Boolean);
    control.setAttribute("aria-label", [calendarDateFormat.format(date), ...marker].join(", "));
    control.setAttribute("aria-pressed", String(key === selected));
    if (key === today) control.setAttribute("aria-current", "date");
    grid.append(control);
    if (focusDay && key === selected) control.focus();
  }
  $("calendar-day-title").textContent = calendarDateFormat.format(calendarDate);
  const rows = calendarEvents.filter(event => event.day === selected)
    .sort((left, right) => left.title.localeCompare(right.title, "es", { numeric: true })).map(event => {
    const row = node("li", "clock-row");
    const info = node("div", "clock-row-info");
    const { time, title } = calendarEntryParts(event.title);
    info.append(node("strong", "", title));
    if (time) info.append(node("small", "", time));
    const actions = node("div", "clock-row-actions");
    actions.append(button("Editar", () => {
      editingEvent = event.id;
      $("calendar-event-title").value = title;
      $("calendar-event-time").value = time;
      $("save-calendar-event").textContent = "Guardar cambios";
      $("save-calendar-event").setAttribute("aria-label", "Guardar cambios");
      $("cancel-calendar-event").hidden = false;
      $("calendar-event-title").focus();
    }, "quiet"), button("Quitar", () => {
      calendarEvents = calendarEvents.filter(item => item.id !== event.id);
      if (editingEvent === event.id) resetCalendarForm();
      persist();
      renderCalendar();
    }, "quiet"));
    row.append(info, actions);
    return row;
  });
  for (const item of reminders.filter(reminder => reminder.day === selected).sort((a, b) => a.time.localeCompare(b.time))) {
    const row = node("li", "clock-row");
    const info = node("div", "clock-row-info");
    info.append(node("strong", "", item.title), node("small", "", `${item.time} · ${item.alerted ? "Avisado" : "Recordatorio"}`));
    const actions = node("div", "clock-row-actions");
    actions.append(button("Editar", () => {
      showClockSection("reminders");
      openReminderEditor(item.day, item);
      $("reminder-title").focus();
    }, "quiet"));
    row.append(info, actions);
    rows.push(row);
  }
  $("calendar-events").replaceChildren(...(rows.length ? rows : [node("li", "clock-empty", "Sin citas ni recordatorios.")]));
}

function voiceCalendar({ operation, day, label, time }) {
  const date = new Date(day + "T12:00:00");
  if (localDay(date) !== day) return "No he entendido la fecha.";
  const when = calendarDateFormat.format(date);
  const entries = calendarEvents.filter(item => item.day === day);
  if (operation === "read") {
    if (!entries.length) return "No tienes citas el " + when + ".";
    return "El " + when + " tienes " + entries.map(item => item.title).sort().join(". ") + ".";
  }
  if (operation === "open") {
    if (!$("clock-tools").open) openClock("calendar");
    else showClockSection("calendar");
    calendarDate = date;
    resetCalendarForm();
    renderCalendar(true);
    return "Calendario del " + when + ".";
  }
  const title = time ? time + " " + label : label;
  const same = text => title.localeCompare(text, "es", { sensitivity: "base" }) === 0;
  if (operation === "add") {
    if (entries.some(item => same(item.title))) return "Esa cita ya figura en el calendario.";
    calendarEvents.push({ id: crypto.randomUUID(), day, title });
  } else if (operation === "remove") {
    const matches = entries.filter(item => same(item.title) ||
      (!time && same(item.title.replace(/^\d\d:\d\d\s+/, ""))));
    if (matches.length !== 1) return "No hay una coincidencia única. Repite con el día, la hora y el título.";
    const event = matches[0];
    if (!confirm("¿Quitar «" + event.title + "» del " + when + "?")) return "Cancelado.";
    calendarEvents = calendarEvents.filter(item => item.id !== event.id);
    if (editingEvent === event.id) resetCalendarForm();
  } else return "No he entendido la orden de calendario.";
  persist();
  renderCalendar();
  return operation === "add" ? "Anotado para el " + when + ". " + title + "." : "Cita eliminada.";
}

function renderClockSection() {
  if (clockSection === "calendar") renderCalendar();
  else if (clockSection === "reminders") renderReminders();
  else if (clockSection === "alarms") renderAlarms();
}

function showClockSection(section) {
  clockSection = section;
  for (const [tab, panel] of [["alarms", "alarm-tools"], ["calendar", "calendar-tools"], ["reminders", "reminder-tools"], ["weather", "weather-tools"]]) {
    $(panel).hidden = tab !== section;
    $("show-" + tab).setAttribute("aria-pressed", String(tab === section));
  }
  if (section === "weather") loadWeatherSettings();
  else renderClockSection();
}

function openClock(section = "alarms") {
  if ($("clock-tools").open) return;
  activateAlarmAudio();
  resetAlarmForm();
  resetCalendarForm();
  openReminderEditor();
  calendarDate = new Date();
  showClockSection(section);
  $("clock-tools").showModal();
}
$("open-clock").addEventListener("click", () => openClock());
$("alarm-indicator").addEventListener("click", () => {
  openClock(alarms.some(alarm => alarm.enabled) ? "alarms" : "reminders");
});
for (const tab of ["alarms", "calendar", "reminders", "weather"]) {
  $("show-" + tab).addEventListener("click", () => showClockSection(tab));
}
document.addEventListener("pointerup", activateAlarmAudio, { once: true });
document.addEventListener("keydown", activateAlarmAudio, { once: true });
$("new-alarm").addEventListener("click", openAlarmEditor);
$("cancel-alarm").addEventListener("click", () => {
  resetAlarmForm();
  $("new-alarm").focus();
});
$("alarm-alert").addEventListener("close", stopAlarmAudio);
$("alarm-form").addEventListener("submit", event => {
  event.preventDefault();
  activateAlarmAudio();
  const time = $("alarm-time").value;
  if (!time) return;
  saveClockAlarm(time, $("alarm-label").value.trim(), $("alarm-repeat").checked, editingAlarm);
  resetAlarmForm();
  $("new-alarm").focus();
});

function saveClockAlarm(time, label, repeat, id) {
  const now = new Date();
  const existing = alarms.find(alarm => alarm.id === id);
  const alarm = {
    id: id ?? crypto.randomUUID(), time, label: label || "Alarma",
    repeat, enabled: existing?.enabled ?? true,
    lastDay: time === localMinute(now) ? localDay(now) : undefined,
  };
  alarms = existing ? alarms.map(item => item.id === alarm.id ? alarm : item) : [...alarms, alarm];
  persist();
  renderAlarms();
}
for (const [id, delta] of [["calendar-prev", -1], ["calendar-next", 1]]) {
  $(id).addEventListener("click", () => {
    calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() + delta, 1);
    resetCalendarForm();
    renderCalendar();
  });
}
$("calendar-today").addEventListener("click", () => {
  calendarDate = new Date();
  resetCalendarForm();
  renderCalendar(true);
});
$("calendar-add-reminder").addEventListener("click", () => {
  showClockSection("reminders");
  openReminderEditor(localDay(calendarDate));
  $("reminder-title").focus();
});
$("cancel-calendar-event").addEventListener("click", resetCalendarForm);
$("calendar-form").addEventListener("submit", event => {
  event.preventDefault();
  const title = $("calendar-event-title").value.trim();
  const time = $("calendar-event-time").value;
  if (!title) return;
  const entry = { id: editingEvent ?? crypto.randomUUID(), day: localDay(calendarDate), title: time ? time + " " + title : title };
  calendarEvents = editingEvent ? calendarEvents.map(item => item.id === entry.id ? entry : item) :
    [...calendarEvents, entry];
  persist();
  resetCalendarForm();
  renderCalendar();
});

$("cancel-reminder").addEventListener("click", () => openReminderEditor());
$("reminder-form").addEventListener("submit", event => {
  event.preventDefault();
  const title = $("reminder-title").value.trim();
  const day = $("reminder-day").value;
  const time = $("reminder-time").value;
  const deadline = new Date(day + "T" + time).getTime();
  if (!title || !Number.isFinite(deadline)) return;
  if (deadline <= Date.now()) {
    $("reminder-status").textContent = "Elige una fecha y una hora futuras.";
    return;
  }
  const item = { id: editingReminder ?? crypto.randomUUID(), title, day, time };
  reminders = editingReminder ? reminders.map(reminder => reminder.id === item.id ? item : reminder) : [...reminders, item];
  persist();
  renderReminders();
  openReminderEditor(day);
  $("reminder-status").textContent = "Recordatorio guardado.";
});

function updateClock() {
  const now = new Date();
  const minute = localDay(now) + "T" + localMinute(now);
  if (minute === lastClockMinute) return;
  lastClockMinute = minute;
  updateText($("clock"), clockTimeFormat.format(now));
  updateText($("date"), clockDateFormat.format(now));
  checkAlarms(now);
  if ($("clock-tools").open && clockSection === "alarms") renderNextAlarm(now);
}
initWeather(saved?.weather);
migrateSavedSpaces();
updateClock();
updateAlarmIndicator();
renderShortcuts();
setInterval(updateClock, 1000);
refresh();
