// Builds the control panel (sliders + buttons) from a simple description list.
//
// Each slider spec: { id, label, min, max, step, value, format(v) → string, onInput(v) }.
// Building the HTML from data keeps index.html short and every control consistent.

export function buildSliders(container, specs) {
  const controls = {};
  for (const spec of specs) {
    const row = document.createElement('label');
    row.className = 'slider';
    // Template literals (backticks) allow ${…} interpolation, like Python f-strings.
    row.innerHTML = `
      <span class="name">${spec.label}</span>
      <input type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${spec.value}">
      <span class="value"></span>`;
    const input = row.querySelector('input');
    const out = row.querySelector('.value');
    const fmt = spec.format ?? ((v) => String(v));
    const update = () => {
      const v = Number(input.value);        // input values are strings; convert explicitly
      spec.onInput(v);                      // apply first: some labels read the new state
      out.textContent = fmt(v);
    };
    input.addEventListener('input', update);  // fires continuously while dragging
    out.textContent = fmt(spec.value);
    container.appendChild(row);
    controls[spec.id] = {
      input,
      /** Set a value from code (e.g. a preset) and run its handler. */
      set(v) { input.value = v; update(); },
    };
  }
  return controls;
}

export function button(container, label, onClick, className = '') {
  const b = document.createElement('button');
  b.textContent = label;
  b.className = className;
  b.addEventListener('click', onClick);
  container.appendChild(b);
  return b;
}

/**
 * A collapsible section (<details>/<summary> is built into HTML: click the title to
 * open/close, no JS needed). Returns the element to put controls into.
 */
export function section(container, title, open = true) {
  const d = document.createElement('details');
  d.className = 'section';
  d.open = open;
  d.innerHTML = `<summary>${title}</summary>`;
  const body = document.createElement('div');
  d.appendChild(body);
  container.appendChild(d);
  return body;
}
