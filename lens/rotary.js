// Isolate the rotation for one plane. Never feed the counterfactual position back into inference.
function dial() {
  const r = trace.layers[S.block],
    j = S.plane,
    k = S.h * 48 + 2 * j,
    t = S.pos,
    frequency = log.rope_schedule.thetas_rad_per_pos[j];
  const u = r.qu[S.q],
    a = u[k],
    b = u[k + 1],
    v = rotate(u, t),
    x = v[k],
    y = v[k + 1],
    radius = Math.hypot(a, b),
    m = 103 / (radius || 1);
  const ox = 150,
    oy = 140,
    ex = ox + a * m,
    ey = oy - b * m,
    fx = ox + x * m,
    fy = oy - y * m;
  let graph =
    ln(15, oy, 285, oy) +
    ln(ox, 10, ox, 270) +
    `<circle cx="150" cy="140" r="103" fill="none" stroke="#3d644d"/>`;
  for (let k = 0; k < 24; k++) {
    let s = Math.sin((k * Math.PI) / 12),
      c = Math.cos((k * Math.PI) / 12);
    graph += ln(ox + 100 * c, oy + 100 * s, ox + 107 * c, oy + 107 * s, "#547f61");
  }
  graph += ln(ox, oy, ex, ey, G, 2.7) + `<circle cx="${ex}" cy="${ey}" r="5" fill="${G}"/>`;
  if (t)
    graph += `<path d="M${ex} ${ey} A103 103 0 0 0 ${fx} ${fy}" class="trace" pathLength="1" fill="none" stroke="${A}" stroke-width="2"/>`;
  graph += `<path d="M150 140 L${fx} ${fy}" stroke-width="2" stroke-dasharray="6 3" stroke="${A}"/><circle class="flare" cx="${fx}" cy="${fy}" r="4" fill="${A}"/>`;
  return `<div class="grid2"><div class="scope"><div class="figtop">Q · plane ${j} <span>Position ${t}</span></div>${svg(300, 280, graph, "A single pair of query coordinates rotated by position.")}<div class="readout">${info("Before", f(radius, 6), "green")}${info("Length after", f(Math.hypot(x, y), 6), "hot")}</div></div><div class="aside"><h3>Change position, keep the vector.</h3><p>Take the query from position ${S.q} in block ${S.block + 1}, head ${S.h + 1}. Rotate just coordinates ${2 * j} and ${2 * j + 1} at a different position. The circle always fits their initial length.</p><div class="formula"><span class="green">Q = (${f(a, 4)}, ${f(b, 4)})</span><br><span class="hot">R Q = (${f(x, 4)}, ${f(y, 4)})</span><br>θ = ${t} × ${f(frequency, 6)} ≈ ${f((frequency * t * 180) / Math.PI, 4)}° <br><small>Rate in radians per position; angle shown in degrees.</small></div><p class="note">Try plane 0, then plane 23. A slow rotation can be too small to see. This isolated comparison does not change the prediction.</p></div></div>`;
}
function rotor() {
  return `<details id="rotary"><summary>Rotate two coordinates with RoPE</summary><div class="between controls">${choose("pos", ["0", "1", "2", "3"], "Position")}<label>Plane <select id="plane" data-sel="plane">${Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${i === S.plane ? "selected" : ""}>${i}</option>`).join("")}</select></label></div>${dial()}</details>`;
}
