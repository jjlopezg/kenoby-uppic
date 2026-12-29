"use strict";

const $ = id => document.getElementById(id);
const statusText = text => { $("status").textContent = text; };
const origin = "http://127.0.0.1:" + location.port;
const redirect = origin + "/spotify/callback";
const pendingKey = "kenoby-spotify-login";
const clientKey = "kenoby-spotify-client";
const scopes = "streaming user-read-email user-read-private user-modify-playback-state playlist-read-private";
const pageSize = 20;
let session, player, device, refresh, readyTimer;
let offset = 0;
const lifetime = new AbortController();

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

$("redirect").value = redirect;
$("copy").onclick = async () => {
  $("redirect").select();
  try {
    await navigator.clipboard.writeText(redirect);
    statusText("Dirección copiada.");
  } catch {
    statusText("Copia la dirección seleccionada y pégala en Redirect URIs.");
  }
};

$("login").onsubmit = async event => {
  event.preventDefault();
  $("connect").disabled = true;
  try {
    const client = $("client").value.trim();
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const query = new URLSearchParams({
      response_type: "code", client_id: client, redirect_uri: redirect, state,
      scope: scopes, code_challenge_method: "S256", code_challenge: base64url(new Uint8Array(hash)),
      show_dialog: "true",
    });
    sessionStorage.setItem(pendingKey, JSON.stringify({ client, verifier, state, time: Date.now() }));
    location.assign("https://accounts.spotify.com/authorize?" + query);
  } catch {
    $("connect").disabled = false;
    statusText("Permite el almacenamiento de sesión y abre el panel en 127.0.0.1 para conectar.");
  }
};

async function exchange(client, params) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST", body: new URLSearchParams({ client_id: client, ...params }),
    signal: lifetime.signal, redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw new Error("Spotify no autorizó la sesión. Revisa el Client ID y vuelve a conectar.");
  const data = await response.json();
  if (!data.access_token || !data.expires_in) throw new Error("Spotify no devolvió una sesión válida.");
  session = {
    client, access: data.access_token, refresh: data.refresh_token || session?.refresh,
    expires: Date.now() + data.expires_in * 1000,
  };
}

// The SDK and playlist requests may need a new token at the same time.
async function token() {
  if (!session) throw new Error("Vuelve a conectar tu cuenta.");
  if (Date.now() >= session.expires - 60000) {
    if (!session.refresh) throw new Error("La sesión ha caducado. Desconecta y vuelve a entrar.");
    refresh ??= exchange(session.client, { grant_type: "refresh_token", refresh_token: session.refresh })
      .finally(() => { refresh = null; });
    await refresh;
  }
  return session.access;
}

