"use strict";

const grid = document.getElementById("monitor-cameras");
const status = document.getElementById("monitor-status");
const refreshButton = document.getElementById("monitor-refresh");
const screenButton = document.getElementById("monitor-screen");
const fullscreenButton = document.getElementById("monitor-fullscreen");
const cards = new Map();
const monitorKey = "upic-camera-monitor-enabled";

function monitorEnabled() {
  try { return localStorage.getItem(monitorKey) === "true"; }
  catch { return false; }
}

function cameraCard(camera, demo) {
  const card = document.createElement("article");
  const title = document.createElement("h2");
  title.textContent = camera.label;
  const view = document.createElement("div");
  view.className = "monitor-view";
  const action = document.createElement("button");
  action.type = "button";
  action.textContent = "Iniciar directo";
  let url;
  try {
    const candidate = new URL(camera.viewer);
    if (["http:", "https:"].includes(candidate.protocol) && !candidate.username && !candidate.password) url = candidate;
  } catch {}
  if (!demo && !url) {
    action.disabled = true;
    view.textContent = "Configura esta cámara en Upic.";
  }
  const stop = () => {
    if (!card.hasAttribute("data-playing")) return;
    view.replaceChildren();
    card.removeAttribute("data-playing");
    action.textContent = "Iniciar directo";
  };
  action.onclick = () => {
    if (card.hasAttribute("data-playing")) {
      stop();
      return;
    }
    if (demo) {
      view.textContent = "Directo simulado · Modo Demo";
    } else {
      const frame = document.createElement("iframe");
      frame.title = camera.label;
      frame.referrerPolicy = "no-referrer";
      frame.allow = "autoplay";
      frame.src = url.href;
      view.replaceChildren(frame);
    }
    card.setAttribute("data-playing", "");
    action.textContent = "Detener directo";
  };
  card.append(title, view, action);
  return { card, stop, signature: JSON.stringify([camera.label, camera.viewer, demo]) };
}

async function loadCameras() {
  if (!monitorEnabled()) return deactivate();
  refreshButton.disabled = true;
  try {
    const response = await fetch("/api/cameras");
    if (!response.ok) throw new Error();
    const { cameras, demo } = await response.json();
    if (!monitorEnabled()) return deactivate();
    const next = new Map(cameras.map(camera => [camera.id, camera]));
    try {
      const saved = JSON.parse(localStorage.getItem("kenoby-uppic-layout-v1"));
      for (const camera of saved?.cameras ?? []) next.set(camera.id, camera);
    } catch {}
    for (const [id, entry] of cards) {
      if (!next.has(id)) {
        entry.card.remove();
        cards.delete(id);
      }
    }
    for (const [id, camera] of next) {
      const existing = cards.get(id);
      if (existing?.signature === JSON.stringify([camera.label, camera.viewer, demo])) continue;
      const entry = cameraCard(camera, demo);
      if (existing) existing.card.replaceWith(entry.card);
      else grid.append(entry.card);
      cards.set(id, entry);
    }
    status.textContent = cards.size ? "" : "Añade una cámara en Ajustes → Dispositivos.";
  } catch {
    status.textContent = "No se pudo cargar la lista de cámaras.";
  } finally {
    refreshButton.disabled = !monitorEnabled();
  }
}

function deactivate() {
  for (const entry of cards.values()) entry.stop();
  cards.clear();
  grid.replaceChildren();
  refreshButton.disabled = screenButton.disabled = fullscreenButton.disabled = true;
  status.textContent = "Activa el monitor en Ajustes → Dispositivos.";
}

window.addEventListener("storage", event => {
  if (event.key !== monitorKey) return;
  if (monitorEnabled()) {
    screenButton.disabled = fullscreenButton.disabled = false;
    loadCameras();
  } else {
    deactivate();
  }
});

refreshButton.onclick = loadCameras;
fullscreenButton.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    status.textContent = "No se pudo abrir la pantalla completa.";
  }
};
document.addEventListener("fullscreenchange", () => {
  fullscreenButton.textContent = document.fullscreenElement ? "Salir de pantalla completa" : "Pantalla completa";
});
screenButton.onclick = async () => {
  try {
    const { screens, currentScreen } = await window.getScreenDetails();
    const screen = screens.find(item => !item.isPrimary) ?? screens.find(item => item !== currentScreen);
    if (screen) {
      if (document.fullscreenElement) await document.exitFullscreen();
      window.moveTo(screen.availLeft, screen.availTop);
      window.resizeTo(screen.availWidth, screen.availHeight);
      status.textContent = "";
      return;
    }
  } catch {}
  status.textContent = "Mueve esta ventana al otro monitor y pulsa Pantalla completa.";
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) for (const entry of cards.values()) entry.stop();
});
loadCameras();
