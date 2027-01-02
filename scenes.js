"use strict";

const runningScenes = new Set();
const sceneDeviceKinds = ["light", "plug", "switch", "device"];
const sceneEditor = $("scene-form");
const sceneDevice = $("scene-device");
const sceneMessage = $("scene-message");
let sceneDraft = [];
let editingSceneId;
let scenePlacement = new Map();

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
  setCardAction(activate, "Activar escena " + scene.label);
  activate.disabled = runningScenes.has(scene.id);
  tile.classList.add("scene-card");
  tile.append(icon(sceneGlyph(scene), "device-icon"), node("div", "card-title", scene.label),
    node("span", "scene-card-summary", sceneDeviceCount(scene.actions?.length ?? 0)), activate);
  return tile;
}

function sceneDeviceCount(count) {
  return count === 1 ? "1 equipo" : `${count} equipos`;
}

function sceneActionSummary(action) {
  if (!action.on) return "Apagar";
  const { brightness, temperature, color, effect } = action.settings ?? {};
  return ["Encender", Number.isFinite(brightness) && `${brightness} %`,
    Number.isFinite(temperature) && `${temperature} K`, typeof color === "string" && color.toUpperCase(),
    effect].filter(Boolean).join(" · ");
}

function sceneDeviceGlyph(card) {
  return card?.kind === "switch" ? "power" : card?.kind ?? "device";
}

function showSceneList(message = "", focusId) {
  editingSceneId = undefined;
  sceneEditor.hidden = true;
  $("scene-overview").hidden = false;
  $("scene-empty").hidden = sceneItems.length > 0;
  sceneMessage.textContent = message;
  setSettingsBack();
  let focus = $("scene-new");
  $("scene-list").replaceChildren(...sceneItems.map(scene => {
    const actions = scene.actions ?? [];
    const item = node("li", "scene-preview");
    const heading = node("div", "scene-preview-heading");
    const badge = node("span", "device-row-icon scene-badge");
    badge.append(icon(sceneGlyph(scene)));
    const info = node("div", "device-row-info");
    const locations = (spaces ?? []).filter(space => space.cards.includes(scene.id)).map(space => space.label);
    if (scene.inDock) locations.push("Barra inferior");
    if (scene.byVoice) locations.push("Voz");
    info.append(node("strong", "", scene.label), node("small", "", locations.join(" · ") || sceneDeviceCount(actions.length)));
    heading.append(badge, info);

    const preview = node("ul", "scene-preview-actions");
    for (const action of actions.slice(0, 3)) {
      const card = catalog.get(action.id);
      const row = node("li", "scene-preview-action");
      row.dataset.power = action.on ? "on" : "off";
      row.append(icon(sceneDeviceGlyph(card)), node("span", "", card?.label ?? "Equipo no disponible"),
        node("strong", "", sceneActionSummary(action)));
      preview.append(row);
    }
    if (actions.length > 3) preview.append(node("li", "clock-hint", `+${actions.length - 3} más`));

    const controls = node("div", "scene-preview-controls");
    const run = button("Probar", () => applyScene(scene, message => {
      if (!$("scene-overview").hidden && settingsSection === "scene-settings") sceneMessage.textContent = message;
      else notify(message);
    }));
    run.dataset.sceneRun = scene.id;
    run.setAttribute("aria-label", "Probar escena " + scene.label);
    run.disabled = runningScenes.has(scene.id) || !actions.length;
    const edit = button("Editar", () => editScene(scene), "quiet");
    edit.setAttribute("aria-label", "Editar escena " + scene.label);
    if (scene.id === focusId) focus = edit;
    controls.append(run, edit);
    item.append(heading, preview, controls);
    return item;
  }));
  focus.focus();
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
  $("scene-actions-empty").hidden = sceneDraft.length > 0;
}

