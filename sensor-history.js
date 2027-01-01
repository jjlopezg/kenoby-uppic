"use strict";

const sensorHistory = (() => {
  const dialog = $("sensor-history");
  const content = $("history-content");
  const canvas = $("history-chart");
  const metric = $("history-metric");
  const summary = $("history-summary");
  const output = $("history-status");
  const pointLabel = $("history-point");
  const periods = [...content.querySelectorAll("[data-period]")];
  const numbers = new Intl.NumberFormat("es", { maximumFractionDigits: 3 });
  const shortNumbers = new Intl.NumberFormat("es", { maximumFractionDigits: 2 });
  const timeTicks = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" });
  const dayTicks = new Intl.DateTimeFormat("es", { day: "numeric", month: "short" });
  const pointTime = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "short" });
  let source;
  let period = "day";
  let series;
  let selected = -1;
  let requestId = 0;
  let lastLoad = 0;
  let plot;

  function formatted(value, unit, formatter = numbers) {
    return Number.isFinite(value) ? `${formatter.format(value)} ${unit}` : "—";
  }

  function live() {
    const value = source.type === "energy" ? source.values[metric.value] : source.value;
    const unit = source.type === "energy" ? energyMetrics[metric.value]?.[1] : source.unit;
    const label = source.type === "energy" ? energyMetrics[metric.value]?.[0] : "Lectura actual";
    $("history-live").textContent = label + " · " + formatted(value, unit);
  }

  function draw() {
    if (!series?.points.length || canvas.hidden) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    const palette = getComputedStyle(canvas);
    context.scale(ratio, ratio);
    context.font = "12px system-ui, sans-serif";
    const { min, max } = series.summary;
    const guide = Math.max((max - min) * .1, max === min ? Math.abs(max) * .03 : 0, .001);
    const low = min - guide;
    const high = max + guide;
    const left = Math.max(context.measureText(shortNumbers.format(high)).width,
      context.measureText(shortNumbers.format(low)).width) + 13;
    const right = width - 18;
    const top = 14;
    const bottom = height - 31;
    if (right <= left) return;
    const x = timestamp => left + (timestamp - series.from) / (series.to - series.from) * (right - left);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    plot = { left, right };
    context.fillStyle = palette.getPropertyValue("--plot-axis");
    context.strokeStyle = palette.getPropertyValue("--plot-grid");
    context.textBaseline = "middle";
    context.textAlign = "right";
    for (let tick = 0; tick <= 4; tick++) {
      const value = low + (high - low) * tick / 4;
      const position = y(value);
      context.beginPath();
      context.moveTo(left, position);
      context.lineTo(right, position);
      context.stroke();
      context.fillText(shortNumbers.format(value), left - 6, position);
    }
    const timeLabel = period === "day" ? timeTicks : dayTicks;
    const columns = width < 360 ? 2 : 4;
    for (let tick = 0; tick <= columns; tick++) {
      const timestamp = series.from + (series.to - series.from) * tick / columns;
      context.textAlign = tick === 0 ? "left" : tick === columns ? "right" : "center";
      context.fillText(timeLabel.format(timestamp * 1000), x(timestamp), bottom + 16);
    }
    context.beginPath();
    context.strokeStyle = palette.getPropertyValue("--plot-line");
    context.lineWidth = 2;
    let previous;
    for (const [timestamp, value] of series.points) {
      if (previous === undefined || timestamp - previous > series.step * 2) {
        context.moveTo(x(timestamp), y(value));
        context.lineTo(x(timestamp) + .1, y(value));
      } else {
        context.lineTo(x(timestamp), y(value));
      }
      previous = timestamp;
    }
    context.stroke();
    const chosen = series.points[selected] ?? series.points.at(-1);
    context.fillStyle = palette.getPropertyValue("--plot-point");
    context.beginPath();
    context.arc(x(chosen[0]), y(chosen[1]), 4, 0, Math.PI * 2);
    context.fill();
    pointLabel.textContent = `${pointTime.format(chosen[0] * 1000)} · ${formatted(chosen[1], series.unit)}`;
  }

  function reset() {
    series = undefined;
    plot = undefined;
    selected = -1;
    canvas.hidden = true;
    summary.hidden = true;
    pointLabel.textContent = "";
  }

  async function load(keep = false) {
    if (!source) return;
    const token = ++requestId;
    const params = new URLSearchParams({ id: source.id, period });
    const type = source.type;
    if (type === "energy") params.set("metric", metric.value);
    lastLoad = Date.now();
    if (!keep) {
      reset();
      output.textContent = "Cargando historial…";
    }
    try {
      const data = await request(`/api/${type}/history?${params}`);
      if (token !== requestId) return;
      series = data;
      if (!data.points.length) {
        reset();
        output.textContent = "Aún no hay lecturas guardadas en este periodo.";
        return;
      }
      const headings = { last: "Última guardada", min: "Mínimo", average: "Promedio", max: "Máximo" };
      if (Number.isFinite(data.summary.consumption)) headings.consumption = "Consumo registrado";
      summary.replaceChildren(...Object.entries(headings).map(([key, title]) => {
        const row = node("div");
        row.append(node("dt", "", title), node("dd", "", formatted(data.summary[key], data.unit)));
        return row;
      }));
      summary.hidden = false;
      canvas.hidden = false;
      canvas.setAttribute("aria-label", `Historial de ${type === "energy" ? energyMetrics[metric.value][0] : source.label}`);
      output.textContent = [data.demo ? "Datos simulados" : "", period === "week" ? "Promedios de 30 minutos" : ""]
        .filter(Boolean).join(" · ");
      draw();
    } catch (error) {
      if (token === requestId) output.textContent = error.message;
    }
  }

  function usePeriod(next) {
    period = next;
    for (const button of periods) button.setAttribute("aria-pressed", String(button.dataset.period === period));
    load();
  }

  function showSensorHistory(label) {
    $("sensor-history-slot").append(content);
    $("history-title").textContent = label;
    dialog.showModal();
    live();
    usePeriod("day");
  }

  function openSensor(id, sensor, label, focus) {
    source = { type: "sensors", id, label, unit: sensor.unit, value: sensor.value, focus };
    $("history-metric-label").hidden = true;
    showSensorHistory(label);
  }

  function openSensorGroup(entries, label, focus) {
    const [id, sensor] = entries[0];
    source = { type: "sensors", id, label: sensor.label, unit: sensor.unit, value: sensor.value,
      channels: new Map(entries), focus };
    metric.replaceChildren(...entries.map(([key, reading]) => new Option(reading.label, key)));
    $("history-metric-label").hidden = entries.length < 2;
    showSensorHistory(label);
  }

  function openEnergy(card, metrics) {
    if (source?.type === "energy" && source.id === card.id) return updateEnergy(card.id, metrics);
    source = { type: "energy", id: card.id, label: card.label, values: metrics };
    metric.replaceChildren(...Object.entries(energyMetrics)
      .filter(([key]) => Number.isFinite(metrics[key])).map(([key, [title]]) => new Option(title, key)));
    metric.value = ["total", "since_reboot", "today", "month", "power"].find(key => Number.isFinite(metrics[key]))
      ?? metric.options[0]?.value;
    $("history-metric-label").hidden = metric.options.length < 2;
    $("energy-history-slot").append(content);
    live();
    usePeriod("day");
  }

  function updateEnergy(id, metrics) {
    if (source?.type !== "energy" || source.id !== id) return;
    source.values = metrics;
    for (const [key, [title]] of Object.entries(energyMetrics)) {
      if (Number.isFinite(metrics[key]) && ![...metric.options].some(option => option.value === key)) {
        metric.add(new Option(title, key));
      }
    }
    $("history-metric-label").hidden = metric.options.length < 2;
    live();
    if (Date.now() - lastLoad >= 60000) load(true);
  }

  function updateSensors(sensors) {
    if (source?.type !== "sensors") return;
    if (source.channels) source.channels = new Map([...source.channels].map(([key, reading]) => [key, sensors.get(key) ?? reading]));
    source.value = sensors.get(source.id)?.value;
    live();
    if (Date.now() - lastLoad >= 60000) load(true);
  }

  function clear() {
    ++requestId;
    source = undefined;
    reset();
    output.textContent = "";
    $("sensor-history-slot").append(content);
  }

  function closeEnergy(id) {
    if (source?.type === "energy" && source.id === id) clear();
  }

  dialog.addEventListener("close", () => {
    if (source?.type !== "sensors" || dialog.open) return;
    const focus = source?.focus;
    clear();
    focus?.();
  });
  for (const button of periods) button.addEventListener("click", () => usePeriod(button.dataset.period));
  metric.addEventListener("change", () => {
    if (source?.channels) {
      const reading = source.channels.get(metric.value);
      if (!reading) return;
      Object.assign(source, { id: metric.value, label: reading.label, unit: reading.unit, value: reading.value });
    }
    if (source) { live(); load(); }
  });
  canvas.tabIndex = 0;
  canvas.addEventListener("pointerup", event => {
    if (!plot || !series?.points.length) return;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    const target = series.from + (x - plot.left) / (plot.right - plot.left) * (series.to - series.from);
    selected = series.points.reduce((best, point, index) =>
      Math.abs(point[0] - target) < Math.abs(series.points[best][0] - target) ? index : best, 0);
    draw();
  });
  canvas.addEventListener("keydown", event => {
    if (!series?.points.length || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const last = series.points.length - 1;
    selected = Math.min(last, Math.max(0, (selected < 0 ? last : selected) + (event.key === "ArrowLeft" ? -1 : 1)));
    draw();
  });
  new ResizeObserver(draw).observe(canvas);
  return { openSensor, openSensorGroup, openEnergy, updateEnergy, updateSensors, closeEnergy };
})();
