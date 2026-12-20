import { Stage } from './stage.js';
import { LiveRun } from './run.js';
import { functionsOf } from './scene/engraving.js';
import { wake } from './wordmark.js';

const $ = (s) => document.querySelector(s), root = document.documentElement;
const get = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.text(); });
wake($('.wordmark'));

// ---- the bar, and whether the drawing is covered
let stage = null;
const sheet = $('#reference');
const where = () => {
  root.classList.toggle('past', scrollY > innerHeight * 0.5);
  const r = sheet.getBoundingClientRect(), small = matchMedia('(max-width: 60rem)').matches;
  root.classList.toggle('on-sheet', small ? r.top < innerHeight * 0.55 && r.bottom > innerHeight * 0.4 : r.top < 60 && r.bottom > 60);
  const q = $('#run').getBoundingClientRect(); root.classList.toggle('at-run', q.top < innerHeight * 0.6 && q.bottom > innerHeight * 0.7);
  if (stage) stage.covered = small ? r.top < 0 && r.bottom > innerHeight * 0.8 : r.top <= 0 && r.bottom >= innerHeight;
};
addEventListener('scroll', where, { passive: true }); addEventListener('resize', where); where();

// ---- what the parts do
const ORGAN = {
  kafka_spec: 'Feels whether a name is a topic: it starts with Kafka: or an environment variable maps it to something that does. If not, the file is left to GnuCOBOL.',
  parse_options: 'Takes the name apart: the topic, then the options. It keeps the ones it knows and hands the rest to librdkafka. Anything neither knows is status 31.',
  topic_partitions: 'Looks at the broker: is there such a topic, and how many partitions does it have?',
  do_open: 'Chooses a consumer or a producer. Refuses OPEN I-O with status 37, because a topic can’t be rewritten in place.',
  open_input: 'Remembers where the group stopped last time and where every partition ends now. What lies between is the file.',
  do_read: 'Fetches the next message. Past the end noted at OPEN it answers status 10, and the program sees AT END.',
  deliver: 'Bites a message down to the size of the record: pads it with spaces, or cuts it and says so with status 04.',
  do_write: 'Turns a record into a message, with the key you asked for, and queues it for the broker.',
  do_close: 'After reading, commits how far the program got. After writing, waits until every record has been acknowledged.',
};
const source = get('src/kafkafh.c');
source.then((c) => {
  const F = functionsOf(c), buttons = [...document.querySelectorAll('#organs button')];
  for (const b of buttons) {
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true', f = F.get(b.dataset.fn), box = $('#organ');
      for (const o of buttons) o.setAttribute('aria-pressed', String(on && o === b));
      if (stage) { stage.close = on ? b.dataset.part : null; stage.dirty = true; root.classList.toggle('close-up', on); }
      const h = document.createElement('h3'), p = document.createElement('p'), q = document.createElement('p'), a = document.createElement('a');
      if (!on) { p.textContent = 'Pick a part to see the function that is engraved on it.'; box.replaceChildren(p); return; }
      h.textContent = `${b.dataset.fn}()`; p.textContent = ORGAN[b.dataset.fn];
      a.href = `https://github.com/cobolverse/kafkafh/blob/main/src/kafkafh.c#L${f.start}-L${f.end}`; a.textContent = `${f.end - f.start + 1} lines of kafkafh.c`; q.append(a);
      box.replaceChildren(h, p, q);
    });
  }
}).catch(() => {});

// ---- the drawing
async function draw() {
  const glyphs = new Image(); glyphs.src = 'assets/glyphs.png';
  const [c, story] = await Promise.all([source, get('assets/verwandlung.txt'), glyphs.decode()]);
  const s = new Stage($('#plate'), $('#lens'), { glyphs, source: c, story, shadow: matchMedia('(max-width: 60rem)').matches ? 1024 : 1536 });
  $('#chars').textContent = s.press.characters.toLocaleString('en');
  const loupe = $('#loupe'); loupe.hidden = false;
  loupe.addEventListener('click', () => { s.lensOn = !s.lensOn; loupe.setAttribute('aria-pressed', String(s.lensOn)); s.dirty = true; });
  $('#plate').addEventListener('webglcontextlost', (e) => { e.preventDefault(); root.classList.remove('drawn'); });
  $('#plate').addEventListener('webglcontextrestored', () => location.reload());
  root.classList.add('drawn');
  return s;
}
try { stage = await draw(); } catch (e) { console.warn('No drawing:', e.message); $('#plate').hidden = true; }
where();
const live = new LiveRun(stage);
new IntersectionObserver((e, o) => { if (e.some((x) => x.isIntersecting)) { o.disconnect(); live.load().catch(() => {}); } }, { rootMargin: '120% 0px' }).observe($('#run'));
window.kafkafh = { stage, live };
