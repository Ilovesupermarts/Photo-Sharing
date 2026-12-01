/* Scrolling intro: full-screen photos that cross-fade and slowly zoom as you
 * scroll, with the title and story revealed word by word. Runs before the main
 * site and fades away at the end of the scroll (or on Skip).
 *
 * Edit the content without touching code:
 *   Intro/title.txt     the big title
 *   Intro/subtitle.txt  the story text (split into one scene per sentence)
 *   Intro/photos.txt    which photos to show, one per line, in order
 */
(function () {
  'use strict';

  const DIR = 'Intro/';
  const DEFAULT_TITLE = 'Japan Autumn 2026';
  const DEFAULT_SUB = 'Ten days, three prefectures, and one unforgettable chase across central Japan.';
  const DEFAULT_PHOTOS = ['web/01.jpg', 'web/02.jpg', 'web/03.jpg', 'web/04.jpg', 'web/05.jpg'];

  const CFG = window.PHOTO_MAP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  // No intro when turned off, when opening a shared photo link, or with ?nointro.
  if (CFG.intro === false || params.has('nointro') || /^#p=/.test(location.hash)) return;

  const SEG = 1.25;    // screens of scrolling for each scene's text (title, then each sentence)
  const HOLD = 1.4;    // extra screens per scene where the photo lingers with no text over it
  const SCENE = SEG + HOLD;
  const XF = 0.55;     // screens a photo cross-fade takes, at the end of each hold
  const XF_END = 0.15; // the cross-fade finishes this many screens before the next scene starts
  const OUTRO = 0.9;   // screens of scrolling to fade into the site
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Pan direction per photo (x, y), cycled.
  const PANS = [[-1, 0.4], [1, -0.5], [-0.6, -1], [0.8, 0.8], [1, 0.2], [-0.4, 1]];

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const ramp = (v, a, b) => clamp((v - a) / (b - a), 0, 1);
  const ease = t => t * t * (3 - 2 * t);

  // Build the shell straight away so the site never flashes before the intro.
  const root = document.createElement('div');
  root.id = 'intro';
  root.tabIndex = -1;
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Introduction');
  root.innerHTML =
    '<div class="intro-stage">' +
      '<div class="intro-slides"></div>' +
      '<div class="intro-shade"></div>' +
      '<div class="intro-title-wrap"><h1 class="intro-title"></h1><div class="intro-rule"></div></div>' +
      '<div class="intro-lines"></div>' +
      '<div class="intro-hint" aria-hidden="true"><span>Scroll</span><i></i></div>' +
      '<button type="button" class="intro-enter">Explore the photos</button>' +
      '<button type="button" class="intro-skip">Skip intro</button>' +
      '<div class="intro-progress" aria-hidden="true"><b></b></div>' +
    '</div>' +
    '<div class="intro-track"></div>';
  document.body.appendChild(root);
  document.body.classList.add('intro-open');

  const $ = s => root.querySelector(s);
  const slidesBox = $('.intro-slides');
  const titleWrap = $('.intro-title-wrap');
  const linesBox = $('.intro-lines');
  const hint = $('.intro-hint');
  const enterBtn = $('.intro-enter');
  const bar = $('.intro-progress b');
  const track = $('.intro-track');

  let slides = [];
  let lines = [];   // { el, words: [span] }
  let scenes = 1;
  let vh = window.innerHeight;
  let done = false;
  let ticking = false;

  function fetchText(name) {
    return fetch(DIR + name, { cache: 'no-cache' })
      .then(r => (r.ok ? r.text() : ''))
      .catch(() => '');
  }

  function splitSentences(text) {
    const parts = text.replace(/\s+/g, ' ').trim().match(/[^.!?。！？]+[.!?。！？]*["'”’)]*\s*/g);
    return (parts || []).map(s => s.trim()).filter(Boolean);
  }

  function build(title, sub, photos) {
    $('.intro-title').textContent = title;

    slidesBox.innerHTML = '';
    slides = photos.map((src, i) => {
      const el = document.createElement('div');
      el.className = 'intro-slide';
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      if (i > 0) img.loading = 'eager';
      img.onload = () => el.classList.add('loaded');
      img.src = DIR + src;
      el.appendChild(img);
      slidesBox.appendChild(el);
      return el;
    });

    linesBox.innerHTML = '';
    lines = splitSentences(sub).map(sentence => {
      const p = document.createElement('p');
      p.className = 'intro-line';
      const words = sentence.split(' ').map(w => {
        const span = document.createElement('span');
        span.textContent = w;
        // Japanese place names get a subtle highlight.
        if (/[぀-ヿ㐀-鿿]/.test(w)) span.className = 'jp';
        p.appendChild(span);
        p.appendChild(document.createTextNode(' '));
        return span;
      });
      linesBox.appendChild(p);
      return { el: p, words };
    });

    scenes = 1 + lines.length;
    layout();
    render();
    root.classList.add('ready');
  }

  function layout() {
    vh = window.innerHeight;
    track.style.height = Math.round((scenes * SCENE + OUTRO) * vh + vh) + 'px';
  }

  function render() {
    ticking = false;
    if (done) return;
    const y = root.scrollTop;
    const sc = y / vh;                          // screens scrolled
    const storyLen = scenes * SCENE;
    const story = clamp(sc / storyLen, 0, 1);   // 0..1 through the story
    const outro = ramp(sc, storyLen, storyLen + OUTRO);
    // Local text clock for scene k: 0..1 while its text is on screen, then the photo holds.
    const textClock = k => (sc - k * SCENE) / SEG;

    // Photos change only near scene boundaries, after the text has scrolled away,
    // so each photo is seen clean for a while. g counts finished boundaries (eased).
    let g = 0;
    for (let b = 1; b < scenes; b++) {
      const end = b * SCENE - XF_END;
      g += ease(ramp(sc, end - XF, end));
    }
    const n = slides.length;
    const f = scenes > 1 ? g * (n - 1) / (scenes - 1) : story * Math.max(n - 1, 0);
    slides.forEach((el, i) => {
      const op = i === 0 ? 1 : clamp(f - (i - 1), 0, 1);
      // Ken Burns: over the time each photo is on screen it zooms out and pans
      // across, each photo in a different direction, so the scroll always moves it.
      const [a, b] = photoWindow(i, n, storyLen);
      const life = ramp(sc, a, b);
      const scale = reduceMotion ? 1 : 1.32 - 0.24 * life + 0.05 * outro;
      const room = (scale - 1) / 2 * 0.9 * 100;   // % we can pan without showing an edge
      const d = PANS[i % PANS.length];
      const k = reduceMotion ? 0 : (life - 0.5) * 2;
      const tx = d[0] * k * room, ty = d[1] * k * room;
      el.style.opacity = op.toFixed(3);
      el.style.transform = 'translate3d(' + tx.toFixed(2) + '%,' + ty.toFixed(2) + '%,0) scale(' + scale.toFixed(4) + ')';
      el.style.visibility = op > 0 ? 'visible' : 'hidden';
    });

    // Title: rises, spreads and blurs away during the first scene.
    const tOut = ease(ramp(textClock(0), 0.35, 0.95));
    titleWrap.style.opacity = (1 - tOut).toFixed(3);
    titleWrap.style.transform = 'translate3d(0,' + (-tOut * 18).toFixed(2) + 'vh,0) scale(' + (1 + tOut * 0.08).toFixed(4) + ')';
    titleWrap.style.filter = tOut > 0.01 ? 'blur(' + (tOut * 8).toFixed(1) + 'px)' : '';
    titleWrap.style.letterSpacing = (tOut * 0.12).toFixed(3) + 'em';

    // Story lines: one per scene, words light up as you scroll.
    lines.forEach((ln, k) => {
      const u = textClock(k + 1);
      const inn = ease(ramp(u, -0.25, 0.05));
      const out = ease(ramp(u, 0.82, 1.02));
      const op = inn * (1 - out);
      ln.el.style.opacity = op.toFixed(3);
      ln.el.style.visibility = op > 0 ? 'visible' : 'hidden';
      ln.el.style.transform = 'translate3d(0,' + ((1 - inn) * 8 - out * 10).toFixed(2) + 'vh,0)';
      const nW = ln.words.length;
      ln.words.forEach((sp, j) => {
        const start = 0.02 + 0.62 * (j / nW);
        const a = ramp(u, start - 0.06, start + 0.04);
        sp.style.opacity = (0.18 + 0.82 * a).toFixed(3);
        sp.style.transform = 'translate3d(0,' + ((1 - a) * 0.35).toFixed(3) + 'em,0)';
      });
    });

    hint.style.opacity = (1 - ramp(textClock(0), 0.05, 0.3)).toFixed(3);
    enterBtn.classList.toggle('show', textClock(scenes - 1) > 0.55);
    bar.style.transform = 'scaleX(' + story.toFixed(4) + ')';

    root.style.opacity = (1 - outro).toFixed(3);
    if (outro >= 0.995) finish();
  }

  // Screens during which photo i is on screen (from its fade-in to the end of the next fade).
  function photoWindow(i, n, storyLen) {
    if (n === scenes) {
      const a = i === 0 ? 0 : i * SCENE - XF_END - XF;
      const b = i === n - 1 ? storyLen + OUTRO : (i + 1) * SCENE - XF_END;
      return [a, b];
    }
    const step = storyLen / Math.max(n - 1, 1);
    return [Math.max(0, (i - 0.6) * step), i === n - 1 ? storyLen + OUTRO : (i + 0.6) * step];
  }

  function onScroll() {
    if (!ticking) { ticking = true; requestAnimationFrame(render); }
  }

  function finish() {
    if (done) return;
    done = true;
    root.classList.add('leaving');
    document.body.classList.remove('intro-open');
    setTimeout(() => root.remove(), 650);
  }

  function scrollToEnd() {
    root.scrollTo({ top: root.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  root.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => {
    const p = root.scrollTop / Math.max(1, root.scrollHeight - root.clientHeight);
    layout();
    root.scrollTop = p * (root.scrollHeight - root.clientHeight);
    onScroll();
  });
  $('.intro-skip').addEventListener('click', finish);
  enterBtn.addEventListener('click', scrollToEnd);
  hint.addEventListener('click', () => root.scrollBy({ top: vh * 0.8, behavior: 'smooth' }));
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape') finish();
  });

  Promise.all([fetchText('title.txt'), fetchText('subtitle.txt'), fetchText('photos.txt')])
    .then(([t, s, p]) => {
      const title = t.trim() || DEFAULT_TITLE;
      const sub = s.trim() || DEFAULT_SUB;
      const photos = p.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      build(title, sub, photos.length ? photos : DEFAULT_PHOTOS);
      root.focus({ preventScroll: true });
    });
})();
