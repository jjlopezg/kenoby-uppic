"use strict";

const weatherCardId = "weather";
const weatherWeekday = new Intl.DateTimeFormat("es", { weekday: "short" });
let weatherSettings;
let weatherState = {};
let weatherPlacement;
let weatherPlaces = [];
let weatherSearchVersion = 0;
let nextWeatherRead = 0;

function registerWeatherCard() {
  if (weatherSettings?.enabled && weatherSettings.place) {
    catalog.set(weatherCardId, { kind: "weather", label: "Tiempo", place: weatherSettings.place });
  } else catalog.delete(weatherCardId);
}

function setWeatherPlaces(places) {
  weatherPlaces = places;
  $("weather-places").replaceChildren(new Option("Selecciona una localidad", ""),
    ...places.map((place, index) => new Option(place.label, index)));
  if (places.length === 1) $("weather-places").value = "0";
}

function loadWeatherSettings() {
  weatherSearchVersion++;
  $("weather-search").querySelector("button").disabled = false;
  $("weather-query").value = weatherSettings?.place?.name ?? "";
  $("weather-search-status").textContent = "";
  $("weather-save-status").textContent = "";
  setWeatherPlaces(weatherSettings?.place ? [weatherSettings.place] : []);
  $("weather-enabled").checked = weatherSettings?.enabled ?? true;
  $("weather-spaces-field").disabled = !$("weather-enabled").checked;
  $("weather-spaces").replaceChildren();
  weatherPlacement = cardPlacementInputs($("weather-spaces"), weatherCardId);
  if (!weatherSettings) {
    const active = weatherPlacement.get(activeSpace());
    if (active) active.checked = true;
  }
}

function weatherCondition(code) {
  if (code === 0) return ["Despejado", "sun", "clear"];
  if (code === 1 || code === 2) return ["Nubes y claros", "weather-mixed", "mixed"];
  if (code === 3) return ["Cubierto", "cloud", "cloudy"];
  if (code === 45 || code === 48) return ["Niebla", "cloud", "cloudy"];
  if ([71, 73, 75, 77, 85, 86].includes(code)) return ["Nieve", "weather-snow", "snow"];
  if ([95, 96, 99].includes(code)) return ["Tormenta", "weather-rain", "storm"];
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return ["Lluvia", "weather-rain", "rain"];
  return ["Sin datos", "cloud", ""];
}

function weatherTemperature(value) {
  return Number.isFinite(value) ? `${Math.round(value)}°` : "—";
}

function weatherCurrentDetails(current) {
  return [
    weatherCondition(current.code)[0],
    Number.isFinite(current.humidity) ? `Humedad ${current.humidity} %` : "",
    Number.isFinite(current.wind) ? `Viento ${Math.round(current.wind)} km/h` : "",
  ].filter(Boolean);
}

function weatherIcon(glyph) {
  const symbol = icon(glyph, "weather-glyph");
  symbol.classList.toggle("weather-sunny", glyph === "sun" || glyph === "weather-mixed");
  return symbol;
}

function weatherDays(days, detail = false) {
  if (!days?.length) return [];
  const temperatures = days.flatMap(day => [day.min, day.max]).filter(Number.isFinite);
  const lowest = temperatures.length ? Math.min(...temperatures) : 0;
  const extent = Math.max(1, Math.max(lowest, ...temperatures) - lowest);
  return days.map((day, index) => {
    const [condition, glyph] = weatherCondition(day.code);
    const label = index ? weatherWeekday.format(new Date(day.date + "T12:00:00")).replace(".", "") : "Hoy";
    const cell = node("span", index === 0 ? "weather-day weather-today" : "weather-day");
    const hasRange = Number.isFinite(day.min) && Number.isFinite(day.max);
    const range = node("span", "weather-range");
    range.setAttribute("aria-hidden", "true");
    if (hasRange) {
      range.style.setProperty("--range-start", `${100 * (day.min - lowest) / extent}%`);
      range.style.setProperty("--range-end", `${100 * (day.max - lowest) / extent}%`);
      range.append(node("span"));
    }
    const low = node("span", "weather-low", weatherTemperature(day.min));
    const high = node("strong", "weather-high", weatherTemperature(day.max));
    const rain = node("span", "weather-rain-chance", Number.isFinite(day.rain) ? `${day.rain}%` : "—");
    low.title = "Mínima";
    high.title = "Máxima";
    rain.title = "Probabilidad de lluvia";
    cell.title = `${condition} · Mín. ${low.textContent} · Máx. ${high.textContent} · Lluvia ${rain.textContent}`;
    cell.append(node("span", "weather-weekday", label), weatherIcon(glyph),
      node("span", detail ? "weather-condition" : "sr-only", condition), low, range, high, rain);
    return cell;
  });
}

function renderWeatherCard(tile, card) {
  tile.classList.add("weather-card");
  const control = button("", event => {
    if (event.detail !== 0 && performance.now() < cardSwipeUntil) return;
    $("weather-detail").showModal();
    updateWeatherDetail();
    refreshWeather();
  }, "device-card-open weather-open");
  control.dataset.id = card.id;
  control.setAttribute("aria-haspopup", "dialog");
  control.setAttribute("aria-label", `Previsión a cinco días en ${card.place.name}`);
  const header = node("span", "weather-card-heading");
  header.append(node("span", "card-title", `Tiempo en ${card.place.name}`), node("span", "weather-now"));
  control.append(header, node("span", "weather-sky-label"), node("span", "weather-days"),
    node("span", "weather-card-status"));
  tile.append(control);
  return tile;
}

