"use strict";

(() => {
  const key = "kenoby-uppic-voice-v2";
  const media = navigator.mediaDevices;
  const checkbox = $("voice-enabled");
  const selector = $("voice-device");
  const train = $("voice-train");
  const test = $("voice-test");
  const forget = $("voice-forget");
  let settings = { enabled: false, device: "", templates: [] };
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem(key)) }; } catch {}
  if (!Upic.valid(settings.templates)) {
    settings.templates = [];
    settings.enabled = false;
  }
  let session;
  let attempt = 0;
  let connecting = false;
  checkbox.checked = Boolean(settings.enabled);

  function remember() {
    try { localStorage.setItem(key, JSON.stringify(settings)); }
    catch { notify("El navegador no ha podido guardar los ajustes de voz."); }
  }

  function buttons(mode) {
    train.textContent = mode === "train" ? "Cancelar" : "Calibrar Upic";
    test.textContent = mode === "test" ? "Terminar prueba" : "Probar";
    const calibrated = settings.templates.length === 3;
    checkbox.disabled = !calibrated || Boolean(mode);
    test.disabled = !calibrated || mode === "train";
    train.disabled = mode === "test";
    forget.disabled = !calibrated || Boolean(mode);
  }

  function status(state, detail) {
    const indicator = $("voice-indicator");
    const name = "Upic: " + detail;
    indicator.querySelector("span").textContent = state === "armed" ? "Habla" : "Voz";
    indicator.dataset.state = state;
    indicator.title = name;
    indicator.setAttribute("aria-label", name);
    $("voice-message").textContent = detail;
  }

  async function listMicrophones() {
    const microphones = (await media.enumerateDevices()).filter(device =>
      device.kind === "audioinput" && device.deviceId && !["default", "communications"].includes(device.deviceId));
    const options = microphones.map((device, index) =>
      new Option(device.label || "Micrófono " + (index + 1), device.deviceId));
    if (settings.device && !microphones.some(device => device.deviceId === settings.device)) {
      options.push(new Option("Micrófono seleccionado (desconectado)", settings.device));
    }
    selector.replaceChildren(new Option("Seleccionar micrófono", ""), ...options);
    selector.value = settings.device;
    return microphones;
  }

  function stop(detail) {
    attempt++;
    connecting = false;
    const previous = session;
    session = undefined;
    buttons();
    if (previous) {
      previous.capture.port.onmessage = null;
      previous.capture.disconnect();
      previous.abort.abort();
      for (const track of previous.stream.getTracks()) track.stop();
      previous.context.close().catch(() => {});
      if (previous.speaking) window.speechSynthesis?.cancel();
    }
    status("off", detail);
  }

  function speak(current, message) {
    if (session !== current) return;
    notify(message);
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    current.speaking = true;
    const speech = new SpeechSynthesisUtterance(message);
    speech.lang = "es-ES";
    speech.onend = speech.onerror = () => { current.speaking = false; };
    window.speechSynthesis.speak(speech);
  }

  async function applyCommand(current, result) {
    if (session !== current || current.track.muted || current.track.readyState !== "live") return;
    const { action } = result;
    if (action === "power") {
      const card = catalog.get(result.id);
      if (!card || !["light", "plug"].includes(card.kind) || typeof result.on !== "boolean") {
        return speak(current, "El dispositivo no está disponible.");
      }
      const changed = await request("/api/power", { id: result.id, on: result.on });
      catalog.set(result.id, { ...card, on: changed.on, status: "" });
      renderCards();
      speak(current, card.label + (changed.on ? ": encendido." : ": apagado."));
    } else if (action === "alarm" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(result.time)) {
      saveClockAlarm(result.time, result.label ?? "", result.repeat === true);
      activateAlarmAudio();
      speak(current, "Alarma " + (result.repeat ? "diaria " : "") + "guardada a las " + result.time + ".");
    } else if (action === "radio") {
      speak(current, await multimedia.voiceRadio(result));
    } else if (action === "volume") {
      speak(current, await multimedia.voiceVolume(result));
    } else if (action === "calendar") {
      speak(current, voiceCalendar(result));
    } else if (action === "sensor" || action === "clarify") {
      speak(current, result.message);
    }
  }

  async function sendClip(current, clip) {
    if (session !== current || current.track.muted || !checkbox.checked || !clip.size) return;
    current.processing = true;
    status("busy", "procesando la orden");
    const timeout = setTimeout(() => current.abort.abort(), 44000);
    try {
      const response = await fetch("/api/voice/command", { method: "POST", body: clip, signal: current.abort.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      clearTimeout(timeout);
      try { await applyCommand(current, result); }
      catch { speak(current, "No se pudo completar esa acción."); }
    } catch (error) {
      if (session === current) {
        stop(error.message || "no se pudo procesar la voz");
        notify("Voz en pausa. Actívala de nuevo desde Ajustes.");
      }
    } finally {
      clearTimeout(timeout);
      current.processing = false;
      if (session === current) status(current.track.muted ? "off" : "on",
        current.track.muted ? "micrófono silenciado" : "Esperando «Upic»");
    }
  }

  function listen(current, { samples, time }) {
    if (session !== current) return;
    const { detector, track, context, mode } = current;
    if (current.processing || current.speaking || track.muted || track.readyState !== "live" ||
        context.state !== "running" || context.currentTime - time > 0.5 || $("alarm-alert").open) {
      if (detector.remaining) status("on", "Activación cancelada.");
      detector.reset();
      return;
    }
    const event = detector.push(samples);
    if (!event) return;
    if (mode === "train") {
      const sample = event.sample;
      if (!sample || current.enrolled.some(ref => Upic.distance(sample, ref) > 0.33)) {
        return status("busy", "Muestra distinta o demasiado larga. Repite solo «Upic».");
      }
      current.enrolled.push(sample);
      if (current.enrolled.length < 3) {
        return status("busy", "Muestra " + current.enrolled.length + " de 3. Repite «Upic».");
      }
      settings.templates = current.enrolled;
      remember();
      stop("Patrón guardado. Pulsa Probar o activa las órdenes.");
      return;
    }
    if (mode === "test") {
      detector.reset();
      return status("on", event.type === "wake" ? "¡Upic reconocido! Prueba local." : "No coincide. Prueba otra vez.");
    }
    if (event.type === "wake") {
      status("armed", "Te escucho. Di una orden.");
      notify("Te escucho");
    } else if (event.type === "timeout") {
      status("on", "Esperando «Upic»");
    } else if (event.type === "command") {
      sendClip(current, Upic.wav(event.speech));
    }
  }

  async function start(mode = "") {
    if ((!mode && !settings.enabled) || session || connecting) return;
    if (!media?.getUserMedia || !window.AudioWorkletNode) {
      return status("off", "Abre el panel en 127.0.0.1 con un navegador compatible con AudioWorklet.");
    }
    connecting = true;
    const token = ++attempt;
    buttons(mode);
    status("busy", "Preparando el micrófono…");
    let stream;
    let context;
    try {
      if (!mode) {
        const server = await request("/api/voice");
        if (!server.available) {
          settings.enabled = checkbox.checked = false;
          remember();
          throw new Error("Falta OPENAI_API_KEY. Puedes calibrar y probar Upic sin conexión.");
        }
      }
      if (token !== attempt) return;
      const audio = { echoCancellation: true, noiseSuppression: true };
      if (settings.device) audio.deviceId = { exact: settings.device };
      stream = await media.getUserMedia({ audio });
      if (token !== attempt) return;
      const track = stream.getAudioTracks()[0];
      const inputs = await listMicrophones();
      if (token !== attempt) return;
      const id = track.getSettings().deviceId;
      const chosen = inputs.find(device => device.deviceId === id) ??
        inputs.find(device => device.label === track.label);
      if (!chosen || (settings.device && chosen.deviceId !== settings.device)) {
        throw new Error("Selecciona el micrófono USB en Ajustes.");
      }
      settings.device = chosen.deviceId;
      remember();
      selector.value = settings.device;
      context = new AudioContext({ sampleRate: 16000 });
      await context.audioWorklet.addModule("/voice-worklet.js");
      if (token !== attempt) return;
      const capture = new AudioWorkletNode(context, "upic-capture", { channelCount: 1, channelCountMode: "explicit" });
      const detector = new Upic.Detector(mode === "train" ? [] : settings.templates);
      const current = { stream, track, context, capture, detector, mode,
        enrolled: [], abort: new AbortController() };
      session = current;
      capture.port.onmessage = event => listen(current, event.data);
      capture.onprocessorerror = () => { if (session === current) stop("Error de captura."); };
      context.createMediaStreamSource(stream).connect(capture).connect(context.destination);
      function refreshStatus() {
        if (session !== current) return;
        detector.reset();
        const active = !track.muted && context.state === "running";
        const prompt = mode === "train" ? "Di solo «Upic» y haz una pausa. Necesito tres muestras." :
          mode === "test" ? "Prueba local. Di «Upic»." : "Esperando «Upic»";
        status(active ? "on" : "off", active ? prompt :
          track.muted ? "micrófono silenciado" : "toca el panel para habilitar el micrófono");
      }
      track.addEventListener("ended", () => { if (session === current) stop("micrófono desconectado"); });
      track.addEventListener("mute", refreshStatus);
      track.addEventListener("unmute", refreshStatus);
      context.addEventListener("statechange", refreshStatus);
      context.resume().catch(() => {});
      refreshStatus();
    } catch (error) {
      if (token === attempt) {
        const detail = error.name === "NotAllowedError" ? "permiso de micrófono denegado" :
          ["NotFoundError", "OverconstrainedError"].includes(error.name) ? "micrófono desconectado" : error.message;
        stop(detail || "micrófono no disponible");
      }
    } finally {
      if (token === attempt) connecting = false;
      if (session?.stream !== stream) stream?.getTracks().forEach(track => track.stop());
      if (context && session?.context !== context && context.state !== "closed") context.close().catch(() => {});
    }
  }

  // Training and testing are isolated from the command workflow, even without an API key.
  function localMode(mode) {
    const cancel = session?.mode === mode || connecting;
    stop("Escucha desactivada.");
    settings.enabled = checkbox.checked = false;
    remember();
    if (!cancel) start(mode);
  }
  train.onclick = () => localMode("train");
  test.onclick = () => localMode("test");
  forget.onclick = () => {
    settings.enabled = checkbox.checked = false;
    settings.templates = [];
    remember();
    stop("Patrón borrado. Vuelve a calibrar Upic.");
  };
  function stopLocalMode() {
    if (!settings.enabled && (session || connecting)) stop("Escucha desactivada.");
  }
  $("settings").addEventListener("close", stopLocalMode);
  $("settings-menu").addEventListener("click", () => {
    if ($("voice-settings").hidden) stopLocalMode();
  });
  buttons();
  status("off", settings.templates.length ? "Escucha desactivada." : "Pulsa Calibrar Upic para empezar.");

  checkbox.addEventListener("change", () => {
    settings.enabled = checkbox.checked;
    remember();
    if (settings.enabled) start();
    else stop("apagado");
  });
  selector.addEventListener("change", () => {
    if (!selector.value) return;
    settings.device = selector.value;
    remember();
    stop("micrófono cambiado");
    if (settings.enabled) start();
  });
  media?.addEventListener("devicechange", async () => {
    try {
      const inputs = await listMicrophones();
      if (settings.device && !inputs.some(device => device.deviceId === settings.device)) {
        stop("micrófono desconectado");
      } else if (settings.enabled && settings.device) {
        start();
      }
    } catch {}
  });
  for (const event of ["pointerup", "keydown"]) {
    document.addEventListener(event, () => {
      if (session?.context.state === "suspended") session.context.resume().catch(() => {});
    });
  }
  window.addEventListener("pagehide", () => stop("apagado"));
  window.addEventListener("pageshow", () => start());
  if (media) listMicrophones().catch(() => {});
  else status("off", "el navegador no ofrece acceso al micrófono");
  start();
})();
