"use strict";

const runningScenes = new Set();
const sceneDeviceKinds = ["light", "plug", "switch", "device"];
const sceneEditor = $("scene-form");
const sceneSelector = $("scene-select");
const sceneDevice = $("scene-device");
const scenePlacement = $("scene-space");
const sceneMessage = $("scene-message");
let sceneDraft = [];

for (const scene of sceneItems) catalog.set(scene.id, { ...scene, kind: "scene" });

function updateSceneVoiceExample() {
  const hint = $("scene-voice-example");
  const label = $("scene-name").value.trim();
  hint.hidden = !$("scene-by-voice").checked || !label;
  hint.textContent = hint.hidden ? "" : `Tras la palabra de activación, di «Activa la escena ${label}».`;
}

function sceneVoiceHeader() {
  const entries = sceneItems.filter(scene => scene.byVoice).map(scene => [scene.id, scene.label]);
  return entries.length ? encodeURIComponent(JSON.stringify(Object.fromEntries(entries))) : "";
}

function renderSceneCard(tile, scene) {
  const activate = button(runningScenes.has(scene.id) ? "Aplicando…" : "Activar",
    () => applyScene(scene), "card-open");
  activate.setAttribute("aria-label", "Activar escena " + scene.label);
  activate.disabled = runningScenes.has(scene.id);
  tile.append(icon("star", "device-icon"), node("div", "card-title", scene.label), activate);
  return tile;
}

function refreshSceneChoices() {
  const selected = sceneDevice.value;
  const included = new Set(sceneDraft.map(action => action.id));
  const available = [...catalog.values()]
    .filter(card => sceneDeviceKinds.includes(card.kind) && !included.has(card.id))
    .sort((a, b) => a.label.localeCompare(b.label, "es"));
  sceneDevice.replaceChildren(new Option("Selecciona un equipo", ""),
    ...available.map(card => new Option(card.label, card.id)));
  if (available.some(card => card.id === selected)) sceneDevice.value = selected;
  $("scene-add-device").disabled = !sceneDevice.value;
}

function renderSceneSettings(id = sceneSelector.value) {
  const scene = sceneItems.find(item => item.id === id);
  sceneSelector.replaceChildren(new Option("Nueva escena", ""),
    ...sceneItems.map(item => new Option(item.label, item.id)));
  sceneSelector.value = scene?.id ?? "";
  $("scene-name").value = scene?.label ?? "";
  $("scene-in-dock").checked = Boolean(scene?.inDock);
  $("scene-by-voice").checked = Boolean(scene?.byVoice);
  updateSceneVoiceExample();
  sceneDraft = (scene?.actions ?? []).map(action => ({ ...action, settings: { ...action.settings } }));
  scenePlacement.replaceChildren(new Option("Colocar después", ""),
    ...(spaces ?? []).map(space => new Option(space.label, space.id)));
  scenePlacement.value = current ?? "";
  scenePlacement.hidden = $("scene-space-label").hidden = Boolean(scene);
  $("scene-delete").hidden = !scene;
  sceneMessage.textContent = "";
  refreshSceneChoices();
  $("scene-actions").replaceChildren(...sceneDraft.map(sceneActionRow));
}

function sceneActionRow(action) {
  const card = catalog.get(action.id);
  const row = node("fieldset", "scene-action");
  row.append(node("legend", "", card?.label ?? "Equipo no disponible"));
  const tools = node("div", "field-row");
  const power = node("select");
  power.setAttribute("aria-label", "Estado de " + (card?.label ?? "este equipo"));
  power.append(new Option("Encender", "on"), new Option("Apagar", "off"));
  power.value = action.on ? "on" : "off";
  tools.append(power, button("Quitar de la escena", () => {
    sceneDraft = sceneDraft.filter(item => item !== action);
    row.remove();
    refreshSceneChoices();
    (sceneDevice.disabled ? $("scene-name") : sceneDevice).focus();
  }, "quiet"));
  row.append(tools);
  if (card?.kind === "light") {
    const settings = node("div", "scene-form");
    const status = node("output");
    const configure = button("Ajustes de luz", async () => {
      configure.disabled = true;
      status.textContent = "Consultando la bombilla…";
      try {
        const { controls } = await request("/api/light?id=" + encodeURIComponent(action.id));
        if (!row.isConnected) return;
        if (Object.keys(controls).length) {
          settings.prepend(sceneLightSettings(action, controls));
          configure.hidden = true;
          status.textContent = "";
        } else {
          status.textContent = "Esta luz solo ofrece encendido y apagado en la escena.";
        }
      } catch (error) {
        status.textContent = error.message;
      } finally {
        configure.disabled = false;
      }
    }, "quiet");
    settings.hidden = !action.on;
    power.addEventListener("change", () => { settings.hidden = power.value === "off"; });
    settings.append(configure, status);
    row.append(settings);
  }
  power.addEventListener("change", () => { action.on = power.value === "on"; });
  return row;
}

