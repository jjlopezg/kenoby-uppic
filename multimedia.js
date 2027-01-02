"use strict";

const multimedia = (() => {
  const sources = new Map([
    ["radio", {
      hint: "https://…/directo.mp3", action: "Escuchar",
      help: "Toca una emisora o añade otra con su enlace de audio.",
    }],
    ["spotify", {
      hint: "https://open.spotify.com/…", action: "Cargar",
      web: "https://open.spotify.com/",
      help: "Usa un enlace para escuchar una muestra o conecta tu cuenta Premium para acceder a tus listas.",
    }],
    ["youtube", {
      hint: "https://youtu.be/…", action: "Cargar",
      web: "https://www.youtube.com/",
      help: "Pega el enlace de un vídeo o una lista. El vídeo se cierra al salir del reproductor.",
    }],
    ["amazon", {
      hint: "https://music.amazon.es/", action: "Abrir Amazon",
      web: "https://music.amazon.es/",
      help: "Deja el enlace vacío para abrir Amazon Music en otra ventana. Inicia sesión directamente en Amazon.",
    }],
    ["local", {
      help: "Elige uno o varios archivos del equipo o de una memoria USB conectada. Se reproducen aquí, sin subirlos al servidor.",
    }],
    ["favorites", {
      help: "Guarda emisoras, vídeos y listas con la estrella de cada fuente. Los favoritos se conservan en este navegador.",
    }],
  ]);
  const label = id => id === "favorites" ? "Favoritos" : shortcutTargets[id][0];
  const symbol = id => icon(id === "favorites" ? "star" : shortcutTargets[id][1]);
  const storageKey = "kenoby-uppic-media-v1";
  const dialog = $("media");
  const audio = $("media-audio");
  const presets = [
    ["Rock FM", "https://rockfm-cope-rrcast.flumotion.com/cope/rockfm-low.mp3"],
    ["LOS40 Classic", "https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_CLASSIC.mp3"],
    ["KISS FM", "https://kissfm.kissfmradio.cires21.com/kissfm.mp3"],
    ["Cadena 100", "https://cadena100-streamers-mp3.flumotion.com/cope/cadena100.mp3"],
  ];
  for (const [name, url] of presets) {
    const station = button(name, () => {
      $("media-name").value = name;
      $("media-url").value = url;
      playAudio(name, url);
    });
    station.dataset.url = url;
    $("radio-presets").append(station);
  }
  const controls = $("media-playing");
  const message = text => { $("media-message").textContent = text; };
  const drafts = new Map();
  let selected, embedded, currentFile, fileURL;
  let queue = [];
  let favorites = [];

  // Build provider URLs from identifiers only. Never accept HTML or arbitrary iframe sources.
  function resolveLink(id, raw) {
    const source = sources.get(id);
    const address = viewerURL(raw.trim() || (id === "amazon" ? source.web : ""));
    if (!address || address.length > 1500) return null;
    const url = new URL(address);
    if (id === "radio") return { url: address };
    if (url.protocol !== "https:" || url.port) return null;
    if (id === "amazon" && url.hostname === "music.amazon.es") return { url: address };
    if (id === "spotify" && url.hostname === "open.spotify.com") {
      const match = url.pathname.match(/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?(playlist|track|album|artist|show|episode)\/([a-zA-Z0-9]{22})\/?$/);
      if (!match) return null;
      const path = match[1] + "/" + match[2];
      return { url: source.web + path, embed: source.web + "embed/" + path };
    }
    if (id === "youtube") {
      let video;
      if (url.hostname === "youtu.be") video = url.pathname.slice(1);
      else if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(url.hostname)) {
        const list = url.searchParams.get("list");
        if (url.pathname === "/playlist" && /^[\w-]{2,100}$/.test(list || "")) {
          return { url: source.web + "playlist?list=" + list,
            embed: "https://www.youtube-nocookie.com/embed?listType=playlist&list=" + list };
        }
        video = url.pathname === "/watch" ? url.searchParams.get("v") :
          url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)\/?$/)?.[1];
      }
      if (/^[\w-]{11}$/.test(video || "")) {
        return { url: source.web + "watch?v=" + video, embed: "https://www.youtube-nocookie.com/embed/" + video };
      }
    }
    return null;
  }

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) favorites = saved.filter(item => item && sources.has(item.id) &&
      typeof item.name === "string" && typeof item.url === "string" && resolveLink(item.id, item.url));
  } catch { /* Storage may be disabled in kiosk mode. */ }

  function storeFavorites(items) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
      favorites = items;
      return true;
    } catch {
      message("Este navegador no permite guardar favoritos.");
      return false;
    }
  }

  function renderFavorites() {
    const rows = favorites.map(item => {
      const play = button("", () => {
        drafts.set(item.id, item);
        select(item.id);
        start();
      }, "media-item");
      const title = node("span", "", item.name);
      title.append(node("small", "", label(item.id)));
      play.append(symbol(item.id), title);
      const remove = button("Quitar", () => {
        if (storeFavorites(favorites.filter(other => other !== item))) renderFavorites();
      });
      remove.setAttribute("aria-label", "Quitar " + item.name);
      const row = node("div", "media-actions");
      row.append(play, remove);
      return row;
    });
    $("media-favorites").replaceChildren(...(rows.length ? rows : [node("p", "", "Aún no hay favoritos.")]));
  }

  function details() {
    const link = resolveLink(selected, $("media-url").value);
    if (!link) {
      message(selected === "radio" ? "Introduce una dirección HTTP o HTTPS de audio sin credenciales." :
        "Comprueba el enlace de " + label(selected) + ". " + sources.get(selected).hint);
      return null;
    }
    const name = $("media-name").value.trim() || (selected === "radio" ? new URL(link.url).hostname :
      label(selected) + (link.url === sources.get(selected).web ? "" : " · " + link.url.slice(-8)));
    return { ...link, name };
  }

  $("media-save").addEventListener("click", () => {
    const item = details();
    if (!item) return;
    const rest = favorites.filter(other => other.id !== selected || other.url !== item.url);
    if (storeFavorites([{ id: selected, name: item.name, url: item.url }, ...rest])) {
      message("Guardado en Favoritos.");
    }
  });

  function unload() {
    $("media-frame").replaceChildren();
    $("media-embed").hidden = true;
    $("media-source").hidden = false;
    embedded = null;
    updateHeader();
    showActivity();
  }

  function updateHeader() {
    const title = embedded ? label(embedded) : "Multimedia";
    const back = embedded ? "Volver a " + title : "Volver al panel";
    $("media-title").textContent = title;
    $("media-return").setAttribute("aria-label", back);
    $("media-return").title = back;
  }

  function select(id) {
    if (selected && !$("media-form").hidden) {
      drafts.set(selected, { name: $("media-name").value, url: $("media-url").value });
    }
    if (embedded) unload();
    selected = id;
    const source = sources.get(id);
    dialog.dataset.source = id;
    for (const tab of $("media-sources").children) tab.setAttribute("aria-pressed", String(tab.dataset.id === id));
    $("media-art").replaceChildren(symbol(id));
    $("media-heading").textContent = label(id);
    $("media-help").textContent = source.help;
    $("media-art").hidden = id === "radio";
    $("radio-presets").hidden = id !== "radio";
    $("spotify-premium").hidden = id !== "spotify";
    $("media-form").hidden = !source.action;
    $("amazon-mode").hidden = id !== "amazon";
    $("media-files").hidden = id !== "local";
    $("media-favorites").hidden = id !== "favorites";
    $("media-url").value = drafts.get(id)?.url ?? "";
    $("media-url").placeholder = source.hint || "";
    $("media-name").value = drafts.get(id)?.name ?? "";
    $("media-start").textContent = source.action || "";
    $("media-web").hidden = !source.web;
    if (source.web) {
      $("media-web").href = source.web;
      $("media-web").textContent = "Abrir " + label(id) + " en la web ↗";
    }
    if (id === "favorites") renderFavorites();
    $("media-body").scrollTop = 0;
    message("");
  }

  function showActivity() {
    const active = Boolean(embedded || !controls.hidden);
    $("open-media").classList.toggle("media-active", active);
    $("open-media").title = embedded ? label(embedded) : active ? $("media-track").textContent : "Multimedia";
  }

  function stopAudio() {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (fileURL) URL.revokeObjectURL(fileURL);
    fileURL = null;
    currentFile = null;
    controls.hidden = true;
    showActivity();
  }

  function playAudio(name, url, index = null) {
    stopAudio();
    currentFile = index;
    if (index !== null) url = fileURL = URL.createObjectURL(queue[index]);
    $("media-track").textContent = name;
    $("media-track").title = name;
    $("media-prev").hidden = $("media-next").hidden = index === null || queue.length < 2;
    controls.hidden = false;
    message("");
    renderQueue();
    showActivity();
    audio.src = url;
    return audio.play().catch(error => {
      if (error.name !== "AbortError" && audio.hasAttribute("src")) {
        message("No se pudo reproducir el audio. Comprueba el formato, la conexión o el enlace directo.");
      }
      return false;
    });
  }

  function playFile(index) {
    playAudio(queue[index].name, null, index);
  }

  function renderQueue() {
    $("media-queue").replaceChildren(...queue.map((file, index) => {
      const row = button(file.name, () => playFile(index), "media-item");
      row.setAttribute("aria-current", String(index === currentFile));
      return row;
    }));
  }

  $("media-choose").addEventListener("click", () => $("media-input").click());
  $("media-input").addEventListener("change", event => {
    const files = Array.from(event.target.files);
    event.target.value = "";
    if (!files.length) return;
    queue = files;
    playFile(0);
  });
  $("media-prev").addEventListener("click", () => playFile((currentFile + queue.length - 1) % queue.length));
  $("media-next").addEventListener("click", () => playFile((currentFile + 1) % queue.length));
  $("media-stop").addEventListener("click", () => { stopAudio(); renderQueue(); message(""); });
  audio.addEventListener("ended", () => {
    if (currentFile !== null && currentFile + 1 < queue.length) playFile(currentFile + 1);
  });
  audio.addEventListener("error", () => {
    if (audio.hasAttribute("src")) message("Audio no disponible. Revisa la emisora o vuelve a elegir el archivo.");
  });
  function highlightStation() {
    for (const station of $("radio-presets").children) {
      const playing = !audio.paused && !audio.error && audio.src === station.dataset.url;
      station.setAttribute("aria-current", String(playing));
    }
  }
  for (const event of ["playing", "pause", "emptied", "error"]) audio.addEventListener(event, highlightStation);

  async function start() {
    const item = details();
    if (!item) return;
    if (selected === "radio") return playAudio(item.name, item.url);
    stopAudio();
    renderQueue();
    message("");
    if (selected === "amazon") {
      const fullscreen = $("amazon-fullscreen").checked;
      try {
        await request("/api/launch", { app: "amazon", url: item.url, fullscreen });
        if (selected === "amazon") message("Se ha solicitado una ventana de Amazon Music.");
      } catch {
        if (selected !== "amazon") return;
        $("media-web").href = item.url;
        message("No se pudo abrir la ventana. Usa el enlace web o configura apps.browser.");
      }
      return;
    }
    embedded = selected;
    const frame = node("iframe");
    frame.title = label(selected);
    frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.src = item.embed;
    $("media-external").href = item.url;
    $("media-frame").replaceChildren(frame);
    $("media-embed").hidden = false;
    $("media-source").hidden = true;
    $("media-body").scrollTop = 0;
    updateHeader();
    showActivity();
  }

  $("media-form").addEventListener("submit", event => { event.preventDefault(); start(); });
  for (const id of sources.keys()) {
    const tab = button(label(id), () => select(id));
    tab.dataset.id = id;
    tab.prepend(symbol(id));
    $("media-sources").append(tab);
  }
  function open(id) {
    setHomeMenu(false);
    if (!selected || (sources.has(id) && selected !== id)) select(sources.has(id) ? id : "radio");
    dialog.showModal();
    $("media-sources").querySelector('[aria-pressed="true"]').scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  $("open-media").addEventListener("click", () => open());
  $("spotify-premium").addEventListener("click", event => {
    if (queue.length && !confirm("Al entrar en Premium se vaciará la cola local. ¿Continuar?")) {
      event.preventDefault();
      return;
    }
    stopAudio();
  });
  if (location.hash === "#spotify") {
    history.replaceState(null, "", "/");
    open("spotify");
  }
  $("media-return").addEventListener("click", () => {
    if (embedded) unload();
    else dialog.close();
  });
  $("media-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (embedded === "youtube") unload();
  });

  // Keep the mixer separate from the audio element. Demo never touches the host's volume.
  const slider = $("volume-slider");
  const mute = $("volume-mute");
  const volumeButtons = document.querySelectorAll(".volume-open");
  let system = false;
  function paintVolume(level, muted) {
    slider.value = level;
    $("volume-level").textContent = level + " %";
    mute.setAttribute("aria-pressed", String(muted));
    mute.textContent = muted ? "Quitar silencio" : "Silenciar";
    for (const control of volumeButtons) {
      control.querySelector(".icon use").setAttribute("href", muted ? "#icon-volume-muted" : "#icon-volume");
      control.title = muted ? "Altavoz silenciado" : `Volumen al ${level} %`;
    }
    $("volume-indicator").dataset.state = muted || level === 0 ? "off" : "normal";
  }
  async function volume(change) {
    slider.disabled = mute.disabled = true;
    try {
      if (!change || system) {
        const result = await request("/api/volume", change);
        system = result.system;
        if (system) {
          $("volume-mode").textContent = "Salida general de la Raspberry Pi";
          paintVolume(result.level, result.muted);
          return result;
        }
      }
      $("volume-mode").textContent = "Solo radio y archivos locales. Para las demás fuentes usa su reproductor.";
      if (change?.level !== undefined) audio.volume = change.level / 100;
      if (change?.muted !== undefined) audio.muted = change.muted;
      paintVolume(Math.round(audio.volume * 100), audio.muted);
      return { system: false, level: Math.round(audio.volume * 100), muted: audio.muted };
    } catch {
      $("volume-mode").textContent = "No se pudo consultar o ajustar el volumen. Vuelve a abrir el control.";
    } finally {
      slider.disabled = mute.disabled = false;
    }
  }
  slider.addEventListener("input", () => { $("volume-level").textContent = slider.value + " %"; });
  slider.addEventListener("change", () => volume({ level: Number(slider.value) }));
  mute.addEventListener("click", () => volume({ muted: mute.getAttribute("aria-pressed") !== "true" }));
  audio.addEventListener("volumechange", () => {
    if (!system) paintVolume(Math.round(audio.volume * 100), audio.muted);
  });
  for (const control of volumeButtons) {
    control.addEventListener("click", () => { $("volume").showModal(); volume(); });
  }
  async function voiceVolume({ operation, level }) {
    let state = await volume();
    if (!state) return "No se pudo consultar el volumen.";
    if (operation === "mute" || operation === "unmute") {
      state = await volume({ muted: operation === "mute" });
    } else if (["up", "down", "set"].includes(operation)) {
      const desired = operation === "set" ? level : state.level + (operation === "up" ? level : -level);
      state = await volume({ level: Math.min(100, Math.max(0, desired)) });
    }
    if (!state) return "No se pudo cambiar el volumen.";
    const scope = state.system ? "Volumen general" : "Volumen de radio y archivos";
    return scope + (state.muted ? " silenciado." : " al " + state.level + " %.");
  }

  // Keep the microphone available for "para la radio" even if a stream stalls.
  async function radioStatus(playback, success) {
    let timer;
    try {
      const waiting = new Promise(resolve => {
        timer = setTimeout(() => resolve("La emisora sigue conectando."), 8000);
      });
      return await Promise.race([waiting, playback.then(started =>
        started === false ? "No se pudo iniciar la emisora." : success)]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function voiceRadio({ operation, target }) {
    const active = !controls.hidden && currentFile === null;
    if (["pause", "resume", "stop"].includes(operation)) {
      if (!active) return "No hay una emisora activa.";
      if (operation === "stop") {
        stopAudio();
        return "Radio apagada.";
      }
      if (operation === "pause") {
        audio.pause();
        return "Radio en pausa.";
      }
      return radioStatus(audio.play(), "Radio reanudada.");
    }
    const stations = new Map(presets.map(([name, url]) => [url, [name]]));
    for (const { id, url, name } of favorites) {
      if (id === "radio") stations.set(url, [...(stations.get(url) || []), name]);
    }
    const urls = [...stations.keys()];
    let url;
    if (operation === "play") {
      const key = name => name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "")
        .replace("loscuarenta", "los40").replace("cadenacien", "cadena100");
      const matches = urls.filter(link => stations.get(link).some(name => key(name) === key(target)));
      if (matches.length !== 1) return "Indica el nombre de una emisora preconfigurada o favorita.";
      url = matches[0];
    } else if (operation === "next" || operation === "previous") {
      const index = active ? urls.indexOf(audio.src) : -1;
      const next = operation === "next";
      url = urls[index < 0 ? (next ? 0 : urls.length - 1) : (index + (next ? 1 : -1) + urls.length) % urls.length];
    } else return "No he entendido la orden de radio.";
    select("radio");
    const [name] = stations.get(url);
    $("media-name").value = name;
    $("media-url").value = url;
    return radioStatus(playAudio(name, url), "Sonando " + name + ".");
  }
  return { open, hasSource: id => sources.has(id), webAddress: id => sources.get(id)?.web, voiceRadio, voiceVolume };
})();
