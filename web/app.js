/* LP Songteksten — scan een LP, zie de songteksten.
   Gegevens: MusicBrainz (albums & tracklijsten), Cover Art Archive (hoezen), LRCLIB (songteksten). */
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = {
  get(k, d){ try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

/* ---------- status / laden ---------- */
let stTimer;
function toast(msg, ms = 3500){
  const el = $('status'); el.textContent = msg; el.hidden = false;
  clearTimeout(stTimer); stTimer = setTimeout(() => el.hidden = true, ms);
}
const spinner = () => '<div class="spinner" role="status" aria-label="Bezig met laden"></div>';

/* ---------- netwerk ---------- */
const MB = 'https://musicbrainz.org/ws/2/';
let mbLast = 0;
async function mb(path, tries = 0){
  const wait = mbLast + 1100 - Date.now();          // MusicBrainz: max ~1 verzoek per seconde
  if (wait > 0) await sleep(wait);
  mbLast = Date.now();
  const r = await fetch(MB + path + (path.includes('?') ? '&' : '?') + 'fmt=json');
  if (r.status === 503 || r.status === 429) {
    if (tries < 4) { await sleep(1500 * (tries + 1)); return mb(path, tries + 1); }
    throw new Error('de muziekdatabase is even erg druk, probeer het over een minuutje opnieuw');
  }
  if (!r.ok) throw new Error('MusicBrainz gaf fout ' + r.status);
  return r.json();
}
const coverUrl = (id, size = 250) => `https://coverartarchive.org/release/${id}/front-${size}`;
const rgUrl = (rg, size = 250) => `https://coverartarchive.org/release-group/${rg}/front-${size}`;
// Geen hoes voor deze persing? Dan de algemene albumhoes, en anders het app-icoon.
window.artErr = img => {
  const rg = img.dataset.rg;
  if (rg) { img.dataset.rg = ''; img.src = rgUrl(rg, img.dataset.size || 250); }
  else { img.onerror = null; img.src = 'icon.svg'; }
};
const luceneEsc = s => s.replace(/([+\-!(){}\[\]^"~*?:\\\/]|&&|\|\|)/g, '\\$1');

/* ---------- views & navigatie ---------- */
const views = ['home','scan','photo','settings','results','album','lyrics'];
let depth = 0, pushing = false, replacing = false;
function go(hash){ pushing = true; location.hash = hash; }
function swap(hash){ replacing = true; location.replace(hash); }
addEventListener('hashchange', () => {
  if (pushing) depth++;
  else if (!replacing) depth = Math.max(0, depth - 1);
  pushing = replacing = false;
  route();
});
$('back').onclick = () => depth > 0 ? history.back() : swap('#/');

function show(name, title){
  views.forEach(v => $('v-' + v).hidden = v !== name);
  $('title').textContent = title || 'LP Songteksten';
  $('back').hidden = name === 'home';
  $('settingsBtn').hidden = name !== 'home';
  $('fontctl').hidden = name !== 'lyrics';
  if (name !== 'scan') stopScan();
  if (name !== 'photo') stopPhoto();
  if (name === 'lyrics') keepAwake(); else releaseAwake();
  scrollTo(0, 0);
}

async function route(){
  const [, view, a, b] = (location.hash || '#/').split('/');
  try {
    if (!view) { renderHome(); return show('home'); }
    if (view === 'scan') { show('scan', 'Streepjescode scannen'); return startScan(); }
    if (view === 'foto') { show('photo', 'Foto van de hoes'); return startPhoto(); }
    if (view === 'instellingen') { show('settings', 'Instellingen'); return renderSettings(); }
    if (view === 'resultaten') { if (!lastResults) return location.replace('#/'); show('results', lastMode === 'rg' ? 'Kies de hoes' : 'Kies je LP'); return renderResults(); }
    if (view === 'album') { show('album', 'Album'); return await renderAlbum(a); }
    if (view === 'tekst') { show('lyrics', 'Songtekst'); return await renderLyrics(a, +b); }
    if (view === 'alles') { show('lyrics', 'Alle songteksten'); return await renderAll(a); }
    location.replace('#/');
  } catch (e) {
    console.error(e);
    toast(navigator.onLine === false ? 'Geen internetverbinding' : 'Er ging iets mis: ' + e.message, 5000);
  }
}

/* ---------- home ---------- */
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t));
  ['naam','catno','code'].forEach(n => $('f-' + n).hidden = n !== t.dataset.tab);
  $('f-' + t.dataset.tab).querySelector('input').focus();
});
$('scanBtn').onclick = () => go('#/scan');
$('photoBtn').onclick = () => go('#/foto');
$('settingsBtn').onclick = () => go('#/instellingen');

function renderHome(){
  const rec = store.get('recent', []);
  $('recentWrap').hidden = !rec.length;
  $('recent').innerHTML = rec.map(r => `
    <button class="tile" data-id="${esc(r.id)}">
      <img class="art" src="${coverUrl(r.id)}" data-rg="${esc(r.rg || '')}" alt="" loading="lazy" onerror="artErr(this)">
      <b>${esc(r.title)}</b><small>${esc(r.artist)}</small>
    </button>`).join('');
  $('recent').querySelectorAll('.tile').forEach(b => b.onclick = () => go('#/album/' + b.dataset.id));
}
function remember(rel){
  const rec = store.get('recent', []).filter(r => r.id !== rel.id);
  rec.unshift({ id: rel.id, rg: rel['release-group']?.id || '', title: rel.title, artist: artistName(rel['artist-credit']) });
  store.set('recent', rec.slice(0, 12));
}

/* ---------- zoeken ---------- */
let lastResults = null, lastInfo = '', lastMode = 'rel';
async function search(query, info, autoOpen){
  $('v-results').hidden = true;
  toast('Zoeken…', 20000);
  const data = await mb('release/?limit=40&query=' + encodeURIComponent(query));
  $('status').hidden = true;
  const rels = (data.releases || []).sort((x, y) => isVinyl(y) - isVinyl(x));
  return { rels, info };
}
async function runSearch(queries, info, autoOpen){
  try {
    let rels = [];
    for (const q of queries) { ({ rels } = await search(q, info)); if (rels.length) break; }
    if (!rels.length) { toast('Niets gevonden. Probeer een andere zoekmethode.', 5000); return; }
    lastResults = rels; lastInfo = info; lastMode = 'rel';
    if (autoOpen && rels.length === 1) return go('#/album/' + rels[0].id);
    go('#/resultaten');
  } catch (e) { toast('Zoeken mislukt: ' + e.message, 5000); }
}
const isVinyl = r => (r.media || []).some(m => /vinyl/i.test(m.format || '')) ? 1 : 0;
const artistName = ac => (ac || []).map(a => (a.name || a.artist?.name || '') + (a.joinphrase || '')).join('') || 'Onbekende artiest';

$('f-naam').onsubmit = e => {
  e.preventDefault();
  const ar = $('q-artist').value.trim(), al = $('q-album').value.trim();
  if (!ar && !al) return toast('Vul een artiest of album in');
  const parts = [];
  if (al) parts.push(`release:(${luceneEsc(al)})`);
  if (ar) parts.push(`artist:(${luceneEsc(ar)})`);
  runSearch([parts.join(' AND ')], [ar, al].filter(Boolean).join(' – '));
};
$('f-catno').onsubmit = e => {
  e.preventDefault();
  const c = $('q-catno').value.trim();
  if (!c) return toast('Vul een catalogusnummer in');
  const tight = c.replace(/[\s\-.]/g, '');
  runSearch([`catno:"${luceneEsc(c)}"`, `catno:${luceneEsc(tight)}`], 'Catalogusnummer ' + c, true);
};
$('f-code').onsubmit = e => {
  e.preventDefault();
  const c = $('q-code').value.replace(/\D/g, '');
  if (c.length < 8) return toast('Een streepjescode heeft 8 tot 13 cijfers');
  searchBarcode(c);
};
function searchBarcode(code){
  const alts = [code];
  if (code.length === 13 && code[0] === '0') alts.push(code.slice(1));   // EAN-13 ↔ UPC-A
  if (code.length === 12) alts.push('0' + code);
  runSearch(alts.map(c => 'barcode:' + c), 'Streepjescode ' + code, true);
}

function renderResults(){
  const rg = lastMode === 'rg';
  $('ocrForm').hidden = !rg; $('results').hidden = rg; $('rgResults').hidden = !rg;
  if (rg) return renderRgResults();
  $('resInfo').textContent = `${lastResults.length} uitgave${lastResults.length === 1 ? '' : 's'} gevonden voor ${lastInfo}`;
  $('results').innerHTML = lastResults.map(r => {
    const fmt = [...new Set((r.media || []).map(m => m.format).filter(Boolean))].join(', ');
    const cat = (r['label-info'] || []).map(l => l['catalog-number']).filter(Boolean)[0];
    const meta = [r.date?.slice(0, 4), r.country, cat].filter(Boolean).join(' · ');
    return `<li><button class="item" data-id="${esc(r.id)}">
      <img class="art" src="${coverUrl(r.id)}" data-rg="${esc(r['release-group']?.id || '')}" alt="" loading="lazy" onerror="artErr(this)">
      <span><b>${esc(r.title)}</b><small>${esc(artistName(r['artist-credit']))}</small><small>${esc(meta)}</small>
        ${fmt ? `<span class="badge">${esc(fmt)}</span>` : ''}</span>
      <svg class="chev" viewBox="0 0 24 24" width="20" height="20"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button></li>`;
  }).join('');
  $('results').querySelectorAll('.item').forEach(b => b.onclick = () => go('#/album/' + b.dataset.id));
}

/* ---------- foto van de hoes (tekstherkenning op het toestel) ---------- */
let pstream = null, ocrWorker = null, ocrBusy = false;
const abs = p => new URL(p, location.href).href;
// iPhone/iPad: de gewone camera-app gebruiken (scherpe foto in volle resolutie) in plaats van het live beeld.
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function startPhoto(){
  $('aiTip').hidden = !!aiKey();
  $('pshot').hidden = true; $('pvideo').hidden = IOS; $('pios').hidden = !IOS; $('ocrProg').hidden = true; $('shutter').disabled = false;
  if (IOS) {
    $('photoMsg').textContent = 'Fotografeer de voorkant van de hoes, of het label in het midden van de plaat. Ga recht ervoor staan en zorg dat de naam en titel scherp en goed leesbaar zijn.';
    getOcr().catch(() => {});
    return;
  }
  $('photoMsg').textContent = 'Fotografeer de voorkant van de hoes, of het label in het midden van de plaat. Zorg dat de naam en titel goed leesbaar zijn.';
  try {
    pstream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1920 } } });
    $('pvideo').srcObject = pstream; await $('pvideo').play();
  } catch (e) {
    $('photoMsg').textContent = e.name === 'NotAllowedError'
      ? 'Geen toegang tot de camera. Geef toestemming in de instellingen, of kies een foto uit de galerij.'
      : 'De camera kon niet starten. Kies een foto uit de galerij.';
  }
  getOcr().catch(() => {});   // alvast laden, zodat het lezen straks sneller gaat
}
function stopPhoto(){
  pstream?.getTracks().forEach(t => t.stop()); pstream = null;
  const v = $('pvideo'); if (v.srcObject) v.srcObject = null;
}
function getOcr(){
  ocrWorker ??= Tesseract.createWorker('eng', 1, {
    workerPath: abs('lib/ocr/worker.min.js'), corePath: abs('lib/ocr/core'), langPath: abs('lib/ocr/lang'),
    logger: m => { if (ocrBusy && m.status === 'recognizing text') { $('ocrBar').style.width = Math.round(m.progress * 100) + '%'; } }
  }).catch(e => { ocrWorker = null; throw e; });
  return ocrWorker;
}
// Snijd het vierkant uit (zoals het kader), schaal naar ~1000px en maak grijs met wat meer contrast.
// (Getest: Tesseract leest hoezen het best op deze maat met mild contrast.)
function prepCanvas(src, w, h, invert, size = 1000){
  const side = Math.min(w, h), sx = (w - side) / 2, sy = (h - side) / 2;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, side, side, 0, 0, size, size);
  const d = g.getImageData(0, 0, size, size), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    let y = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    y = Math.max(0, Math.min(255, (y - 128) * 1.4 + 128));
    if (invert) y = 255 - y;
    p[i] = p[i + 1] = p[i + 2] = y;
  }
  g.putImageData(d, 0, 0);
  return c;
}
const STOP = new Set('stereo mono records record recording lp vinyl side digital digitally remastered remaster edition deluxe the of and a records. inc ltd made in all rights reserved warning unauthorized copying produced by'.split(' '));
function wordsFrom(data){
  const out = [];  // [{t, c}]
  for (const b of data.blocks || []) for (const pa of b.paragraphs || []) for (const l of pa.lines || []) for (const w of l.words || []) {
    const t = w.text.replace(/[^\p{L}\p{N}'&]/gu, '');
    if (w.confidence >= 50 && t.length >= 2 && /\p{L}/u.test(t) && !STOP.has(t.toLowerCase())) out.push({ t, c: w.confidence });
  }
  return out;
}
async function readImage(src, w, h){
  ocrBusy = true;
  $('ocrProg').hidden = false; $('ocrBar').style.width = '0%';
  $('ocrMsg').textContent = ocrWorker ? 'Tekst op de hoes lezen…' : 'Tekstherkenning laden…';
  $('shutter').disabled = true;
  try {
    if (aiKey()) {
      $('ocrMsg').textContent = 'Hoes herkennen met AI…'; $('ocrBar').style.width = '60%';
      try {
        const hit = await aiIdentify(src, w, h);
        if (hit) {
          const label = [hit.artist, hit.album].filter(Boolean).join(' – ');
          toast('Herkend: ' + label, 4000);
          const rgs = await albumSearch(hit.artist, hit.album);
          stopPhoto();
          history.replaceState(null, '', '#/'); depth = Math.max(0, depth - 1); route();
          lastResults = rgs; lastInfo = label; lastMode = 'rg';
          return go('#/resultaten');
        }
        toast('De AI herkende de hoes niet, nu de tekst lezen…', 4000);
      } catch (e) {
        toast('AI-herkenning lukte niet (' + e.message + '), nu de tekst lezen…', 5000);
      }
    }
    const worker = await getOcr();
    // Drie leesrondes, daarna de zekerste woorden samenvoegen:
    //  PSM 11 = losse tekst overal op de hoes, PSM 3 = gewone tekstblokken, en omgekeerd voor lichte letters op donker.
    const passes = [['11', false], ['3', false], ['11', true]];
    const found = [];
    for (let i = 0; i < passes.length; i++) {
      const [psm, inv] = passes[i];
      $('ocrMsg').textContent = `Tekst op de hoes lezen… (${i + 1}/${passes.length})`; $('ocrBar').style.width = '0%';
      await worker.setParameters({ tessedit_pageseg_mode: psm });
      found.push(...wordsFrom((await worker.recognize(prepCanvas(src, w, h, inv), {}, { blocks: true, text: true })).data));
    }
    const a = found, b = [];
    const best = new Map();
    for (const x of [...a, ...b]) { const key = x.t.toLowerCase(); if (!best.has(key) || best.get(key).c < x.c) best.set(key, x); }
    // de zekerste woorden, in de volgorde waarin ze op de hoes staan
    const keep = new Set([...best.values()].sort((x, y) => y.c - x.c).slice(0, 8).map(x => x.t.toLowerCase()));
    let words = [...best.values()].filter(x => keep.has(x.t.toLowerCase())).map(x => x.t);
    if (!words.length) {
      $('ocrProg').hidden = true; $('shutter').disabled = false; $('pshot').hidden = true; $('pvideo').hidden = IOS; $('pios').hidden = !IOS;
      $('photoMsg').textContent = 'Er was geen tekst te lezen op deze foto. Probeer het label in het midden van de plaat, of zoek op naam.';
      return;
    }
    stopPhoto();
    history.replaceState(null, '', '#/'); depth = Math.max(0, depth - 1); route();
    await coverSearch(words.join(' '));
  } catch (e) {
    console.error(e);
    $('ocrProg').hidden = true; $('shutter').disabled = false;
    $('photoMsg').textContent = 'Het lezen van de foto lukte niet (' + (e.message || e) + '). Controleer de internetverbinding en probeer opnieuw.';
  } finally { ocrBusy = false; }
}
$('shutter').onclick = async () => {
  if (IOS) return $('pcam').click();
  const v = $('pvideo');
  const track = pstream?.getVideoTracks()[0];
  if (track && 'ImageCapture' in window) {   // echte foto in volle resolutie (Android)
    try {
      $('shutter').disabled = true;
      const blob = await new ImageCapture(track).takePhoto();
      return openImage(blob);
    } catch (e) { console.warn('takePhoto mislukt, val terug op videobeeld', e); $('shutter').disabled = false; }
  }
  if (!v.videoWidth) return toast('De camera is nog niet klaar');
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  $('pshot').src = c.toDataURL('image/jpeg', .8); $('pshot').hidden = false; v.hidden = true;
  readImage(c, c.width, c.height);
};
function openImage(blob){
  const img = new Image();
  img.onload = () => { $('pshot').src = img.src; $('pshot').hidden = false; $('pvideo').hidden = true; $('pios').hidden = true; readImage(img, img.naturalWidth, img.naturalHeight); };
  img.onerror = () => { $('shutter').disabled = false; toast('Deze foto kon niet geopend worden'); };
  img.src = URL.createObjectURL(blob);
}
$('pfile').onchange = $('pcam').onchange = e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (f) openImage(f);
};

/* ---------- hoes herkennen met AI (eigen sleutel, alleen op dit toestel) ---------- */
const aiKey = () => store.get('aiKey', '');
function renderSettings(msg, cls){
  const st = $('keyState');
  st.className = 'keystate ' + (cls || (aiKey() ? 'ok' : ''));
  st.textContent = msg || (aiKey() ? `✓ AI-herkenning staat aan (${provider(aiKey()) === 'gemini' ? 'Google Gemini' : 'Anthropic Claude'})` : 'AI-herkenning staat uit (geen sleutel)');
  $('q-key').value = '';
  $('keyDel').hidden = !aiKey();
}
// Welke dienst? Anthropic-sleutels beginnen met 'sk-ant-'; al het andere behandelen we als Google-sleutel.
const provider = k => /^sk-ant-/.test(k) ? 'claude' : 'gemini';
const errMsg = (status, m) => /API key not valid|invalid.*key|API_KEY_INVALID/i.test(m) || status === 401 ? 'de sleutel is ongeldig (' + m + ')'
  : status === 403 ? 'geen toegang (' + m + ')'
  : status === 429 ? 'limiet bereikt (' + m + ')'
  : status === 402 || /credit|balance/i.test(m) ? 'het tegoed is op' : m;

async function claudeCall(key, content, maxTokens){
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json',
               'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: maxTokens, messages: [{ role: 'user', content }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errMsg(r.status, j.error?.message || 'fout ' + r.status));
  return (j.content || []).map(c => c.text || '').join('');
}
const GM = 'https://generativelanguage.googleapis.com/v1beta/';
// Alle Gemini-modellen die deze sleutel mag gebruiken, in volgorde van voorkeur:
// eerst gewone Flash (nieuwste eerst), dan Flash-Lite, dan de rest. Spraak-, beeld- en video-modellen slaan we over.
async function geminiModels(key){
  const r = await fetch(GM + 'models?pageSize=1000&key=' + encodeURIComponent(key));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errMsg(r.status, j.error?.message || 'fout ' + r.status));
  const names = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace('models/', ''))
    .filter(n => /gemini/.test(n) && !/tts|audio|live|image|imagen|veo|omni|embedding|transcribe|translate|research|robotics|computer/.test(n));
  const ver = n => +(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] || 0);
  const rank = n => /^gemini-[\d.]+-flash$/.test(n) ? 0 : /^gemini-flash-latest$/.test(n) ? 1 : /^gemini-[\d.]+-flash-lite$/.test(n) ? 2
    : /flash-lite/.test(n) ? 4 : /flash/.test(n) ? 3 : 5;
  return names.sort((a, b) => rank(a) - rank(b) || ver(b) - ver(a) || a.length - b.length);
}
// Probeer de modellen één voor één tot er een antwoordt; onthoud het werkende model.
async function geminiFindWorking(key, onTry){
  const list = await geminiModels(key);
  if (!list.length) throw new Error('deze sleutel heeft geen Gemini-modellen');
  let last;
  for (const m of list.slice(0, 8)) {
    onTry?.(m);
    try { await geminiCall(key, [{ text: 'Reply with OK' }], m); return m; }
    catch (e) { last = e; if (/ongeldig/.test(e.message)) throw e; }
  }
  throw last;
}
async function geminiCall(key, parts, model){
  model ||= store.get('aiModel', '') || await geminiFindWorking(key);
  const r = await fetch(`${GM}models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0 } })
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404 || r.status === 429 || r.status === 400) { if (store.get('aiModel', '') === model) store.set('aiModel', ''); }   // volgende keer opnieuw kiezen
  if (!r.ok) throw new Error(errMsg(r.status, j.error?.message || 'fout ' + r.status));
  return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
}
$('keyForm').onsubmit = async e => {
  e.preventDefault();
  const k = $('q-key').value.replace(/\s+/g, '').replace(/[.,;]+$/, '');   // spaties en een losse punt aan het eind weghalen
  if (!k) return renderSettings('Plak eerst een sleutel', 'bad');
  renderSettings('Sleutel testen…');
  try {
    if (provider(k) === 'gemini') {
      const model = await geminiFindWorking(k, m => renderSettings('Sleutel testen met ' + m + '…'));
      store.set('aiModel', model);
    } else await claudeCall(k, 'Reply with OK', 5);
    store.set('aiKey', k);
    renderSettings(`✓ Sleutel werkt (${provider(k) === 'gemini' ? 'Google Gemini, model ' + store.get('aiModel', '') : 'Anthropic Claude'}). AI-herkenning staat aan.`, 'ok');
  } catch (err) {
    const net = err instanceof TypeError;   // fetch kon de server niet bereiken
    renderSettings('Sleutel werkt niet: ' + (net ? 'geen verbinding met de AI-dienst (' + err.message + ')' : err.message), 'bad');
  }
};
$('keyDel').onclick = () => { store.set('aiKey', ''); store.set('aiModel', ''); renderSettings('Sleutel verwijderd'); };

function toJpeg(src, w, h, max = 1280){
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .85).split(',')[1];
}
const AI_PROMPT = 'This is a photo of a vinyl record sleeve, or the label in the middle of a record. Identify the release. ' +
  'Use the cover art, logos and any text. Reply with ONLY a JSON object, no other text: ' +
  '{"artist": "...", "album": "...", "sure": true|false}. Use the original artist and album title as released. ' +
  'If you cannot tell at all, reply {"artist": "", "album": "", "sure": false}.';
async function aiIdentify(src, w, h){
  const key = aiKey(), img = toJpeg(src, w, h);
  const txt = provider(key) === 'gemini'
    ? await geminiCall(key, [{ inline_data: { mime_type: 'image/jpeg', data: img } }, { text: AI_PROMPT }])
    : await claudeCall(key, [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img } }, { type: 'text', text: AI_PROMPT }], 300);
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const o = JSON.parse(m[0]); return o.album || o.artist ? o : null; } catch { return null; }
}
// zoek albums bij een bekende artiest + titel (van de AI)
async function albumSearch(artist, album){
  const tries = [];
  if (artist && album) {
    tries.push(`releasegroup:"${luceneEsc(album)}" AND artist:"${luceneEsc(artist)}"`);
    tries.push(`releasegroup:(${luceneEsc(album)}) AND artist:(${luceneEsc(artist)})`);
  }
  if (album) tries.push(`releasegroup:"${luceneEsc(album)}"`);
  if (artist) tries.push(`artist:"${luceneEsc(artist)}" AND primarytype:album`);
  for (const q of tries) {
    const d = await mb('release-group/?limit=24&query=' + encodeURIComponent(q));
    const rgs = d['release-groups'] || [];
    if (rgs.length) return rgs;
  }
  return [];
}

/* zoeken op losse woorden: albums (release-groups) waarvan titel of artiest overeenkomt */
async function coverSearch(text){
  // woorden van 5+ letters 'vaag' zoeken, zodat kleine leesfouten niet uitmaken
  // lange woorden ook 'vaag' en als begin van een woord zoeken (bijv. 'Disintegra' → Disintegration)
  const words = text.split(/\s+/).filter(Boolean).map(w => { const e = luceneEsc(w); return w.length >= 5 ? `${e} ${e}~1 ${e.toLowerCase()}*` : e; }).join(' ');
  if (!words) return;
  try {
    toast('Albums zoeken…', 20000);
    const q = `(releasegroup:(${words}) OR artist:(${words}) OR artistname:(${words}))`;
    const data = await mb('release-group/?limit=24&query=' + encodeURIComponent(q));
    $('status').hidden = true;
    const rgs = data['release-groups'] || [];
    if (!rgs.length) { toast('Niets gevonden. Pas de tekst aan of zoek op naam.', 5000); }
    lastResults = rgs; lastInfo = text; lastMode = 'rg';
    if (location.hash === '#/resultaten') route(); else go('#/resultaten');
  } catch (e) { toast('Zoeken mislukt: ' + e.message, 5000); }
}
$('ocrForm').onsubmit = e => { e.preventDefault(); coverSearch($('q-ocr').value.trim()); };
function renderRgResults(){
  $('q-ocr').value = lastInfo;
  $('resInfo').textContent = lastResults.length ? 'Tik op de juiste hoes:' : 'Geen albums gevonden. Pas de tekst hierboven aan.';
  $('rgResults').innerHTML = lastResults.map(g => `
    <button class="tile" data-rg="${esc(g.id)}">
      <img class="art" src="${rgUrl(g.id)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='icon.svg'">
      <b>${esc(g.title)}</b><small>${esc(artistName(g['artist-credit']))}</small>
      <small class="y">${esc([g['first-release-date']?.slice(0, 4), g['primary-type']].filter(Boolean).join(' · '))}</small>
    </button>`).join('');
  $('rgResults').querySelectorAll('.tile').forEach(b => b.onclick = () => openGroup(b.dataset.rg));
}
// Kies binnen een album de best passende uitgave: liefst officieel vinyl, en dan de oudste.
async function openGroup(rg){
  try {
    toast('Album openen…', 20000);
    const d = await mb(`release?release-group=${rg}&inc=media&limit=100`);
    $('status').hidden = true;
    const rels = (d.releases || []).filter(r => (r.media || []).some(m => m['track-count']));
    if (!rels.length) return toast('Van dit album is geen tracklijst bekend', 5000);
    const score = r => (isVinyl(r) ? 0 : 2) + (r.status === 'Official' ? 0 : 1);
    rels.sort((a, b) => score(a) - score(b) || (a.date || '9999').localeCompare(b.date || '9999'));
    go('#/album/' + rels[0].id);
  } catch (e) { toast('Openen mislukt: ' + e.message, 5000); }
}

/* ---------- scanner ---------- */
let stream = null, zxReader = null, scanning = false;
async function startScan(){
  const video = $('video'); scanning = true;
  $('scanMsg').textContent = 'Houd de streepjescode binnen het kader…';
  const done = code => {
    if (!scanning) return;
    scanning = false;
    navigator.vibrate?.(80);
    stopScan();
    history.replaceState(null, '', '#/');       // scanner niet in de terug-geschiedenis houden
    depth = Math.max(0, depth - 1);
    route();
    searchBarcode(code);
  };
  try {
    let native = false;
    if ('BarcodeDetector' in window) {
      const f = await BarcodeDetector.getSupportedFormats().catch(() => []);
      native = f.includes('ean_13');
    }
    if (native) {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } });
      video.srcObject = stream; await video.play();
      const det = new BarcodeDetector({ formats: ['ean_13','ean_8','upc_a','upc_e'] });
      while (scanning) {
        const codes = await det.detect(video).catch(() => []);
        if (codes.length) return done(codes[0].rawValue);
        await sleep(180);
      }
    } else {
      const hints = new Map();
      hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS,
        [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E]);
      hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      zxReader = new ZXing.BrowserMultiFormatReader(hints, 250);
      await zxReader.decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } }, video,
        res => { if (res) done(res.getText()); });
    }
  } catch (e) {
    console.error(e);
    $('scanMsg').innerHTML = e.name === 'NotAllowedError'
      ? 'Geen toegang tot de camera. Geef de app toestemming in de instellingen, of zoek op naam.'
      : 'De camera kon niet starten (' + esc(e.message || e.name) + ').';
  }
}
function stopScan(){
  scanning = false;
  try { zxReader?.reset(); } catch {}
  zxReader = null;
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  const v = $('video'); if (v.srcObject) v.srcObject = null;
}

/* ---------- album ---------- */
const relCache = new Map();
async function getRelease(id){
  if (relCache.has(id)) return relCache.get(id);
  const r = await mb(`release/${id}?inc=recordings+artist-credits+labels+release-groups`);
  const tracks = [];
  const multi = (r.media || []).length > 1;
  (r.media || []).forEach((m, mi) => (m.tracks || []).forEach(t => {
    const letter = /^([A-Z])\d*$/i.exec(t.number || '')?.[1]?.toUpperCase();
    tracks.push({
      num: t.number || String(t.position),
      title: t.title || t.recording?.title,
      artist: artistName(t['artist-credit'] || r['artist-credit']),
      length: t.length || t.recording?.length || 0,
      group: letter ? 'Kant ' + letter : multi ? `${/vinyl/i.test(m.format||'') ? 'Plaat' : 'Schijf'} ${mi + 1}` : ''
    });
  }));
  const rel = { id, rg: r['release-group']?.id || '', raw: r, title: r.title, artist: artistName(r['artist-credit']), tracks,
    meta: [r.date?.slice(0, 4), r['label-info']?.[0]?.label?.name].filter(Boolean).join(' · ') };
  relCache.set(id, rel);
  return rel;
}
const fmtLen = ms => ms ? `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}` : '';

async function renderAlbum(id){
  $('tracks').innerHTML = spinner();
  $('aTitle').textContent = ''; $('aArtist').textContent = ''; $('aMeta').textContent = '';
  const cover = $('cover'); cover.className = 'art';
  cover.removeAttribute('src'); $('blur').style.backgroundImage = '';
  const rel = await getRelease(id);
  cover.dataset.rg = rel.rg; cover.dataset.size = 500;
  cover.onload = () => { if (!cover.src.endsWith('icon.svg')) $('blur').style.backgroundImage = `url("${cover.src}")`; };
  cover.onerror = () => window.artErr(cover);
  cover.src = coverUrl(id, 500);
  remember(rel.raw);
  $('title').textContent = rel.title;
  $('aTitle').textContent = rel.title;
  $('aArtist').textContent = rel.artist;
  $('aMeta').textContent = rel.meta;
  let html = '', grp;
  rel.tracks.forEach((t, i) => {
    if (i === 0 || t.group !== grp) {
      if (i) html += '</div>';
      grp = t.group;
      html += `<div class="side">${esc(grp || 'Nummers')}</div><div class="tcard">`;
    }
    html += `<button class="track" data-i="${i}"><span class="n">${esc(t.num)}</span><span class="t">${esc(t.title)}</span><span class="d">${fmtLen(t.length)}</span></button>`;
  });
  if (html) html += '</div>';
  $('tracks').innerHTML = html || '<p class="note">Deze uitgave heeft geen tracklijst in MusicBrainz. Kies een andere uitgave of zoek op naam.</p>';
  $('tracks').querySelectorAll('.track').forEach(b => b.onclick = () => go(`#/tekst/${id}/${b.dataset.i}`));
  $('readAll').onclick = () => go('#/alles/' + id);
  // alvast de eerste teksten ophalen
  rel.tracks.slice(0, 3).forEach(t => getLyrics(t, rel).catch(() => {}));
}

