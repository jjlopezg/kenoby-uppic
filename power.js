"use strict";

(() => {
  const storage = "upic-screen-idle-minutes";
  const options = $("screen-timeout");
  const indicator = $("battery-indicator");
  const sleepScreen = $("screen-sleep");
  let minutes = 0;
  let supported = false;
  let timer;
  let heartbeat;
  let displayRequest = Promise.resolve();

  try {
    options.value = localStorage.getItem(storage) ?? "0";
    minutes = Number(options.value);
    if (!options.value) options.value = "0";
  } catch {}

  function display(sleep) {
    displayRequest = displayRequest.then(() => request("/api/energy/display", { sleep })).catch(() => {});
  }

  function restartTimer() {
    clearTimeout(timer);
    if (minutes > 0 && !document.hidden && !sleepScreen.open) {
      timer = setTimeout(sleep, minutes * 60_000);
    }
  }

  function sleep() {
    if (sleepScreen.open || $("alarm-alert").open) return;
    clearTimeout(timer);
    sleepScreen.showModal();
    if (supported) {
      display(true);
      heartbeat = setInterval(() => display(true), 15_000);
    }
  }

  function wake() {
    clearInterval(heartbeat);
    if (sleepScreen.open) {
      if (supported) display(false);
      sleepScreen.close();
    }
    restartTimer();
  }

  async function readPower() {
    if (document.hidden || sleepScreen.open) return;
    try {
      const { backlight, battery } = await request("/api/energy");
      supported = backlight;
      $("screen-hardware").textContent = backlight
        ? "Upic puede apagar la retroiluminación de esta pantalla."
        : "En este equipo Upic pondrá el panel en negro. La pantalla seguirá encendida.";
      indicator.hidden = !battery;
      $("battery-status").textContent = battery
        ? `${battery.percent} %${battery.charging ? " · Cargando" : ""}${battery.demo ? " · Demo" : ""}`
        : "Este equipo no informa del estado de una batería.";
      if (battery) {
        indicator.querySelector("span").textContent = `${battery.percent}%`;
        indicator.dataset.state = battery.charging ? "on" : battery.percent <= 20 ? "busy" : "normal";
        const label = `Batería ${$("battery-status").textContent}`;
        indicator.title = label;
        indicator.setAttribute("aria-label", label);
      }
    } catch {
      indicator.hidden = true;
      $("battery-status").textContent = "Estado de la batería no disponible.";
    }
  }

  options.addEventListener("change", () => {
    minutes = Number(options.value);
    try {
      localStorage.setItem(storage, options.value);
      $("screen-save-status").textContent = "Ajuste guardado.";
    } catch {
      $("screen-save-status").textContent = "Ajuste aplicado hasta que se recargue el panel.";
    }
    restartTimer();
  });
  indicator.addEventListener("click", () => openSettings("energy-settings"));
  $("try-screen-sleep").addEventListener("click", sleep);
  $("wake-screen").addEventListener("click", wake);
  sleepScreen.addEventListener("cancel", event => { event.preventDefault(); wake(); });
  $("alarm-alert").addEventListener("close", restartTimer);
  document.addEventListener("upic-attention", wake);
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) {
    document.addEventListener(event, restartTimer, { passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) wake();
    else {
      restartTimer();
      readPower();
    }
  });
  window.addEventListener("pagehide", () => {
    if (sleepScreen.open && supported) {
      clearInterval(heartbeat);
      panelFetch("/api/energy/display", {
        method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sleep: false }),
      }).catch(() => {});
    }
  });

  restartTimer();
  readPower();
  setInterval(readPower, 30_000);
})();
