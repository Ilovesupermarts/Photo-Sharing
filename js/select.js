/* Intro photo picker (select.html).
 *
 * Shows every photo in the Intro/ folder. Tap them in order (1, 2, 3…), then
 * Save: each chosen photo is resized to 2400px on the long side and written as
 * Intro/web/01.jpg, 02.jpg… in that order, and Intro/photos.txt is rewritten to
 * list them. Numbered files left over from a longer earlier selection are
 * removed.
 *
 * Two ways to save, because GitHub Pages can't write files by itself:
 *   - On the live site: one commit through the GitHub API (needs a token with
 *     Contents read/write on this repository).
 *   - On a computer (Chrome / Edge): "Use a folder on this computer", pick the
 *     Intro folder of your local copy, and the files are written straight into
 *     it. Commit and push them afterwards.
 */
(function () {
  'use strict';

  const CFG = window.PHOTO_MAP_CONFIG || {};
  const DIR = 'Intro';
  const WEB = 'web';
  const MAX_SIDE = 2400;
  const QUALITY = 0.86;
  const IMG_RE = /\.(jpe?g|png|webp|avif|gif)$/i;
  const NUM_RE = /^\d+\.jpe?g$/i;
  const TOKEN_KEY = 'introPicker.token';

  const $ = s => document.querySelector(s);
  const grid = $('#s-grid');

  // pool: [{ name, url, getBlob() }]; selected: [name] in display order
  let pool = [];
  let selected = [];
  let source = null;   // { kind: 'github', owner, repo, branch } | { kind: 'folder', dir }
  let tiles = new Map();

  // ------------------------------------------------------------------ helpers

  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, ms || 3600);
  }

  function busy(on, text) {
    $('#busy').hidden = !on;
    $('#busy-text').textContent = text || 'Working…';
  }

  const pad = i => String(i + 1).padStart(2, '0');
  const webName = i => pad(i) + '.jpg';

  function storeGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function storeSet(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* ignore */ } }

  // Which repository? config.repo ("owner/name"), else work it out from the
  // GitHub Pages address (<owner>.github.io/<repo>/).
  function repoInfo() {
    if (CFG.repo && /^[\w.-]+\/[\w.-]+$/.test(CFG.repo)) {
      const [owner, repo] = CFG.repo.split('/');
      return { owner, repo };
    }
    const m = location.hostname.match(/^([\w-]+)\.github\.io$/i);
    if (!m) return null;
    const first = location.pathname.split('/').filter(Boolean)[0];
    const repo = first && !/\.html?$/i.test(first) ? first : m[1] + '.github.io';
    return { owner: m[1], repo };
  }

  // ------------------------------------------------------------------ GitHub API

  async function gh(path, opts) {
    opts = opts || {};
    const headers = { Accept: 'application/vnd.github+json' };
    const token = opts.token;
    if (token) headers.Authorization = 'Bearer ' + token;
    if (opts.body) headers['Content-Type'] = 'application/json';
    const res = await fetch('https://api.github.com' + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch (e) { /* ignore */ }
      const err = new Error(msg || ('GitHub said ' + res.status));
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  const enc = s => s.split('/').map(encodeURIComponent).join('/');

  async function loadFromGitHub(info) {
    const token = storeGet(TOKEN_KEY);
    const repo = await gh(`/repos/${info.owner}/${info.repo}`, { token });
    let branch = repo.default_branch;
    // The Pages branch is the one the site is served from, if we can read it.
    if (token) {
      try {
        const pages = await gh(`/repos/${info.owner}/${info.repo}/pages`, { token });
        if (pages && pages.source && pages.source.branch) branch = pages.source.branch;
      } catch (e) { /* not allowed to read Pages settings: keep default branch */ }
    }
    if (CFG.branch) branch = CFG.branch;
    source = { kind: 'github', owner: info.owner, repo: info.repo, branch };

    const list = await gh(`/repos/${info.owner}/${info.repo}/contents/${DIR}?ref=${encodeURIComponent(branch)}`, { token });
    pool = list
      .filter(f => f.type === 'file' && IMG_RE.test(f.name))
      .map(f => {
        const url = DIR + '/' + enc(f.name);   // same origin as the site
        return { name: f.name, url, getBlob: () => fetchBlob(url, f.download_url) };
      });

    let txt = '';
    try { txt = await (await fetch(DIR + '/photos.txt', { cache: 'no-cache' })).text(); } catch (e) { /* ignore */ }
    $('#source-text').textContent = `${pool.length} photos in ${DIR}/ · saves to GitHub (${branch})`;
    return txt;
  }

  async function fetchBlob(url, fallback) {
    let res = await fetch(url).catch(() => null);
    if ((!res || !res.ok) && fallback) res = await fetch(fallback);
    if (!res || !res.ok) throw new Error('Could not load ' + decodeURIComponent(url));
    return res.blob();
  }

  // ------------------------------------------------------------------ local folder

  async function openFolder() {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'intro-folder', mode: 'readwrite' });
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('Could not open the folder: ' + e.message);
      return;
    }
    // Accept the repository root too: step into its Intro folder.
    if (dir.name !== DIR) {
      try { dir = await dir.getDirectoryHandle(DIR); } catch (e) { /* use as picked */ }
    }
    busy(true, 'Reading folder…');
    try {
      pool.forEach(p => p.objectUrl && URL.revokeObjectURL(p.objectUrl));
      const files = [];
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'file' && IMG_RE.test(name)) files.push({ name, handle });
      }
      files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      pool = [];
      for (const f of files) {
        const file = await f.handle.getFile();
        const objectUrl = URL.createObjectURL(file);
        pool.push({ name: f.name, url: objectUrl, objectUrl, getBlob: async () => file });
      }
      source = { kind: 'folder', dir };
      let txt = '';
      try { txt = await (await (await dir.getFileHandle('photos.txt')).getFile()).text(); } catch (e) { /* none */ }
      $('#source-text').textContent = `${pool.length} photos in the “${dir.name}” folder on this computer`;
      selected = [];
      preselect(txt);
      renderGrid();
    } catch (e) {
      toast('Could not read the folder: ' + e.message);
    } finally {
      busy(false);
    }
  }

  // ------------------------------------------------------------------ photos.txt

  // photos.txt written by this page notes the original of each copy as
  // "# from: <name>" right above its "web/NN.jpg" line, so the current
  // selection can be shown again next time.
  function preselect(txt) {
    const names = new Set(pool.map(p => p.name));
    let from = null;
    selected = [];
    String(txt || '').split(/\r?\n/).forEach(line => {
      const l = line.trim();
      const m = l.match(/^#\s*from:\s*(.+)$/i);
      if (m) { from = m[1].trim(); return; }
      if (!l || l.startsWith('#')) return;
      if (from && names.has(from) && !selected.includes(from)) selected.push(from);
      from = null;
    });
  }

  function buildPhotosTxt(names) {
    const lines = [
      '# Intro photos, shown top to bottom in this order.',
      '# One file per line, relative to the Intro folder. Lines starting with # are ignored.',
      '# Made with select.html: each "# from:" line names the original photo of the copy below it.',
    ];
    names.forEach((n, i) => {
      lines.push('# from: ' + n);
      lines.push(WEB + '/' + webName(i));
    });
    return lines.join('\n') + '\n';
  }

  // ------------------------------------------------------------------ resize

  async function resize(blob) {
    let bmp;
    try {
      bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch (e) {
      bmp = await new Promise((resolve, reject) => {
        const img = new Image();
        const u = URL.createObjectURL(blob);
        img.onload = () => { URL.revokeObjectURL(u); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(u); reject(new Error('This photo could not be read')); };
        img.src = u;
      });
    }
    const w0 = bmp.width, h0 = bmp.height;
    const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const w = Math.round(w0 * k), h = Math.round(h0 * k);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    const out = await new Promise(r => canvas.toBlob(r, 'image/jpeg', QUALITY));
    canvas.width = canvas.height = 0;   // free memory on phones
    if (!out) throw new Error('Could not make the JPEG');
    return out;
  }

  async function makeFiles() {
    const files = [];
    for (let i = 0; i < selected.length; i++) {
      const p = pool.find(x => x.name === selected[i]);
      busy(true, `Resizing photo ${i + 1} of ${selected.length}…`);
      const blob = await resize(await p.getBlob());
      files.push({ name: webName(i), blob });
    }
    return files;
  }

  // ------------------------------------------------------------------ save

  async function saveToFolder() {
    const dir = source.dir;
    try {
      if (dir.requestPermission && (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') {
        toast('Permission to write to the folder was not given.');
        return;
      }
      const files = await makeFiles();
      busy(true, 'Writing files…');
      const web = await dir.getDirectoryHandle(WEB, { create: true });
      const keep = new Set(files.map(f => f.name));
      for (const f of files) {
        const fh = await web.getFileHandle(f.name, { create: true });
        const w = await fh.createWritable();
        await w.write(f.blob);
        await w.close();
      }
      for await (const [name, h] of web.entries()) {
        if (h.kind === 'file' && NUM_RE.test(name) && !keep.has(name)) await web.removeEntry(name);
      }
      const ph = await dir.getFileHandle('photos.txt', { create: true });
      const w = await ph.createWritable();
      await w.write(buildPhotosTxt(selected));
      await w.close();
      toast(`Saved ${files.length} photos to ${dir.name}/${WEB}. Commit and push to update the site.`, 6000);
    } catch (e) {
      toast('Save failed: ' + e.message, 6000);
    } finally {
      busy(false);
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function saveToGitHub(token) {
    const { owner, repo, branch } = source;
    const base = `/repos/${owner}/${repo}`;
    const files = await makeFiles();

    busy(true, 'Checking the repository…');
    const ref = await gh(`${base}/git/ref/heads/${enc(branch)}`, { token });
    const head = await gh(`${base}/git/commits/${ref.object.sha}`, { token });

    // Leftover numbered copies (e.g. 06.jpg after picking only 5) are removed.
    const keep = new Set(files.map(f => f.name));
    let existing = [];
    try {
      existing = await gh(`${base}/contents/${DIR}/${WEB}?ref=${encodeURIComponent(branch)}`, { token });
    } catch (e) { if (e.status !== 404) throw e; }
    const stale = existing.filter(f => f.type === 'file' && NUM_RE.test(f.name) && !keep.has(f.name));

    const tree = [];
    for (let i = 0; i < files.length; i++) {
      busy(true, `Uploading photo ${i + 1} of ${files.length}…`);
      const blob = await gh(`${base}/git/blobs`, {
        token, method: 'POST',
        body: { content: await blobToBase64(files[i].blob), encoding: 'base64' },
      });
      tree.push({ path: `${DIR}/${WEB}/${files[i].name}`, mode: '100644', type: 'blob', sha: blob.sha });
    }
    tree.push({ path: `${DIR}/photos.txt`, mode: '100644', type: 'blob', content: buildPhotosTxt(selected) });
    stale.forEach(f => tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }));

    busy(true, 'Saving commit…');
    const newTree = await gh(`${base}/git/trees`, { token, method: 'POST', body: { base_tree: head.tree.sha, tree } });
    const commit = await gh(`${base}/git/commits`, {
      token, method: 'POST',
      body: {
        message: 'Update intro photos\n\n' + selected.map((n, i) => `${webName(i)} ← ${n}`).join('\n'),
        tree: newTree.sha,
        parents: [ref.object.sha],
      },
    });
    await gh(`${base}/git/refs/heads/${enc(branch)}`, { token, method: 'PATCH', body: { sha: commit.sha } });
    return files.length;
  }

  async function downloadFiles() {
    closeSheet();
    try {
      const files = await makeFiles();
      files.push({ name: 'photos.txt', blob: new Blob([buildPhotosTxt(selected)], { type: 'text/plain' }) });
      busy(false);
      for (const f of files) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(f.blob);
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        await new Promise(r => setTimeout(r, 350));   // browsers drop rapid downloads
      }
      toast(`Downloaded. Put the .jpg files in ${DIR}/${WEB}/ and photos.txt in ${DIR}/.`, 7000);
    } catch (e) {
      toast('Could not make the files: ' + e.message, 6000);
    } finally {
      busy(false);
    }
  }

  // ------------------------------------------------------------------ sheet

  function openSheet() {
    $('#repo-name').textContent = source.owner + '/' + source.repo;
    $('#branch-name').textContent = source.branch;
    const saved = storeGet(TOKEN_KEY);
    $('#token').value = saved;
    $('#remember').checked = !!saved;
    $('.sheet-error').hidden = true;
    $('#sheet').hidden = false;
    if (!saved) $('#token').focus();
  }
  function closeSheet() { $('#sheet').hidden = true; }

  $('#gh-form').addEventListener('submit', async e => {
    e.preventDefault();
    const token = $('#token').value.trim();
    if (!token) return;
    storeSet(TOKEN_KEY, $('#remember').checked ? token : '');
    const err = $('.sheet-error');
    err.hidden = true;
    try {
      const n = await saveToGitHub(token);
      busy(false);
      closeSheet();
      toast(`Saved ${n} photos. The site updates in about a minute.`, 6000);
    } catch (ex) {
      busy(false);
      err.textContent = ex.status === 401 ? 'That token was not accepted.'
        : ex.status === 403 || ex.status === 404 ? 'That token can’t write to this repository. It needs Contents: Read and write. (' + ex.message + ')'
        : ex.status === 422 ? 'Someone else changed the branch at the same moment. Try Save again. (' + ex.message + ')'
        : 'Save failed: ' + ex.message;
      err.hidden = false;
    }
  });
  $('#sheet-cancel').addEventListener('click', closeSheet);
  $('#download').addEventListener('click', downloadFiles);
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

  // ------------------------------------------------------------------ UI

  function renderGrid() {
    grid.innerHTML = '';
    tiles = new Map();
    pool.forEach(p => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 's-tile';
      const img = new Image();
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onload = () => b.classList.add('loaded');
      img.src = p.url;
      const badge = document.createElement('span');
      badge.className = 's-badge';
      const cap = document.createElement('span');
      cap.className = 's-name';
      cap.textContent = p.name;
      b.append(img, badge, cap);
      b.addEventListener('click', () => toggle(p.name));
      grid.appendChild(b);
      tiles.set(p.name, b);
    });
    const empty = $('#s-empty');
    empty.hidden = pool.length > 0;
    empty.textContent = `No photos found in ${DIR}/. Upload photos to the ${DIR} folder first.`;
    renderSelection();
  }

  function toggle(name) {
    const i = selected.indexOf(name);
    if (i >= 0) selected.splice(i, 1); else selected.push(name);
    renderSelection();
  }

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= selected.length) return;
    [selected[i], selected[j]] = [selected[j], selected[i]];
    renderSelection();
  }

  function renderSelection() {
    tiles.forEach((b, name) => {
      const i = selected.indexOf(name);
      b.classList.toggle('on', i >= 0);
      b.querySelector('.s-badge').textContent = i >= 0 ? String(i + 1) : '';
      b.setAttribute('aria-pressed', String(i >= 0));
      b.setAttribute('aria-label', name + (i >= 0 ? ', photo ' + (i + 1) : ''));
    });

    const ol = $('#order');
    ol.innerHTML = '';
    selected.forEach((name, i) => {
      const p = pool.find(x => x.name === name);
      const li = document.createElement('li');
      const img = new Image();
      img.alt = '';
      img.src = p.url;
      const num = document.createElement('span');
      num.className = 'o-num';
      num.textContent = i + 1;
      const left = document.createElement('button');
      left.type = 'button';
      left.className = 'o-move';
      left.textContent = '‹';
      left.disabled = i === 0;
      left.setAttribute('aria-label', 'Move ' + name + ' earlier');
      left.addEventListener('click', () => move(i, -1));
      const right = document.createElement('button');
      right.type = 'button';
      right.className = 'o-move';
      right.textContent = '›';
      right.disabled = i === selected.length - 1;
      right.setAttribute('aria-label', 'Move ' + name + ' later');
      right.addEventListener('click', () => move(i, 1));
      li.title = webName(i) + ' ← ' + name;
      li.append(img, num, left, right);
      ol.appendChild(li);
    });

    const n = selected.length;
    $('#sel-count').textContent = n ? `${n} selected → web/01.jpg${n > 1 ? '–' + webName(n - 1) : ''}` : 'No photos selected';
    $('#clear-sel').hidden = !n;
    $('#save').disabled = !n || !source;
    document.body.classList.toggle('has-sel', n > 0);
  }

  $('#clear-sel').addEventListener('click', () => { selected = []; renderSelection(); });
  $('#save').addEventListener('click', () => {
    if (!selected.length || !source) return;
    if (source.kind === 'folder') saveToFolder(); else openSheet();
  });

  const canPickFolder = typeof window.showDirectoryPicker === 'function';
  $('#open-folder').hidden = !canPickFolder;
  $('#open-folder').addEventListener('click', openFolder);

  // ------------------------------------------------------------------ start

  (async function start() {
    const info = repoInfo();
    if (!info) {
      $('#source-text').textContent = canPickFolder
        ? 'Pick your Intro folder to start (or set repo in js/config.js).'
        : 'Set repo: "owner/name" in js/config.js, or open this page in Chrome or Edge on a computer.';
      renderGrid();
      $('#s-empty').hidden = true;
      return;
    }
    try {
      const txt = await loadFromGitHub(info);
      preselect(txt);
    } catch (e) {
      $('#source-text').textContent = 'Could not list the photos on GitHub: ' + e.message;
    }
    renderGrid();
  })();
})();