async function api(path, body) {
  const access = await token();
  const response = await fetch("https://api.spotify.com/v1/me/" + path, {
    method: body ? "PUT" : "GET",
    headers: { Authorization: "Bearer " + access, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body), signal: lifetime.signal, redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    const errors = {
      401: "La sesión ha caducado. Desconecta y vuelve a entrar.",
      403: "Comprueba la suscripción Premium, los permisos de la app y el acceso de tu cuenta.",
      404: "Spotify no encuentra el dispositivo o contenido. Vuelve a conectar.",
      429: "Spotify ha limitado las solicitudes. Espera un poco antes de reintentar.",
    };
    throw new Error(errors[response.status] || "Spotify no pudo completar la solicitud.");
  }
  if (!body) return response.json();
}

function report(error) {
  if (lifetime.signal.aborted) return;
  statusText(error instanceof TypeError ? "No se pudo contactar con Spotify. Comprueba la red." : error.message);
}

function showTrack(state) {
  const track = state?.track_window?.current_track;
  const cover = track?.album?.images?.[0]?.url;
  $("cover").hidden = !cover;
  if (cover) $("cover").src = cover;
  else $("cover").removeAttribute("src");
  $("track").href = track?.id ? "https://open.spotify.com/track/" + encodeURIComponent(track.id) : "https://open.spotify.com/";
  $("title").textContent = track?.name || "Kenoby & Uppic";
  $("artist").textContent = track?.artists?.map(a => a.name).join(", ") || "Selecciona música para empezar";
  $("toggle").textContent = state && !state.paused ? "Pausar" : "Reproducir";
  for (const control of document.querySelectorAll("[data-control]")) control.disabled = !device || !track;
}

function setDevice(id) {
  device = id;
  $("gain").disabled = $("play-link").disabled = !device;
  for (const item of $("lists").querySelectorAll("button")) item.disabled = !device;
  if (!id) showTrack(null);
}

async function play(kind, id) {
  if (!device) return statusText("Espera a que Spotify conecte el reproductor.");
  const uri = "spotify:" + kind + ":" + id;
  try {
    await player.activateElement();
    await api("player/play?device_id=" + encodeURIComponent(device),
      kind === "track" ? { uris: [uri] } : { context_uri: uri });
    statusText("");
  } catch (error) { report(error); }
}

async function lists(start) {
  $("back").disabled = $("more").disabled = true;
  try {
    const page = await api("playlists?limit=" + pageSize + "&offset=" + start);
    if (!device) return;
    offset = start;
    const rows = page.items.filter(item => item?.id).map(item => {
      const row = document.createElement("div");
      row.className = "row";
      const choice = document.createElement("button");
      choice.textContent = item.name;
      choice.disabled = !device;
      choice.onclick = () => play("playlist", item.id);
      const link = document.createElement("a");
      link.textContent = "↗";
      link.setAttribute("aria-label", "Abrir " + item.name + " en Spotify");
      link.href = "https://open.spotify.com/playlist/" + encodeURIComponent(item.id);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.append(choice, link);
      return row;
    });
    $("lists").replaceChildren(...(rows.length ? rows : ["No hay listas en esta página."]));
    $("lists").scrollTop = 0;
    $("back").disabled = !offset;
    $("more").disabled = !page.next;
  } catch (error) {
    const retry = document.createElement("button");
    retry.textContent = "Reintentar carga de listas";
    retry.onclick = () => lists(start);
    $("lists").replaceChildren(retry);
    report(error);
  }
}

$("back").onclick = () => lists(Math.max(0, offset - pageSize));
$("more").onclick = () => lists(offset + pageSize);
$("link-form").onsubmit = event => {
  event.preventDefault();
  const match = $("link").value.trim().match(/^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]{22})\/?(?:[?#].*)?$/);
  if (!match) return statusText("Usa un enlace de open.spotify.com a una canción, álbum, lista o artista.");
  play(match[1], match[2]);
};
$("previous").onclick = () => player.previousTrack().catch(report);
$("next").onclick = () => player.nextTrack().catch(report);
$("toggle").onclick = () => player.togglePlay().catch(report);
$("gain").onchange = () => player.setVolume(Number($("gain").value) / 100).catch(report);

function release() {
  clearTimeout(readyTimer);
  lifetime.abort();
  session = null;
  player?.disconnect();
  player = null;
}
$("disconnect").onclick = () => {
  release();
  location.replace("/spotify");
};
window.addEventListener("pagehide", release);
window.addEventListener("pageshow", event => {
  if (event.persisted) location.replace("/spotify");
});

function startPlayer() {
  $("setup").hidden = true;
  $("disconnect").hidden = $("player").hidden = false;
  statusText("Conectando el reproductor de Spotify…");
  function unavailable(text) {
    clearTimeout(readyTimer);
    readyTimer = null;
    setDevice(null);
    statusText(text);
  }
  readyTimer = setTimeout(() => unavailable("Sin respuesta de Spotify. Desconecta y vuelve a entrar."), 20000);
  window.onSpotifyWebPlaybackSDKReady = async () => {
    if (!session) return;
    try {
      player = new Spotify.Player({
        name: "Kenoby & Uppic", volume: 0.5,
        getOAuthToken: callback => token().then(callback).catch(report),
      });
      player.addListener("ready", ({ device_id }) => {
        clearTimeout(readyTimer);
        readyTimer = null;
        setDevice(device_id);
        statusText("Conectado a Spotify. También puedes elegir Kenoby & Uppic desde Spotify Connect.");
        lists(0);
      });
      player.addListener("not_ready", () => unavailable("Spotify Connect sin conexión. Comprueba la red."));
      player.addListener("player_state_changed", showTrack);
      player.addListener("initialization_error", () => unavailable("Este navegador no admite el audio protegido de Spotify. Comprueba Widevine o usa otro navegador."));
      player.addListener("account_error", () => unavailable("Esta cuenta necesita Spotify Premium. Puedes volver al panel y usar el reproductor por enlace."));
      player.addListener("authentication_error", () => unavailable("Spotify ha rechazado la sesión. Desconecta y vuelve a entrar."));
      player.addListener("playback_error", () => statusText("No se pudo reproducir este contenido. Prueba otra selección."));
      player.addListener("autoplay_failed", () => statusText("Pulsa Reproducir para autorizar el audio."));
      if (!await player.connect() && readyTimer) unavailable("Spotify no pudo iniciar el reproductor.");
    } catch {
      unavailable("No se pudo iniciar Spotify. Comprueba el navegador y vuelve a conectar.");
    }
  };
  const sdk = document.createElement("script");
  sdk.src = "https://sdk.scdn.co/spotify-player.js";
  sdk.onerror = () => unavailable("No se pudo cargar el reproductor de Spotify. Revisa la conexión.");
  document.head.append(sdk);
}

async function init() {
  if (location.hostname !== "127.0.0.1") return location.replace(origin + "/spotify");
  const callback = location.pathname === "/spotify/callback";
  const query = new URLSearchParams(location.search);
  if (callback) history.replaceState(null, "", "/spotify");
  try { $("client").value = localStorage.getItem(clientKey) || ""; } catch {}
  if (!callback) return;
  const pending = JSON.parse(sessionStorage.getItem(pendingKey));
  sessionStorage.removeItem(pendingKey);
  if (!pending?.state || pending.state !== query.get("state") || Date.now() - pending.time > 600000) {
    return statusText("Solicitud de conexión no válida o caducada. Vuelve a intentarlo.");
  }
  $("client").value = pending.client;
  if (query.has("error") || !query.get("code")) return statusText("Autorización cancelada.");
  $("connect").disabled = true;
  statusText("Verificando la autorización…");
  try {
    await exchange(pending.client, {
      grant_type: "authorization_code", code: query.get("code"),
      code_verifier: pending.verifier, redirect_uri: redirect,
    });
    try { localStorage.setItem(clientKey, pending.client); } catch {}
    startPlayer();
  } finally { $("connect").disabled = false; }
}

init().catch(report);
