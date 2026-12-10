(function () {
  const input = document.getElementById('transcript-search');
  const counter = document.getElementById('transcript-count');
  if (!input) return;
  const cues = Array.from(document.querySelectorAll('.transcript .cue'));
  const headings = Array.from(document.querySelectorAll('.transcript h3'));
  const total = cues.length;
  function update() {
    const q = input.value.trim().toLowerCase();
    let shown = 0;
    for (const el of cues) {
      const match = !q || el.textContent.toLowerCase().includes(q);
      el.hidden = !match;
      if (match) shown++;
    }
    for (const h of headings) {
      if (!q) { h.hidden = false; continue; }
      let next = h.nextElementSibling;
      let anyVisible = false;
      while (next && next.tagName !== 'H3') {
        if (next.classList.contains('cue') && !next.hidden) { anyVisible = true; break; }
        next = next.nextElementSibling;
      }
      h.hidden = !anyVisible;
    }
    if (counter) {
      counter.textContent = q ? `${shown} / ${total} MATCHES` : `${total} CUES`;
    }
  }
  input.addEventListener('input', update);
  update();
})();
