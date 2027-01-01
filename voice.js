"use strict";

(() => {
  const key = "kenoby-uppic-voice-v2";
  const media = navigator.mediaDevices;
  const checkbox = $("voice-enabled");
  const selector = $("voice-device");
  const word = $("voice-word");
  const train = $("voice-start-training");
  const cancelTraining = $("voice-cancel-training");
  const test = $("voice-test");
  const forget = $("voice-forget");
  const assistant = $("voice-assistant");
  const prepare = $("voice-prepare");
  const validWord = /^(?=.{2,24}$)\p{L}[\p{L}\p{M}]*(?: \p{L}[\p{L}\p{M}]*)?$/u;
  let settings = { enabled: false, device: "", templates: [], word: "Hola Upic", assistant: "local" };
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem(key)) }; } catch {}
  if (!Upic.valid(settings.templates)) {
    settings.templates = [];
    settings.enabled = false;
  }
  if (!validWord.test(settings.word)) settings.word = "Hola Upic";
  if (!["local", "openai", "claude"].includes(settings.assistant)) settings.assistant = "local";
  let session;
  let attempt = 0;
  let connecting = false;
  let retryTimer;
  let microphoneRetries = 0;
  let activeMode = "";
  let engineAvailable;
  let preparing = false;
  checkbox.checked = Boolean(settings.enabled);
  word.value = settings.word;
  assistant.value = settings.assistant;

  function remember() {
    try { localStorage.setItem(key, JSON.stringify(settings)); }
    catch { notify("El navegador no ha podido guardar los ajustes de voz."); }
  }

  function buttons(mode) {
    activeMode = mode;
    cancelTraining.hidden = mode !== "train";
    train.hidden = mode === "train";
    train.disabled = Boolean(mode);
    $("voice-enabled-label").textContent = settings.templates.length ?
      "Activar órdenes con «" + settings.word + "»" : "Activar órdenes de voz";
    test.textContent = mode === "test" ? "Terminar prueba" : "Probar frase";
    const calibrated = settings.templates.length === 3;
    checkbox.disabled = Boolean(mode) || (!checkbox.checked && (!calibrated || engineAvailable !== true));
    $("voice-orders-help").textContent = !calibrated ? "Calibra la frase para habilitar las órdenes." :
      engineAvailable === false ? "Prepara Vosk y Piper para habilitar las órdenes." :
        engineAvailable === undefined ? "Comprobando el motor local…" : "";
    test.disabled = !calibrated || mode === "train";
    word.disabled = Boolean(mode);
    selector.disabled = Boolean(mode);
    forget.disabled = !calibrated || Boolean(mode);
  }

  function status(state, detail) {
    const indicator = $("voice-indicator");
    const name = "Voz: " + detail;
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
    selector.replaceChildren(new Option("Micrófono predeterminado", ""), ...options);
    selector.value = settings.device;
    return microphones;
  }

  function stop(detail) {
    clearTimeout(retryTimer);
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
      previous.speech?.stop();
      previous.context.close().catch(() => {});
    }
    status("off", detail);
  }

  async function speak(current, message) {
    if (session !== current) return;
    notify(message);
    current.speaking = true;
    try {
      const response = await panelFetch("/api/voice/speech", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: current.abort.signal, body: JSON.stringify({ text: message.slice(0, 200) }),
      });
      if (!response.ok) throw new Error("Piper no pudo leer la respuesta.");
      const audio = await current.context.decodeAudioData(await response.arrayBuffer());
      if (session !== current || current.track.muted || current.track.readyState !== "live") {
        current.speaking = false;
        return;
      }
      const speech = current.context.createBufferSource();
      current.speech = speech;
      speech.buffer = audio;
      speech.connect(current.context.destination);
      speech.onended = () => {
        speech.disconnect();
        current.speech = undefined;
        current.speaking = false;
      };
      speech.start();
    } catch {
      current.speaking = false;
    }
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
    } else if (action === "scene") {
      const scene = sceneItems.find(item => item.byVoice && item.id === result.id);
      if (!scene) return speak(current, "La escena ya no está disponible por voz.");
      await applyScene(scene, message => speak(current, message));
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
      const scenes = sceneVoiceHeader();
      const headers = { "X-Upic-Voice-Assistant": current.assistant };
      if (scenes) headers["X-Upic-Voice-Scenes"] = scenes;
      const response = await panelFetch("/api/voice/command", {
        method: "POST", body: clip, signal: current.abort.signal, headers,
      });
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
        current.track.muted ? "micrófono silenciado" : "Esperando «" + current.word + "»");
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
        return status("busy", "Muestra distinta o demasiado larga. Repite solo «" + current.word + "».");
      }
      current.enrolled.push(sample);
      if (current.enrolled.length < 3) {
        return status("busy", "Muestra " + current.enrolled.length + " de 3. Repite «" + current.word + "».");
      }
      settings.templates = current.enrolled;
      settings.word = current.word;
      remember();
      stop("Patrón guardado. Pulsa Probar o activa las órdenes.");
      return;
    }
    if (mode === "test") {
      detector.reset();
      return status("on", event.type === "wake" ? "¡«" + current.word + "» reconocido! Prueba local." :
        "No coincide. Prueba otra vez.");
    }
    if (event.type === "wake") {
      status("armed", "Te escucho. Di una orden.");
      notify("Te escucho");
    } else if (event.type === "timeout") {
      status("on", "Esperando «" + current.word + "»");
    } else if (event.type === "command") {
      sendClip(current, Upic.wav(event.speech));
    }
  }

  async function start(mode = "", chosenWord = settings.word) {
    if ((!mode && !settings.enabled) || session || connecting) return;
    if (!media?.getUserMedia || !window.AudioWorkletNode) {
      return status("off", "Abre el panel en 127.0.0.1 con un navegador compatible con AudioWorklet.");
    }
    clearTimeout(retryTimer);
    connecting = true;
    const token = ++attempt;
    buttons(mode);
    status("busy", "Preparando el micrófono…");
    let stream;
    let context;
    try {
      if (!mode) {
        const server = await request("/api/voice?assistant=" + settings.assistant);
        if (!server.available) {
          settings.enabled = checkbox.checked = false;
          remember();
          throw new Error("Prepara Vosk y Piper en este menú. Puedes calibrar la frase antes.");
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
        throw new Error("Selecciona un micrófono disponible y vuelve a intentarlo.");
      }
      microphoneRetries = 0;
      settings.device = chosen.deviceId;
      remember();
      selector.value = settings.device;
      context = new AudioContext({ sampleRate: 16000 });
      await context.audioWorklet.addModule("/voice-worklet.js");
      if (token !== attempt) return;
      const capture = new AudioWorkletNode(context, "upic-capture", { channelCount: 1, channelCountMode: "explicit" });
      const detector = new Upic.Detector(mode === "train" ? [] : settings.templates);
      const current = { stream, track, context, capture, detector, mode, word: chosenWord,
        assistant: settings.assistant, enrolled: [], abort: new AbortController() };
      session = current;
      capture.port.onmessage = event => listen(current, event.data);
      capture.onprocessorerror = () => { if (session === current) stop("Error de captura."); };
      context.createMediaStreamSource(stream).connect(capture).connect(context.destination);
      function refreshStatus() {
        if (session !== current) return;
        detector.reset();
        const active = !track.muted && context.state === "running";
        const prompt = mode === "train" ? "Di solo «" + chosenWord + "» y haz una pausa. Necesito tres muestras." :
          mode === "test" ? "Prueba local. Di «" + chosenWord + "»." : "Esperando «" + chosenWord + "»";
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
        reportDiagnostic(error.name === "NotAllowedError" ? "microphone-denied" : "microphone-unavailable");
        const detail = error.name === "NotAllowedError" ? "El navegador no ha permitido el micrófono. Revisa el permiso del sitio y vuelve a calibrar." :
          ["NotFoundError", "OverconstrainedError"].includes(error.name) ? "micrófono desconectado" : error.message;
        stop(detail || "micrófono no disponible");
        if (!mode && settings.enabled && microphoneRetries < 5 &&
            ["NotFoundError", "OverconstrainedError", "NotReadableError", "AbortError"].includes(error.name)) {
          microphoneRetries++;
          retryTimer = setTimeout(() => start(), 3000);
        }
      }
    } finally {
      if (token === attempt) connecting = false;
      if (session?.stream !== stream) stream?.getTracks().forEach(track => track.stop());
      if (context && session?.context !== context && context.state !== "closed") context.close().catch(() => {});
    }
  }

  // Training and testing use only the browser's local activation detector.
  function localMode(mode, chosenWord) {
    const cancel = session?.mode === mode || connecting;
    stop("Escucha desactivada.");
    settings.enabled = checkbox.checked = false;
    remember();
    if (!cancel) start(mode, chosenWord);
  }
  $("voice-word-form").addEventListener("submit", event => {
    event.preventDefault();
    const chosen = word.value.trim().normalize("NFC");
    if (!validWord.test(chosen)) {
      $("voice-message").textContent = "Escribe una o dos palabras de hasta 24 caracteres.";
      return;
    }
    word.value = chosen;
    localMode("train", chosen);
  });
  cancelTraining.onclick = () => stop("Calibración cancelada.");
  test.onclick = () => localMode("test");
  forget.onclick = () => {
    settings.enabled = checkbox.checked = false;
    settings.templates = [];
    remember();
    stop("Patrón borrado. Escribe una frase y pulsa Intro.");
  };
  function stopLocalMode() {
    if (!settings.enabled && (session || connecting)) stop("Escucha desactivada.");
  }
  $("settings").addEventListener("close", () => {
    $("voice-key-form").reset();
    stopLocalMode();
  });
  $("settings").addEventListener("settingssectionchange", event => {
    if (event.detail !== "voice-settings") {
      $("voice-key-form").reset();
      stopLocalMode();
    } else refreshKeyStatus();
  });
  buttons();
  status("off", settings.templates.length ? "Escucha desactivada." : "Micrófono apagado.");

  function showKeyStatus(result) {
    engineAvailable = result.available;
    buttons(activeMode);
    $("voice-engine-status").textContent = preparing ? "Preparando Vosk y Piper…" :
      result.available ? "Vosk y Piper listos." : "Descarga los modelos una vez para usar la voz sin Internet.";
    prepare.disabled = preparing || result.available;
    const environment = result.source === "environment";
    $("voice-key").disabled = environment;
    $("voice-key-save").disabled = environment;
    $("voice-key-status").textContent = environment ? "Clave configurada mediante una variable de entorno." :
      result.assistantAvailable ? "Clave guardada en el panel. Puedes sustituirla aquí." : "No hay una clave configurada.";
  }

  async function refreshKeyStatus() {
    const selected = settings.assistant;
    const external = selected !== "local";
    $("voice-key-form").hidden = !external;
    $("voice-assistant-help").hidden = !external;
    $("voice-key-label").textContent = selected === "claude" ? "Clave de la API de Claude" : "Clave de la API de OpenAI";
    try {
      const result = await request("/api/voice?assistant=" + selected);
      if (settings.assistant === selected) showKeyStatus(result);
    }
    catch (error) {
      if (settings.assistant !== selected) return;
      engineAvailable = false;
      buttons(activeMode);
      $("voice-engine-status").textContent = error.message;
    }
  }

  prepare.addEventListener("click", async () => {
    preparing = prepare.disabled = true;
    $("voice-engine-status").textContent = "Preparando Vosk y Piper…";
    try {
      await request("/api/voice/prepare", {});
      preparing = false;
      await refreshKeyStatus();
    } catch (error) {
      preparing = prepare.disabled = false;
      $("voice-engine-status").textContent = error.message;
    }
  });

  assistant.addEventListener("change", () => {
    settings.assistant = assistant.value;
    $("voice-key-form").reset();
    remember();
    stop("Asistente actualizado.");
    refreshKeyStatus();
    if (settings.enabled) start();
  });

  $("voice-key-form").addEventListener("submit", async event => {
    event.preventDefault();
    const input = $("voice-key");
    const value = input.value.trim();
    input.value = "";
    $("voice-key-save").disabled = true;
    try {
      await request("/api/voice/key", { key: value, provider: settings.assistant });
      await refreshKeyStatus();
    } catch (error) {
      $("voice-key-save").disabled = input.disabled;
      $("voice-key-status").textContent = error.message;
    }
  });

  checkbox.addEventListener("change", () => {
    microphoneRetries = 0;
    settings.enabled = checkbox.checked;
    remember();
    if (settings.enabled) start();
    else stop("apagado");
  });
  selector.addEventListener("change", () => {
    microphoneRetries = 0;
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
        microphoneRetries = 0;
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
