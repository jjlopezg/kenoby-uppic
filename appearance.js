"use strict";

(() => {
  const storageKey = "upic-appearance-v1";
  const defaults = { theme: "dark", transparency: 25, wallpaper: "" };
  const maximumWallpaperLength = 1400000;
  const themes = new Set(["dark", "light", "custom"]);
  const root = document.documentElement;
  const find = id => document.getElementById(id);
  const settings = find("settings");
  const form = find("appearance-form");
  const preview = find("appearance-preview");
  const fileInput = find("appearance-file");
  const transparency = find("appearance-transparency");
  const remove = find("appearance-remove");
  const save = find("appearance-save");
  const message = find("appearance-message");

  let saved = { ...defaults };
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (themes.has(stored?.theme)) saved.theme = stored.theme;
    if (Number.isInteger(stored?.transparency) && stored.transparency >= 0 && stored.transparency <= 65) {
      saved.transparency = stored.transparency;
    }
    if (typeof stored?.wallpaper === "string" && stored.wallpaper.length <= maximumWallpaperLength &&
        /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(stored.wallpaper)) {
      saved.wallpaper = stored.wallpaper;
    }
  } catch {}

  let draft = { ...saved };
  let fileRevision = 0;
  let processing = false;

  function apply(target, appearance) {
    target.dataset.theme = appearance.theme;
    const custom = appearance.theme === "custom";
    const wallpaper = custom ? appearance.wallpaper : "";
    target.toggleAttribute("data-wallpaper", Boolean(wallpaper));
    target.style.setProperty("--card-transparency", `${custom ? appearance.transparency : 0}%`);
    if (wallpaper) target.style.setProperty("--panel-wallpaper", `url("${wallpaper}")`);
    else target.style.removeProperty("--panel-wallpaper");
  }

  function renderEditor() {
    form.elements.theme.value = draft.theme;
    find("appearance-custom").hidden = draft.theme !== "custom";
    transparency.value = draft.transparency;
    find("appearance-transparency-value").value = `${draft.transparency} %`;
    remove.disabled = !draft.wallpaper && !processing;
    save.disabled = processing;
    apply(preview, draft);
  }

  function resetEditor() {
    ++fileRevision;
    processing = false;
    draft = { ...saved };
    fileInput.value = "";
    message.textContent = "";
    renderEditor();
  }

  async function prepareWallpaper(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 12 * 1024 * 1024) {
      throw new Error("Elige una imagen JPG, PNG o WebP de hasta 12 MB.");
    }
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch { throw new Error("El navegador no pudo abrir esa imagen."); }
    try {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { alpha: false });
      context.fillStyle = "#070f1d";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let wallpaper = canvas.toDataURL("image/jpeg", 0.8);
      if (wallpaper.length > maximumWallpaperLength) wallpaper = canvas.toDataURL("image/jpeg", 0.55);
      if (wallpaper.length > maximumWallpaperLength) throw new Error("La imagen es demasiado grande para guardar el fondo.");
      return wallpaper;
    } finally {
      bitmap.close();
    }
  }

  settings.addEventListener("settingssectionchange", event => {
    if (event.detail === "appearance-settings") resetEditor();
    else ++fileRevision;
  });
  settings.addEventListener("close", () => { ++fileRevision; });
  form.addEventListener("input", event => {
    if (event.target.name === "theme") draft.theme = form.elements.theme.value;
    else if (event.target === transparency) draft.transparency = transparency.valueAsNumber;
    else return;
    if (!processing) message.textContent = "";
    renderEditor();
  });
  find("appearance-pick").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    const revision = ++fileRevision;
    processing = true;
    message.textContent = "Preparando la vista previa…";
    renderEditor();
    try {
      const wallpaper = await prepareWallpaper(file);
      if (revision !== fileRevision) return;
      draft.wallpaper = wallpaper;
      message.textContent = "";
    } catch (error) {
      if (revision === fileRevision) message.textContent = error.message;
    } finally {
      if (revision === fileRevision) {
        processing = false;
        renderEditor();
      }
    }
  });
  remove.addEventListener("click", () => {
    ++fileRevision;
    processing = false;
    draft.wallpaper = "";
    message.textContent = "";
    renderEditor();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (processing) return;
    try { localStorage.setItem(storageKey, JSON.stringify(draft)); }
    catch {
      message.textContent = "El navegador no pudo guardar la apariencia.";
      return;
    }
    saved = { ...draft };
    apply(root, saved);
    message.textContent = "Apariencia guardada.";
  });
  apply(root, saved);
})();