function editScene(scene) {
  editingSceneId = scene?.id;
  sceneEditor.hidden = false;
  $("scene-overview").hidden = true;
  $("scene-editor-title").textContent = scene ? "Editar escena" : "Nueva escena";
  setSettingsBack("Volver a Escenas", () => showSceneList("", scene?.id));
  $("scene-name").value = scene?.label ?? "";
  sceneEditor.elements["scene-icon"].value = sceneGlyph(scene);
  $("scene-in-dock").checked = Boolean(scene?.inDock);
  $("scene-by-voice").checked = Boolean(scene?.byVoice);
  updateSceneVoiceExample();
  sceneDraft = (scene?.actions ?? []).map(action => ({ ...action, settings: { ...action.settings } }));
  $("scene-spaces").replaceChildren();
  scenePlacement = cardPlacementInputs($("scene-spaces"), scene?.id);
  const defaultSpace = !scene && scenePlacement.get(activeSpace());
  if (defaultSpace) defaultSpace.checked = true;
  $("scene-delete").hidden = !scene;
  sceneMessage.textContent = "";
  sceneDevice.value = "";
  refreshSceneChoices();
  $("scene-actions").replaceChildren(...sceneDraft.map(sceneActionRow));
  $("scene-editor-title").focus();
}

function sceneActionRow(action) {
  const card = catalog.get(action.id);
  const row = node("fieldset", "scene-action");
  const label = card?.label ?? "Equipo no disponible";
  row.append(node("legend", "", label));
  const heading = node("div", "scene-action-heading");
  const summary = node("span", "scene-action-summary");
  heading.append(icon(sceneDeviceGlyph(card)), summary);
  row.append(heading);
  const tools = node("div", "field-row");
  const power = node("div", "scene-power-options");
  power.setAttribute("role", "group");
  power.setAttribute("aria-label", "Acción de " + label);
  const settings = node("div", "scene-form");
  const powerButtons = [true, false].map(on => {
    const text = on ? "Encender" : "Apagar";
    const control = button(text, () => {
      action.on = on;
      update();
    }, "quiet");
    control.dataset.power = String(on);
    control.setAttribute("aria-label", text + " " + label);
    return control;
  });
  function update() {
    updateText(summary, sceneActionSummary(action));
    for (const control of powerButtons) control.setAttribute("aria-pressed", String(control.dataset.power === String(action.on)));
    settings.hidden = !action.on;
  }
  power.append(...powerButtons);
  tools.append(power, button("Quitar", () => {
    sceneDraft = sceneDraft.filter(item => item !== action);
    row.remove();
    refreshSceneChoices();
    sceneDevice.focus();
  }, "quiet"));
  row.append(tools);
  if (card?.kind === "light") {
    const status = node("output");
    status.setAttribute("role", "status");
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
    settings.append(configure, status);
    settings.addEventListener("input", update);
    settings.addEventListener("change", update);
    row.append(settings);
  }
  update();
  return row;
}

