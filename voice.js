"use strict";

(() => {
  const key = "kenoby-uppic-voice-v1";
  const media = navigator.mediaDevices;
  const checkbox = $("voice-enabled");
  const selector = $("voice-device");
  let settings = { enabled: false, device: "" };
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem(key)) }; } catch {}
  let session;
  let attempt = 0;
  let connecting = false;
  checkbox.checked = Boolean(settings.enabled);

  function remember() {
    try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
  }

  function status(state, detail) {
    const indicator = $("voice-indicator");
    const name = "Hablar con ChatGPT: " + detail;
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
    if (previous) {
      clearInterval(previous.timer);
      previous.abort.abort();
      if (previous.recorder?.state === "recording") previous.recorder.stop();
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
      const response = await fetch("/api/voice", { method: "POST", body: clip, signal: current.abort.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await applyCommand(current, result);
    } catch (error) {
      if (session === current) {
        stop(error.message || "no se pudo procesar la voz");
        notify("Voz en pausa. Actívala de nuevo desde Ajustes.");
      }
    } finally {
      clearTimeout(timeout);
      current.processing = false;
      if (session === current) status(current.track.muted ? "off" : "on",
        current.track.muted ? "micrófono silenciado" : "micrófono activo");
    }
  }

  function listen(current) {
    const { analyser, samples } = current;
    if (current.processing || current.speaking || current.track.muted || current.context.state !== "running" ||
        $("alarm-alert").open) {
      if (current.recorder?.state === "recording") {
        current.lastSpeech = current.started;
        current.recorder.stop();
      }
      return;
    }
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const speaking = Math.sqrt(energy / samples.length) > 0.018;
    const now = performance.now();
    if (speaking) current.lastSpeech = now;
    if (speaking && !current.recorder) {
      const recorder = new MediaRecorder(current.stream, { mimeType: current.mime, audioBitsPerSecond: 32000 });
      const chunks = [];
      current.recorder = recorder;
      current.started = now;
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        current.recorder = undefined;
        if (current.lastSpeech - current.started >= 180) {
          sendClip(current, new Blob(chunks, { type: recorder.mimeType }));
        }
      };
      recorder.onerror = () => stop("error de grabación");
      recorder.start();
    }
    if (current.recorder?.state === "recording" &&
        (now - current.lastSpeech >= 750 || now - current.started >= 8000)) current.recorder.stop();
  }

  async function start() {
    if (!settings.enabled || session || connecting || !media?.getUserMedia) return;
    connecting = true;
    const token = ++attempt;
    let stream;
    let context;
    try {
      const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]
        .find(type => window.MediaRecorder?.isTypeSupported(type));
      if (!mime || !window.AudioContext) throw new Error("el navegador no admite captura de voz");
      const server = await request("/api/voice");
      if (!server.available) throw new Error("falta OPENAI_API_KEY en el panel");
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
        throw new Error("selecciona el micrófono USB en Ajustes");
      }
      settings.device = chosen.deviceId;
      remember();
      selector.value = settings.device;
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const current = { stream, track, context, analyser, mime, abort: new AbortController(),
        samples: new Float32Array(analyser.fftSize) };
      session = current;
      current.timer = setInterval(() => listen(current), 30);
      function refreshStatus() {
        if (session !== current) return;
        const active = !track.muted && context.state === "running";
        status(active ? "on" : "off", active ? "micrófono activo" :
          track.muted ? "micrófono silenciado" : "toca el panel para habilitar el micrófono");
      }
      track.addEventListener("ended", () => { if (session === current) stop("micrófono desconectado"); });
      track.addEventListener("mute", () => {
        if (current.recorder?.state === "recording") {
          current.lastSpeech = current.started;
          current.recorder.stop();
        }
        refreshStatus();
      });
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
  window.addEventListener("pageshow", start);
  if (media) listMicrophones().catch(() => {});
  else status("off", "el navegador no ofrece acceso al micrófono");
  start();
})();