function updateWeatherCard(tile) {
  if (tile.weatherState === weatherState) return;
  tile.weatherState = weatherState;
  const { forecast, error } = weatherState;
  const current = forecast?.current;
  const [, glyph, sky] = weatherCondition(current?.code);
  tile.dataset.sky = sky;
  const now = tile.querySelector(".weather-now");
  now.replaceChildren();
  const summary = tile.querySelector(".weather-sky-label");
  summary.replaceChildren();
  if (current) {
    now.append(weatherIcon(glyph), node("strong", "", weatherTemperature(current.temperature)));
    const [condition, ...details] = weatherCurrentDetails(current);
    summary.append(condition);
    if (details.length) summary.append(node("span", "weather-extra", " · " + details.join(" · ")));
  }
  const days = tile.querySelector(".weather-days");
  days.replaceChildren(...weatherDays(forecast?.days));
  days.setAttribute("aria-label", "Cinco días, con máxima, mínima y probabilidad de lluvia");
  tile.querySelector(".weather-card-status").textContent =
    forecast ? (error ? "Previsión sin actualizar" : forecast.demo ? "Demo · 5 días" : "Open-Meteo") :
      error ? "Previsión no disponible" : "Cargando previsión…";
}

function updateWeatherDetail() {
  if (!$("weather-detail").open) return;
  const { forecast, error } = weatherState;
  $("weather-title").textContent = `Tiempo en ${weatherSettings.place.name}`;
  $("weather-detail-days").replaceChildren(...weatherDays(forecast?.days, true));
  const current = forecast?.current;
  const summary = $("weather-current");
  summary.replaceChildren();
  if (current) {
    const [, glyph] = weatherCondition(current.code);
    const reading = node("span", "weather-current-reading");
    reading.append(weatherIcon(glyph), node("strong", "", weatherTemperature(current.temperature)));
    summary.append(reading, node("span", "weather-current-meta", " · " + weatherCurrentDetails(current).join(" · ")));
  }
  const updated = forecast ? `Actualizado ${lastSeenFormat.format(new Date(forecast.updatedAt))}.` : "";
  $("weather-detail-status").textContent = [error, forecast?.demo ? "Datos de demostración." : "",
    updated].filter(Boolean).join(" ") || "Cargando previsión…";
  $("weather-credit").hidden = !forecast || forecast.demo;
}

async function refreshWeather() {
  const place = weatherSettings?.place;
  if (!weatherSettings?.enabled || !place || document.hidden || Date.now() < nextWeatherRead ||
      (!$("cards").querySelector(".weather-card") && !$("weather-detail").open)) return;
  nextWeatherRead = Infinity;
  const initial = weatherState;
  const query = new URLSearchParams({ latitude: place.latitude, longitude: place.longitude });
  try {
    const forecast = await request("/api/weather?" + query);
    if (initial !== weatherState) return;
    weatherState = { forecast };
    nextWeatherRead = Date.now() + 15 * 60_000;
  } catch {
    if (initial !== weatherState) return;
    weatherState = { ...weatherState, error: "No se pudo actualizar la previsión." };
    nextWeatherRead = Date.now() + 60_000;
  }
  const tile = $("cards").querySelector(".weather-card");
  if (tile) updateWeatherCard(tile);
  updateWeatherDetail();
}

function initWeather(savedSettings) {
  weatherSettings = savedSettings;
  registerWeatherCard();
  $("weather-enabled").addEventListener("change", () => {
    $("weather-spaces-field").disabled = !$("weather-enabled").checked;
  });
  $("weather-search").addEventListener("submit", async event => {
    event.preventDefault();
    const status = $("weather-search-status");
    const search = event.currentTarget.querySelector("button");
    const query = $("weather-query").value.trim();
    const version = ++weatherSearchVersion;
    search.disabled = true;
    status.textContent = "Buscando localidad…";
    try {
      const { places } = await request("/api/weather/places?" + new URLSearchParams({ name: query }));
      if (version !== weatherSearchVersion) return;
      setWeatherPlaces(places);
      status.textContent = places.length ? "Selecciona la localidad." : "No se encontraron localidades.";
    } catch (error) {
      if (version === weatherSearchVersion) status.textContent = error.message;
    } finally {
      if (version === weatherSearchVersion) search.disabled = false;
    }
  });
  $("save-weather").addEventListener("click", () => {
    const enabled = $("weather-enabled").checked;
    const place = weatherPlaces[$("weather-places").value];
    const status = $("weather-save-status");
    if (enabled && !place) {
      status.textContent = "Busca y selecciona una localidad.";
      return;
    }
    if (enabled && !weatherPlacement.size && spaces) {
      weatherPlacement = cardPlacementInputs($("weather-spaces"), weatherCardId);
      const active = weatherPlacement.get(activeSpace());
      if (active) active.checked = true;
    }
    if (enabled && ![...weatherPlacement.values()].some(input => input.checked)) {
      status.textContent = "Selecciona al menos un espacio.";
      return;
    }
    if (enabled) applyCardPlacement(weatherCardId, weatherPlacement);
    if (place?.latitude !== weatherSettings?.place?.latitude || place?.longitude !== weatherSettings?.place?.longitude ||
        enabled !== weatherSettings?.enabled) {
      weatherState = {};
      nextWeatherRead = 0;
    }
    weatherSettings = { enabled, place: place ?? weatherSettings?.place };
    registerWeatherCard();
    persist();
    renderCards();
    status.textContent = enabled ? "Tarjeta guardada." : "Tarjeta desactivada.";
  });
  $("weather-detail").addEventListener("close", () => {
    if (!$("clock-tools").open) restoreCardFocus(weatherCardId);
  });
  $("configure-weather").addEventListener("click", () => {
    $("weather-detail").close();
    openClock("weather");
  });
  document.addEventListener("visibilitychange", refreshWeather);
}