function sceneLightSettings(action, controls) {
  const fields = node("div", "scene-form");
  const prefix = "scene-" + action.id;
  if (controls.brightness) {
    const row = node("div", "scene-brightness");
    const enable = node("input");
    enable.type = "checkbox";
    enable.id = prefix + "-set-brightness";
    enable.checked = Number.isFinite(action.settings.brightness);
    const label = node("label", "option");
    label.append(enable, " Ajustar brillo");
    const control = node("input");
    control.type = "range";
    control.setAttribute("aria-label", "Brillo de la escena");
    control.min = controls.brightness.min;
    control.max = controls.brightness.max;
    control.step = controls.brightness.step;
    control.value = action.settings.brightness ?? controls.brightness.value ?? controls.brightness.max;
    control.disabled = !enable.checked;
    const percent = node("output");
    const render = () => {
      control.disabled = !enable.checked;
      percent.textContent = enable.checked ? control.value + " %" : "Conservar";
    };
    const save = () => {
      if (enable.checked) action.settings.brightness = control.valueAsNumber;
      else delete action.settings.brightness;
      render();
    };
    enable.addEventListener("change", save);
    control.addEventListener("input", save);
    render();
    row.append(label, percent, control);
    fields.append(row);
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

$("scene-icon-options").replaceChildren(...[...sceneGlyphs].map(([glyph, label]) => {
  const item = node("label", "scene-icon-choice");
  const control = node("input");
  control.type = "radio";
  control.name = "scene-icon";
  control.value = glyph;
  control.className = "sr-only";
  item.append(control, icon(glyph), node("span", "", label));
  return item;
}));
$("scene-new").addEventListener("click", () => editScene());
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
  const id = editingSceneId || `scene:${crypto.randomUUID()}`;
  const byVoice = $("scene-by-voice").checked;
  const collator = new Intl.Collator("es", { sensitivity: "base" });
  if (byVoice && sceneItems.some(item => item.id !== id && item.byVoice && collator.compare(item.label, label) === 0)) {
    sceneMessage.textContent = "Otra escena de voz ya usa ese nombre. Elige uno distinto.";
    $("scene-name").focus();
    return;
  }
  const scene = {
    id, label, icon: sceneEditor.elements["scene-icon"].value, inDock: $("scene-in-dock").checked, byVoice,
    actions: sceneDraft.map(action => ({ ...action, settings: action.on ? { ...action.settings } : {} })),
  };
  sceneItems = editingSceneId ? sceneItems.map(item => item.id === id ? scene : item) : [...sceneItems, scene];
  applyCardPlacement(id, scenePlacement);
  catalog.set(id, { ...scene, kind: "scene" });
  persist();
  renderCards();
  renderShortcuts();
  showSceneList("Escena guardada.", id);
});

$("scene-delete").addEventListener("click", () => {
  const scene = sceneItems.find(item => item.id === editingSceneId);
  if (!scene || !confirm(`¿Eliminar la escena «${scene.label}» de Upic?`)) return;
  sceneItems = sceneItems.filter(item => item.id !== scene.id);
  catalog.delete(scene.id);
  for (const space of spaces ?? []) space.cards = space.cards.filter(id => id !== scene.id);
  persist();
  renderCards();
  renderShortcuts();
  showSceneList("Escena eliminada.");
});

async function applyScene(scene, announce = notify) {
  if (runningScenes.has(scene.id)) {
    announce(`La escena «${scene.label}» ya se está aplicando.`);
    return;
  }
  runningScenes.add(scene.id);
  renderCards();
  const setRunning = running => {
    for (const control of $("scene-list").querySelectorAll("[data-scene-run]")) {
      if (control.dataset.sceneRun !== scene.id) continue;
      control.disabled = running;
      updateText(control, running ? "Aplicando…" : "Probar");
    }
  };
  setRunning(true);
  const failures = await Promise.all((scene.actions ?? []).map(async action => {
    const card = catalog.get(action.id);
    if (!card || !sceneDeviceKinds.includes(card.kind)) return "Equipo no disponible";
    if (pending.has(action.id)) return card.label;
    startDeviceUpdate(action.id);
    try {
      const state = await request("/api/power", { id: action.id, on: action.on });
      updateDevicePower(action.id, state.on);
      if (action.on && card.kind === "light") {
        const settings = Object.entries(action.settings ?? {}).sort(([a], [b]) =>
          Number(a === "brightness") - Number(b === "brightness"));
        for (const [setting, value] of settings) {
          const light = await request("/api/light", { id: action.id, setting, value });
          updateDevicePower(action.id, light.on);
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
  setRunning(false);
  renderCards();
  const missing = failures.filter(Boolean);
  if (missing.length) reportDiagnostic("scene-incomplete");
  announce(missing.length ? `«${scene.label}» quedó incompleta. Revisa ${missing.join(", ")}.` : `Escena «${scene.label}» activada.`);
}
