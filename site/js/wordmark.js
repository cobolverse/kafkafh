// The letters are legs.  They flinch when the pointer comes near, and one of
// them shifts now and then.
export function wake(svg) {
  if (!svg || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const limbs = [...svg.querySelectorAll('.limb')].map((g) => {
    const p = (s) => s.split(',').map(Number), shin = g.querySelector('[data-knee]'), foot = g.querySelector('[data-ankle]');
    const m = g.parentNode.transform.baseVal.consolidate().matrix;
    const hip = p(g.dataset.hip), knee = p(shin.dataset.knee), ankle = p(foot.dataset.ankle);
    return { g, shin, foot, hip, knee, ankle, x: m.e + ankle[0], y: m.f + ankle[1], pull: 0, v: 0, a: 0, seed: Math.random() * 9, sign: Math.random() < 0.5 ? -1 : 1 };
  });
  let mouse = null, seen = true, next = 1500;
  addEventListener('pointermove', (e) => { const r = svg.getBoundingClientRect(), k = svg.viewBox.baseVal.width / r.width; mouse = [(e.clientX - r.left) * k, (e.clientY - r.top) * k]; }, { passive: true });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; }).observe(svg);
  let last = 0;
  const tick = (t) => {
    requestAnimationFrame(tick);
    if (!seen) return;
    const dt = Math.min(0.04, (t - last) / 1000); last = t;
    if (t > next) { limbs[Math.floor(Math.random() * limbs.length)].v += 5 + Math.random() * 5; next = t + 900 + Math.random() * 2600; }
    for (const l of limbs) {
      const near = mouse ? Math.max(0, 1 - Math.hypot(mouse[0] - l.x, mouse[1] - l.y) / 95) : 0;
      l.v += ((near - l.a) * 190 - l.v * 13) * dt; l.a += l.v * dt;
      if (Math.abs(l.a) < 0.0005 && Math.abs(l.v) < 0.01 && !l.on) continue;
      l.on = Math.abs(l.a) > 0.0005;
      const q = l.a * l.sign, w = near * Math.sin(t * 0.03 + l.seed) * 2;
      l.g.setAttribute('transform', `rotate(${(q * 5).toFixed(2)} ${l.hip})`);
      l.shin.setAttribute('transform', `rotate(${(-q * 13 + w).toFixed(2)} ${l.knee})`);
      l.foot.setAttribute('transform', `rotate(${(q * 24 + w * 3).toFixed(2)} ${l.ankle})`);
    }
  };
  requestAnimationFrame(tick);
}