/* ---------- songteksten ---------- */
const LR = 'https://lrclib.net/api/';
const lyrCache = new Map();
const clean = s => s.replace(/\s*[\(\[][^)\]]*[\)\]]/g, '').replace(/\s+-\s+.*$/, '').trim();

async function lrGet(params){
  const r = await fetch(LR + 'get?' + new URLSearchParams(params));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('LRCLIB gaf fout ' + r.status);
  return r.json();
}
async function lrSearch(params){
  const r = await fetch(LR + 'search?' + new URLSearchParams(params));
  if (!r.ok) return [];
  return r.json();
}
function pick(list, sec){
  const ok = list.filter(x => x.plainLyrics || x.instrumental);
  if (!ok.length) return null;
  if (sec) ok.sort((a, b) => Math.abs(a.duration - sec) - Math.abs(b.duration - sec));
  return ok[0];
}
function getLyrics(t, rel){
  const key = t.artist + '|' + t.title;
  if (!lyrCache.has(key)) lyrCache.set(key, (async () => {
    const sec = Math.round(t.length / 1000);
    const firstArtist = t.artist.split(/\s+(?:&|feat\.?|ft\.?|and|en|with|x)\s+|,\s*/i)[0];
    let hit = null;
    if (sec) hit = await lrGet({ artist_name: t.artist, track_name: t.title, album_name: rel.title, duration: sec });
    if (!hit?.plainLyrics && !hit?.instrumental) hit = pick(await lrSearch({ track_name: t.title, artist_name: t.artist }), sec);
    if (!hit && clean(t.title) !== t.title) hit = pick(await lrSearch({ track_name: clean(t.title), artist_name: firstArtist }), sec);
    if (!hit && firstArtist !== t.artist) hit = pick(await lrSearch({ track_name: t.title, artist_name: firstArtist }), sec);
    if (!hit) hit = pick(await lrSearch({ q: clean(t.title) + ' ' + firstArtist }), sec);
    return hit;
  })().catch(e => { lyrCache.delete(key); throw e; }));
  return lyrCache.get(key);
}
function songHtml(t, hit){
  const q = encodeURIComponent(`${t.artist} ${t.title} songtekst`);
  const body = !hit
    ? `<p class="note">Voor dit nummer is geen songtekst gevonden. <a href="https://www.google.com/search?q=${q}" target="_blank" rel="noopener">Zoek op internet</a></p>`
    : hit.instrumental && !hit.plainLyrics
      ? `<p class="note">Dit is een instrumentaal nummer, zonder tekst.</p>`
      : `<p class="lyr">${esc(hit.plainLyrics)}</p>`;
  return songHead(t) + body;
}
let curRelId = '', curRg = '';
const songHead = t => `<div class="songhead"><img class="art" src="${coverUrl(curRelId)}" data-rg="${esc(curRg)}" alt="" onerror="artErr(this)"><div><h2>${esc(t.title)}</h2><p>${esc(t.num)} · ${esc(t.artist)}</p></div></div>`;