function sceneLightSettings(action, controls) {
  const fields = node("div", "scene-form");
  const prefix = "scene-" + action.id;
  if (controls.brightness) {
    const { control } = appendIntegrationField(fields, { id: "brightness", label: "Brillo (%)", type: "number",
      placeholder: "Conservar" }, prefix, action.settings.brightness ?? "");
    control.required = false;
    control.min = controls.brightness.min;
    control.max = controls.brightness.max;
    control.step = controls.brightness.step;
    control.addEventListener("input", () => {
      if (control.value) action.settings.brightness = Number(control.value);
      else delete action.settings.brightness;
    });
  }
  const labels = { temperature: "Temperatura de color", color: "Color", effect: "Efecto" };
  const modes = Object.keys(labels).filter(key => controls[key]);
  if (!modes.length) return fields;
  const savedMode = Object.keys(labels).find(key => Object.hasOwn(action.settings, key));
  if (savedMode && !modes.includes(savedMode)) {
    modes.push(savedMode);
    fields.append(node("small", "", "El ajuste guardado no está disponible ahora mismo."));
  }
  const { control: appearance } = appendIntegrationField(fields, { id: "appearance", label: "Color y ambiente",
    options: [["", "Conservar"], ...modes.map(key => [key, labels[key]])] }, prefix, savedMode ?? "");
  appearance.required = false;
  const value = node("div", "scene-form");
  fields.append(value);
  function showValue() {
    value.replaceChildren();
    const key = appearance.value;
    const info = controls[key];
    if (!info) return;
    const descriptor = { id: key, label: key === "temperature" ? "Temperatura (K)" : labels[key],
      type: key === "color" ? "color" : "number", options: info.options?.map(option => [option, option]) };
    const chosen = action.settings[key] ?? info.value ?? info.options?.[0];
    const { control } = appendIntegrationField(value, descriptor, prefix, chosen);
    if (key === "temperature") {
      control.min = info.min;
      control.max = info.max;
      control.step = info.step;
    }
    action.settings[key] = key === "temperature" ? Number(control.value) : control.value;
    control.addEventListener("input", () => {
      action.settings[key] = key === "temperature" ? Number(control.value) : control.value;
    });
  }
  appearance.addEventListener("change", () => {
    for (const key of Object.keys(labels)) delete action.settings[key];
    showValue();
  });
  showValue();
  return fields;
}

sceneSelector.addEventListener("change", () => renderSceneSettings());
$("scene-name").addEventListener("input", updateSceneVoiceExample);
$("scene-by-voice").addEventListener("change", updateSceneVoiceExample);
sceneDevice.addEventListener("change", () => { $("scene-add-device").disabled = !sceneDevice.value; });
$("scene-add-device").addEventListener("click", () => {
  if (!sceneDevice.value || sceneDraft.some(action => action.id === sceneDevice.value)) return;
  const action = { id: sceneDevice.value, on: true, settings: {} };
  sceneDraft.push(action);
  $("scene-actions").append(sceneActionRow(action));
  refreshSceneChoices();
  sceneMessage.textContent = "";
});

sceneEditor.addEventListener("submit", event => {
  event.preventDefault();
  const label = $("scene-name").value.trim();
  if (!label || !sceneDraft.length) {
    sceneMessage.textContent = label ? "Añade al menos un equipo a la escena." : "Indica un nombre para la escena.";
    return;
  }
  const id = sceneSelector.value || `scene:${crypto.randomUUID()}`;
  const byVoice = $("scene-by-voice").checked;
  const collator = new Intl.Collator("es", { sensitivity: "base" });
  if (byVoice && sceneItems.some(item => item.id !== id && item.byVoice && collator.compare(item.label, label) === 0)) {
    sceneMessage.textContent = "Otra escena de voz ya usa ese nombre. Elige uno distinto.";
    $("scene-name").focus();
    return;
  }
  const scene = {
    id, label, inDock: $("scene-in-dock").checked, byVoice,
    actions: sceneDraft.map(action => ({ ...action, settings: action.on ? { ...action.settings } : {} })),
  };
  if (sceneSelector.value) {
    sceneItems = sceneItems.map(item => item.id === id ? scene : item);
  } else {
    sceneItems.push(scene);
    const space = spaces?.find(item => item.id === scenePlacement.value);
    if (space) space.cards.push(id);
  }
  catalog.set(id, { ...scene, kind: "scene" });
  persist();
  renderCards();
  renderShortcuts();
  renderSceneSettings(id);
  sceneMessage.textContent = "Escena guardada.";
});

$("scene-delete").addEventListener("click", () => {
  const scene = sceneItems.find(item => item.id === sceneSelector.value);
  if (!scene || !confirm(`¿Eliminar la escena «${scene.label}» de Upic?`)) return;
  sceneItems = sceneItems.filter(item => item.id !== scene.id);
  catalog.delete(scene.id);
  for (const space of spaces ?? []) space.cards = space.cards.filter(id => id !== scene.id);
  persist();
  renderCards();
  renderShortcuts();
  renderSceneSettings("");
  sceneMessage.textContent = "Escena eliminada.";
});

async function applyScene(scene, announce = notify) {
  if (runningScenes.has(scene.id)) {
    announce(`La escena «${scene.label}» ya se está aplicando.`);
    return;
  }
  runningScenes.add(scene.id);
  renderCards();
  const failures = await Promise.all(scene.actions.map(async action => {
    const card = catalog.get(action.id);
    if (!card || !sceneDeviceKinds.includes(card.kind)) return "Equipo no disponible";
    if (pending.has(action.id)) return card.label;
    pending.add(action.id);
    try {
      const state = await request("/api/power", { id: action.id, on: action.on });
      catalog.set(action.id, { ...catalog.get(action.id), on: state.on, status: "" });
      if (action.on && card.kind === "light") {
        const settings = Object.entries(action.settings).sort(([a], [b]) =>
          Number(a === "brightness") - Number(b === "brightness"));
        for (const [setting, value] of settings) {
          const light = await request("/api/light", { id: action.id, setting, value });
          catalog.set(action.id, { ...catalog.get(action.id), on: light.on, status: "" });
        }
      }
      return null;
    } catch {
      return card.label;
    } finally {
      pending.delete(action.id);
    }
  }));
  runningScenes.delete(scene.id);
  renderCards();
  const missing = failures.filter(Boolean);
  announce(missing.length ? `«${scene.label}» quedó incompleta. Revisa ${missing.join(", ")}.` : `Escena «${scene.label}» activada.`);
}
