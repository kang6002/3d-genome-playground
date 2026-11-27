// Contact readout under the map: for presets that name locus pairs (e.g. enhancer ↔
// gene), show their contact probability in the population map, like a 4C measurement,
// and the change relative to the group's reference preset (the wild type).

/** Contact probability of monomers a, b in a map message (one binned map pixel). */
export function contactAt(msg, a, b) {
  const B = msg.size;
  const i = Math.min(B - 1, Math.floor(a / msg.bin)), j = Math.min(B - 1, Math.floor(b / msg.bin));
  return msg.map[i * B + j];
}

/**
 * Returns the readout HTML.
 * @param msg     population map message
 * @param preset  active preset
 * @param pairs   readout pairs in monomers [{a, b, label}]
 * @param ref     object holding the reference values for this preset's group (mutated
 *                when the preset IS the reference), or null
 */
export function readoutHtml(msg, preset, pairs, ref) {
  if (!pairs.length) return '';
  const rows = pairs.map((r, k) => {
    const v = contactAt(msg, r.a, r.b);
    if (preset.reference && ref) ref[r.label] = v;               // remember the wild type
    const width = Math.max(0, Math.min(100, ((Math.log10(v) + 3) / 2) * 100));   // log bar: 0.1 … 10 %
    const r0 = ref && !preset.reference ? ref[r.label] : undefined;
    let change = '';
    if (r0) {
      const fold = v / r0;
      const cls = fold > 1.15 ? 'up' : fold < 0.87 ? 'down' : '';
      const arrow = cls === 'up' ? '▲ ' : cls === 'down' ? '▼ ' : '';   // only for real changes
      change = ` <b class="${cls}">${arrow}${fold.toFixed(1)}× healthy</b>`;
    }
    return `<div class="readout-row">
      <span class="readout-label">${k + 1}. ${r.label}</span>
      <span class="bar"><span style="width:${width}%"></span></span>
      <span class="readout-value">${(100 * v).toFixed(2)}%${change}</span>
    </div>`;
  });
  const hint = preset.group && !preset.reference && ref && !Object.keys(ref).length
    ? '<div class="muted">Open “Wild type” first to compare against the healthy case.</div>' : '';
  return `<div class="muted">How often each pair touches (circled on the map; direct neighbours on the DNA = 100%):</div>` +
    rows.join('') + hint;
}