async function renderLyrics(id, i){
  const box = $('lyricsBox'); box.innerHTML = spinner();
  $('v-lyrics').querySelector('.pager').hidden = false;
  const rel = await getRelease(id);
  curRelId = id; curRg = rel.rg;
  const t = rel.tracks[i];
  if (!t) return location.replace('#/album/' + id);
  $('title').textContent = rel.title;
  const nav = (btn, j, word) => {
    const n = rel.tracks[j];
    btn.innerHTML = n ? `<small>${word}</small><span>${esc(n.title)}</span>` : '';
    btn.disabled = !n;
    btn.style.visibility = rel.tracks[j] ? 'visible' : 'hidden';
    btn.onclick = () => swap(`#/tekst/${id}/${j}`);   // bladeren vervangt, zodat 'terug' naar het album gaat
  };
  nav($('prev'), i - 1, '‹ Vorige'); nav($('next'), i + 1, 'Volgende ›');
  let hit; try { hit = await getLyrics(t, rel); }
  catch (e) { box.innerHTML = songHead(t) + `<p class="note">De songtekst kon niet geladen worden (${esc(e.message)}). Controleer de internetverbinding.</p>`; return; }
  if (location.hash !== `#/tekst/${id}/${i}`) return;
  box.innerHTML = songHtml(t, hit);
  if (rel.tracks[i + 1]) getLyrics(rel.tracks[i + 1], rel).catch(() => {});
}

