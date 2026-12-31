"use strict";

(() => {
  const editable = 'textarea, input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="url"], [type="tel"], [type="number"])';
  const layouts = {
    letters: ["qwertyuiop", "asdfghjklñ", "zxcvbnm,."],
    symbols: ["1234567890", "@._-/:+?!=", "áéíóúü¿¡", "#$%&*()[]", "<>\\|^`~;", ",'\"{}"],
    numbers: ["123", "456", "789", "-0.+"],
  };
  const keyboard = document.createElement("section");
  keyboard.id = "touch-keyboard";
  keyboard.setAttribute("aria-label", "Teclado táctil");
  let field;
  let container;
  let inputMode;
  let layout;
  let shift;

  function close() {
    if (!field) return;
    if (inputMode === null) field.removeAttribute("inputmode");
    else field.setAttribute("inputmode", inputMode);
    field = null;
    container.removeAttribute("data-touch-keyboard");
    container.style.removeProperty("--touch-keyboard-height");
    keyboard.remove();
  }

  function makeKey(label, value, description, wide = false) {
    const key = document.createElement("button");
    key.type = "button";
    key.textContent = label;
    key.dataset.key = value;
    if (wide) key.classList.add("touch-key-wide");
    if (description) key.setAttribute("aria-label", description);
    return key;
  }

  function render() {
    const rows = layouts[layout].map(characters => {
      const row = document.createElement("div");
      for (const character of characters) {
        const key = shift && layout !== "numbers" ? character.toUpperCase() : character;
        row.append(makeKey(key, key));
      }
      return row;
    });
    const actions = document.createElement("div");
    if (layout !== "numbers") {
      if (layout === "letters") actions.append(makeKey(shift ? "⇧ ABC" : "⇧ abc", "shift", "Mayúsculas"));
      actions.append(makeKey(layout === "letters" ? "123" : "ABC", "layout", "Cambiar teclado"));
      actions.append(makeKey("Espacio", " ", null, true));
    }
    actions.append(makeKey("⌫", "backspace", "Borrar carácter"),
      makeKey("Intro", "enter"), makeKey("×", "close", "Ocultar teclado"));
    keyboard.replaceChildren(...rows, actions);
    container.style.setProperty("--touch-keyboard-height", keyboard.offsetHeight + "px");
    field.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function enter() {
    const target = field;
    if (target.tagName === "TEXTAREA") return document.execCommand("insertText", false, "\n");
    const accepted = target.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", code: "Enter", bubbles: true, cancelable: true,
    }));
    target.blur();
    close();
    if (accepted && target.form?.querySelector('[type="submit"]')) target.form.requestSubmit();
  }

  keyboard.addEventListener("pointerdown", event => event.preventDefault());
  keyboard.addEventListener("click", event => {
    const key = event.target.closest("button")?.dataset.key;
    if (!key || !field || !field.isConnected || field.disabled || field.readOnly) return close();
    if (key === "close") return close();
    if (key === "layout") {
      layout = layout === "letters" ? "symbols" : "letters";
      return render();
    }
    if (key === "shift") {
      shift = !shift;
      return render();
    }
    if (document.activeElement !== field) field.focus();
    if (key === "enter") return enter();
    if (key === "backspace") document.execCommand("delete");
    else document.execCommand("insertText", false, key);
    if (shift && key !== "backspace") {
      shift = false;
      render();
    }
  });

  document.addEventListener("pointerdown", event => {
    if (keyboard.contains(event.target)) return;
    const target = event.target.closest(editable);
    if (!["touch", "pen"].includes(event.pointerType) || !target || target.disabled || target.readOnly) return close();
    if (target === field) return;
    close();
    field = target;
    inputMode = target.getAttribute("inputmode");
    target.setAttribute("inputmode", "none");
    layout = ["number", "tel"].includes(target.type) || ["numeric", "decimal", "tel"].includes(inputMode) ? "numbers" : "letters";
    shift = false;
    container = target.closest("dialog[open]") || document.body;
  }, true);

  // Open after the browser has resolved the tap target, before moving the dialog.
  document.addEventListener("click", event => {
    if (!field || keyboard.isConnected || event.target !== field) return;
    field.focus({ preventScroll: true });
    container.append(keyboard);
    container.setAttribute("data-touch-keyboard", "");
    render();
  }, true);
  document.addEventListener("pointercancel", () => { if (!keyboard.isConnected) close(); });
  document.addEventListener("focusin", event => {
    if (field && event.target !== field && !keyboard.contains(event.target)) close();
  });
  document.addEventListener("close", event => {
    if (event.target === container) close();
  }, true);
  window.addEventListener("resize", () => { if (field && keyboard.isConnected) render(); });
})();