async function renderAll(id){
  const box = $('lyricsBox');
  $('v-lyrics').querySelector('.pager').hidden = true;
  box.innerHTML = spinner();
  const rel = await getRelease(id);
  curRelId = id; curRg = rel.rg;
  $('title').textContent = rel.title;
  box.innerHTML = rel.tracks.map((t, i) => `<div class="song" id="s${i}">${songHead(t)}${spinner()}</div>`).join('');
  const here = location.hash;
  for (let i = 0; i < rel.tracks.length; i++) {
    if (location.hash !== here) return;
    const t = rel.tracks[i], el = $('s' + i);
    try { el.innerHTML = songHtml(t, await getLyrics(t, rel)); }
    catch (e) { el.innerHTML = songHead(t) + `<p class="note">Niet geladen (${esc(e.message)}).</p>`; }
  }
}

/* ---------- lettergrootte ---------- */
let fs = store.get('fontSize', 19);
const applyFs = () => document.documentElement.style.setProperty('--fs', fs + 'px');
applyFs();
$('fsUp').onclick = () => { fs = Math.min(34, fs + 2); applyFs(); store.set('fontSize', fs); };
$('fsDown').onclick = () => { fs = Math.max(14, fs - 2); applyFs(); store.set('fontSize', fs); };

/* ---------- scherm aan houden tijdens het lezen ---------- */
let lock = null, wantLock = false;
async function keepAwake(){ wantLock = true; try { lock ??= await navigator.wakeLock?.request('screen'); lock?.addEventListener('release', () => lock = null); } catch {} }
function releaseAwake(){ wantLock = false; lock?.release().catch(() => {}); lock = null; }
document.addEventListener('visibilitychange', () => { 
  if (document.visibilityState === 'hidden') { stopPhoto(); return stopScan(); }
  if (wantLock) keepAwake();
  if (location.hash === '#/scan' && !scanning) startScan();
  if (location.hash === '#/foto' && !pstream && !ocrBusy) startPhoto();
});

route();
}
