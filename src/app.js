import '../assets/js/common.mjs?v=2dfaa122f3';
import {
  brandRank,
  modelDistance,
  sameDimensions,
  physicalMatch,
  sameGlassByDimensions,
  strictProbableMatch,
  sortCandidates,
  modelCodeScore,
  safeCandidates,
} from './matching.mjs?v=30b5180c61';
import { normalizeQuery as norm, scoreModel } from './search.mjs?v=63d5b8bc26';
import { phoneHash, modelIndexFromHash, migrateStoredVotes } from './model-identity.mjs?v=267d62bb14';
{
  const loadJSON = async (path) => {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Nu s-a putut încărca ${path} (${response.status})`);
    return response.json();
  };

  const [EMBEDDED_DATA, MODEL_CODES, IMAGE_FALLBACKS, IMAGE_MANIFEST] = await Promise.all([
    loadJSON('./data/models.json'),
    loadJSON('./data/model-codes.json'),
    loadJSON('./data/image-fallbacks.json'),
    loadJSON('./data/phone-images.json'),
  ]).catch((error) => {
    const panel = document.querySelector('#main');
    if (panel) {
      panel.setAttribute('aria-busy', 'false');
      panel.innerHTML =
        '<section class="load-error" role="alert"><h2>Catalogul nu s-a putut încărca.</h2><p>Verifică conexiunea la internet și încearcă din nou.</p><a href="./">Reîncarcă pagina</a></section>';
    }
    console.error('Încărcarea catalogului Magnet a eșuat.', error);
    throw error;
  });
  const EMBEDDED_BUNDLES = {};
  const $ = (s) => document.querySelector(s),
    main = $('#main'),
    q = $('#q');
  let D = [],
    SRC = {},
    GL = [],
    UID_INDEX = new Map(),
    evidencePromise = null,
    evidenceLoaded = false,
    brand = 'Toate',
    tab = 'cauta',
    section = new URLSearchParams(location.search).has('dashboard')
      ? 'dashboard'
      : new URLSearchParams(location.search).has('plan')
        ? 'home'
        : location.hash === '#home'
          ? 'home'
          : location.hash === '#guide'
            ? 'guide'
            : /^#(power|auto|wireless|service)$/.test(location.hash)
              ? location.hash.slice(1)
              : location.hash
                ? 'compare'
                : 'start',
    limit = 60;
  // ?embed: only the dashboard, without the site chrome (used inside the /vanzari app).
  if (new URLSearchParams(location.search).has('embed')) document.documentElement.classList.add('embed');
  // One entry point: the standalone dashboard now lives inside the /vanzari app.
  if (new URLSearchParams(location.search).has('dashboard') && !new URLSearchParams(location.search).has('embed'))
    location.replace('vanzari/#sales');
  let compareIds = [null, null, null],
    compareValues = ['', '', ''],
    compareErrors = ['', '', ''];
  const BR = ['Toate', 'Apple', 'Samsung', 'Xiaomi', 'Oppo', 'Realme', 'Honor', 'Huawei', 'OnePlus'];

  const B = EMBEDDED_BUNDLES,
    PX =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="126"><rect x="6" y="3" width="48" height="120" rx="9" fill="none" stroke="#c9c6bd" stroke-width="3"/></svg>'
      );
  // Model-specific photos with fallback URLs; check successful loading before adding new models.
  const EXTRA_IMAGES = { ...IMAGE_FALLBACKS };
  for (const [uid, record] of Object.entries(IMAGE_MANIFEST.images || {})) {
    const prior = EXTRA_IMAGES[uid],
      list = Array.isArray(prior) ? prior : prior ? [prior] : [];
    EXTRA_IMAGES[uid] = [record.file, ...list].filter((url, index, all) => all.indexOf(url) === index);
  }
  const bundleCache = {};
  const bundle = (k) => {
    if (B[k]) return Promise.resolve(B[k]);
    if (!bundleCache[k])
      bundleCache[k] = loadJSON(`./assets/image-bundles/${k}.json`)
        .then((a) => (B[k] = a))
        .catch(() => []);
    return bundleCache[k];
  };
  const imageUrls = (id, model) => {
    const uid = D[model]?.[19],
      record = IMAGE_MANIFEST.images?.[uid],
      ex = EXTRA_IMAGES[uid],
      extras = Array.isArray(ex) ? ex : ex ? [ex] : [];
    return (id >= 0 ? bundle(Math.floor(id / 50)).then((a) => a[id % 50] || null) : Promise.resolve(null)).then(
      (primary) =>
        [record?.file, primary, ...extras.filter((url) => url !== record?.file)].filter(
          (u, i, a) => u && a.indexOf(u) === i
        )
    );
  };
  const loadImage = (el, id, model) =>
    imageUrls(id, model).then((urls) => {
      let n = 0;
      const next = () => {
        if (n >= urls.length) {
          if (el.tagName === 'IMG') el.src = PX;
          else el.style.backgroundImage = 'url("' + PX + '")';
          return;
        }
        const url = urls[n++],
          probe = new Image();
        probe.referrerPolicy = 'no-referrer';
        probe.onload = () => {
          if (el.tagName === 'IMG') el.src = url;
          else el.style.backgroundImage = 'url("' + url + '")';
        };
        probe.onerror = next;
        probe.src = url;
      };
      next();
    });
  const getImg = (id, model) => imageUrls(id, model).then((a) => a[0] || PX);
  const io = new IntersectionObserver(
    (es) => {
      for (const e of es) {
        if (!e.isIntersecting) continue;
        const el = e.target;
        io.unobserve(el);
        const id = +el.dataset.id,
          model = +el.dataset.model;
        el.removeAttribute('data-id');
        loadImage(el, id, model);
      }
    },
    { rootMargin: '400px' }
  );
  const hydrate = (root) => root.querySelectorAll('[data-id]').forEach((el) => io.observe(el));
  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const camIco = {
    'Pe ecran': '● cameră pe ecran',
    Picătură: '▼ cameră picătură',
    'Breton (notch iPhone)': '▀ breton iPhone',
    'Fără decupaj (pop-up/ramă)': '○ fără decupaj',
    Necunoscută: 'cameră necunoscută',
  };
  const camTxt = {
    'Pe ecran': 'pe ecran (gaură)',
    Picătură: 'picătură',
    'Breton (notch iPhone)': 'breton iPhone',
    'Fără decupaj (pop-up/ramă)': 'fără decupaj',
    Necunoscută: 'necunoscută',
  };
  const MK = { Global: '🌍 Global / Europa', India: '🇮🇳 doar India', Coreea: '🇰🇷 doar Coreea' };
  const camSym = {
    'Pe ecran': '●',
    Picătură: '▼',
    'Breton (notch iPhone)': '▀',
    'Fără decupaj (pop-up/ramă)': '○',
    Necunoscută: '?',
  };
  const name = (m) => m[0] + ' ' + m[1];
  const titleName = (m) =>
    isFilm(m) ? m[0] + ' ' + m[1].replace(/\s+[–—-]\s+ecran (?:interior|exterior) \(peliculă\)$/i, '') : name(m);
  const isFilm = (m) => !!m && m[17] === 'film';
  const setHeroMode = (on) => {
    document.querySelector('.hero h1').innerHTML = on
      ? 'Ce folie de protecție se potrivește <em>ecranului pliabil?</em>'
      : 'Ce sticlă s-ar potrivi <em>telefonului?</em>';
    document.querySelector('.brandline').innerHTML = '<img class="logo" src="./assets/magnet-logo.jpg" alt="">MAGNET';
    q.placeholder = on ? 'ex: Galaxy Z Fold, Galaxy Z Flip' : 'ex: SM-G988B, A13, Note 13 Pro, iPhone 13';
    q.setAttribute('aria-label', on ? 'Caută model pliabil' : 'Caută model sau cod');
  };
  const euMarket = (m) => !!m && (m[14] === 'Global' || m[14] === 'Europa');
  const brandAllowed = (m) => brand === 'Toate' || m[0] === brand;
  const short = (m) => m[1].split(' / ')[0];
  const key = (m) => norm(name(m)).replace(/ /g, '');
  let DBX = null,
    UID = null,
    CANW = null,
    TI = {},
    TC = {};
  const LOCAL_VOTE_KEY = 'magnet.probe.v1',
    LOCAL_VOTER_KEY = 'magnet.voter.v1';
  const LOCAL_FAVORITES_KEY = 'magnet.favorites.v1',
    LOCAL_RECENTS_KEY = 'magnet.recents.v1';
  const makeVoterId = () => `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let LOCAL_ID = makeVoterId(),
    LOCAL_VOTES = [];
  try {
    LOCAL_ID = localStorage.getItem(LOCAL_VOTER_KEY) || LOCAL_ID;
    localStorage.setItem(LOCAL_VOTER_KEY, LOCAL_ID);
    const saved = JSON.parse(localStorage.getItem(LOCAL_VOTE_KEY) || '[]');
    LOCAL_VOTES = Array.isArray(saved) ? saved : [];
    for (const x of LOCAL_VOTES) if (!x.by) x.by = LOCAL_ID;
  } catch (e) {}
  function readSavedModels(key, max) {
    try {
      const items = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(items)
        ? [...new Set(items.filter((uid) => typeof uid === 'string' && /^m_[a-f0-9]{12}$/.test(uid)))].slice(0, max)
        : [];
    } catch (e) {
      return [];
    }
  }
  let FAVORITES = readSavedModels(LOCAL_FAVORITES_KEY, 40),
    RECENTS = readSavedModels(LOCAL_RECENTS_KEY, 8);
  function saveModelLists() {
    try {
      localStorage.setItem(LOCAL_FAVORITES_KEY, JSON.stringify(FAVORITES));
      localStorage.setItem(LOCAL_RECENTS_KEY, JSON.stringify(RECENTS));
    } catch (e) {}
  }
  function rememberRecent(i) {
    const uid = D[i]?.[19];
    if (!uid) return;
    RECENTS = [uid, ...RECENTS.filter((item) => item !== uid)].slice(0, 8);
    saveModelLists();
  }
  function favoriteButton(m) {
    const saved = FAVORITES.includes(m[19]);
    return `<div class="detail-actions"><button class="favorite-toggle" id="favorite-toggle" aria-pressed="${saved}" aria-label="${saved ? 'Elimină din favorite' : 'Adaugă la favorite'}">${saved ? '★ În favorite' : '☆ Adaugă la favorite'}</button><span>Salvat doar în acest browser</span></div>`;
  }
  function savedModelSections() {
    const favorites = FAVORITES.filter((uid) => UID_INDEX.has(uid)),
      recents = RECENTS.filter((uid) => UID_INDEX.has(uid));
    if (!favorites.length && !recents.length) return '';
    const modelRows = (items) =>
      items
        .map((uid) => {
          const i = UID_INDEX.get(uid);
          return `<div class="saved-item">${row(i)}${items === favorites ? `<button class="saved-remove" data-remove-favorite="${uid}" aria-label="Elimină ${esc(titleName(D[i]))} din favorite" title="Elimină din favorite">×</button>` : ''}</div>`;
        })
        .join('');
    return `<section class="saved-models"><p class="saved-note">Favoritele și modelele consultate recent se păstrează doar în acest browser.</p>${favorites.length ? `<section class="sec saved-section"><header><h3>Favorite</h3><span class="n">${favorites.length}</span></header><div class="saved-list">${modelRows(favorites)}</div></section>` : ''}${recents.length ? `<section class="sec saved-section"><header><h3>Consultate recent</h3><span class="n">${recents.length}</span><button class="saved-clear" id="clear-recents">Șterge istoricul</button></header><div class="saved-list">${modelRows(recents)}</div></section>` : ''}</section>`;
  }
  function toggleFavorite(i) {
    const uid = D[i]?.[19];
    if (!uid) return;
    if (FAVORITES.includes(uid)) FAVORITES = FAVORITES.filter((item) => item !== uid);
    else FAVORITES = [uid, ...FAVORITES].slice(0, 40);
    saveModelLists();
    if (main.classList.contains('det')) renderDetail(i, false, true);
    else render();
  }
  function removeFavorite(uid) {
    FAVORITES = FAVORITES.filter((item) => item !== uid);
    saveModelLists();
    render();
  }
  const tkey = (a, b) => Math.min(a, b) + '_' + Math.max(a, b);
  function voteModelIndex(ref) {
    return Number.isInteger(ref) ? ref : UID_INDEX.get(ref);
  }
  function refreshVotes() {
    TI = {};
    TC = {};
    for (const x of LOCAL_VOTES) {
      const a = voteModelIndex(x.a),
        b = voteModelIndex(x.b);
      if (!D[a] || !D[b] || a === b) continue;
      const k = tkey(a, b),
        c = TC[k] || (TC[k] = { ok: 0, no: 0, mine: null });
      c[x.ok ? 'ok' : 'no']++;
      if (x.by === LOCAL_ID) c.mine = !!x.ok;
    }
    for (const k in TC) {
      const c = TC[k],
        v = c.ok > c.no ? 'ok' : c.no > c.ok ? 'no' : null;
      if (!v) continue;
      const [a, b] = k.split('_').map(Number);
      (TI[a] || (TI[a] = new Map())).set(b, v);
      (TI[b] || (TI[b] = new Map())).set(a, v);
    }
  }

  const lv = (m, l) => {
    const t = TI[m.ix];
    if (l === 'P') {
      const confirmed = new Set(lv(m, 'C').map((x) => x[0]));
      return D.filter(
        (n) =>
          n !== m &&
          physicalMatch(m, n) &&
          !confirmed.has(n.ix) &&
          !(t && (t.get(n.ix) === 'no' || t.get(n.ix) === 'ok'))
      )
        .sort((a, b) => brandRank(a, m) - brandRank(b, m) || modelDistance(m, a) - modelDistance(m, b))
        .map((n) => [n.ix, 'P']);
    }
    const r = m[10].filter(
      (x) =>
        x[1] === 'C' &&
        euMarket(D[x[0]]) &&
        (physicalMatch(m, D[x[0]]) || sameGlassByDimensions(m, D[x[0]])) &&
        !(t && t.get(x[0]) === 'no')
    );
    const seen = new Set(r.map((x) => x[0]));
    for (const n of D)
      if (n !== m && sameGlassByDimensions(m, n) && !seen.has(n.ix) && !(t && t.get(n.ix) === 'no')) {
        r.push([n.ix, 'G']);
        seen.add(n.ix);
      }
    if (t)
      for (const [j, v] of t)
        if (
          v === 'ok' &&
          D[j] &&
          euMarket(D[j]) &&
          (physicalMatch(m, D[j]) || sameGlassByDimensions(m, D[j])) &&
          !seen.has(j)
        ) {
          r.push([j, 'C']);
          seen.add(j);
        }
    return r;
  };
  const lvNo = (m) => {
    const t = TI[m.ix];
    return t ? [...t].filter((x) => x[1] === 'no').map((x) => [x[0], 'N']) : [];
  };
  const sugg = (m) => {
    const excluded = new Set([...lv(m, 'C'), ...lv(m, 'P')].map((x) => x[0]));
    for (const index of TI[m.ix]?.keys() || []) excluded.add(index);
    return safeCandidates(m, D.filter(euMarket), excluded)
      .slice(0, 8)
      .map((n) => [
        n.ix,
        `Corp exterior: lungime ${deltaVal(n[4] - m[4])} mm, lățime ${deltaVal(n[5] - m[5])} mm; ecran ${Math.abs(n[3] - m[3]).toFixed(2)}″; cameră identică`,
      ]);
  };
  function vbar(i, j) {
    const c = TC[tkey(i, j)] || { ok: 0, no: 0, mine: null };
    const st =
      c.ok || c.no
        ? `<span class="vs" title="Probe salvate local">Probe local: <b class="g">✓${c.ok}</b> <b class="r">✗${c.no}</b></span>`
        : '';
    return `<div class="vbar">${st}<span class="vbs"><button class="vb ok${c.mine === true ? ' on' : ''}" data-a="${i}" data-b="${j}" data-v="1">✓ Merge</button><button class="vb no${c.mine === false ? ' on' : ''}" data-a="${i}" data-b="${j}" data-v="0">✗ Nu merge</button></span></div>`;
  }
  const cw = (i, j, html) => `<div class="cw">${html}${vbar(i, j)}</div>`;
  const ensureEvidence = (i) => {
    if (evidenceLoaded) return Promise.resolve();
    if (!evidencePromise)
      evidencePromise = loadJSON('./data/compatibility-evidence.json').then((data) => {
        SRC = Object.fromEntries(
          Object.entries(data.pairs).map(([pair, ids]) => [pair, ids.map((id) => data.texts[id])])
        );
        evidenceLoaded = true;
      });
    return evidencePromise.then(() => {
      if (CUR === i) renderDetail(i, false, true);
    });
  };
  const src = (a, b) => {
    if (!D[a] || !D[b]) return [];
    return SRC[[D[a][19], D[b][19]].sort().join(',')] || [];
  };
  const sub = (m) =>
    isFilm(m)
      ? `${m[18] === 'interior' ? 'Ecran interior' : 'Ecran exterior'} · peliculă · ${m[3]}" · ${m[2]}`
      : [
          m[14] && m[14] !== 'Global' ? MK[m[14]] : '',
          m[3] ? m[3] + '"' : '',
          (camIco[m[6]] || m[6]) + (m[3] ? '' : ' (estimat)'),
          m[2] || 'din catalog Mietubl',
        ]
          .filter(Boolean)
          .join(' · ');
  function pill(m) {
    if (isFilm(m) || m[16] === 'curbat') return '<span class="pill p">Protecție - Folie hydrogel</span>';
    const c = lv(m, 'C').length,
      p = lv(m, 'P').length;
    return c
      ? `<span class="pill c">✓ ${c} confirmat${c === 1 ? '' : 'e'}</span>`
      : p
        ? `<span class="pill p">${p} potriviri de probat</span>`
        : `<span class="pill n">Fără alternativă</span>`;
  }
  const brandMarks = {
    Apple: 'apple',
    Samsung: 'samsung',
    Xiaomi: 'xiaomi',
    Oppo: 'oppo',
    Realme: 'realme',
    Honor: 'honor',
    Huawei: 'huawei',
    OnePlus: 'oneplus',
  };
  const BRAND_LOGOS = {
    apple: './assets/brands/apple.svg',
    samsung: './assets/brands/samsung.svg',
    xiaomi: './assets/brands/xiaomi.svg',
    oppo: './assets/brands/oppo.svg',
    realme: './assets/brands/realme.svg',
    honor: './assets/brands/honor.svg',
    huawei: './assets/brands/huawei.svg',
    oneplus: './assets/brands/oneplus.svg',
  };
  const brandIcon = (m) => {
    const key = brandMarks[m[0]];
    return key
      ? `<img class="brand-icon brand-${key}" src="${BRAND_LOGOS[key]}" alt="" aria-hidden="true" loading="lazy">`
      : `<span class="brand-icon" aria-hidden="true">${esc(
          String(m[0] || '?')
            .slice(0, 1)
            .toUpperCase()
        )}</span>`;
  };
  const brandStamp = (m) =>
    `<span class="brand-corner" aria-label="${esc(m[0])}" title="${esc(m[0])}">${brandIcon(m)}</span>`;
  function row(i) {
    const m = D[i];
    return `<button class="row" data-i="${i}" data-tip="${i}"><span class="pic"><img src="${PX}" data-id="${m[7]}" data-model="${i}" alt="Telefon ${esc(titleName(m))}"></span><span><b>${esc(titleName(m))}</b>${m[16] === 'curbat' ? '<span class="cvb">CURBAT</span>' : ''}<small>${esc(sub(m))}</small></span>${pill(m)}${brandStamp(m)}</button>`;
  }
  const deltaVal = (n) => {
    const a = Math.abs(n);
    if (a < 0.005) return '0.0';
    const places = a < 0.1 ? 2 : 1;
    return (n > 0 ? '+' : '−') + a.toFixed(places);
  };
  function cameraDeltaText(base, candidate) {
    const first = camTxt[base[6]] || base[6] || 'necunoscută',
      second = camTxt[candidate[6]] || candidate[6] || 'necunoscută';
    return first === second ? `cameră identică: ${first}` : `cameră ${first} → ${second}`;
  }
  const deltaText = (base, candidate) =>
    `Diferență ${isFilm(base) ? 'ecran' : 'față de telefon'}: lungime ${deltaVal(candidate[4] - base[4])} mm · lățime ${deltaVal(candidate[5] - base[5])} mm${isFilm(base) ? '' : ` · ${cameraDeltaText(base, candidate)}`}`;

  const orderedCandidates = (base, items) => sortCandidates(base, items, D);

  function card(i, badge, why, cls, when, delta) {
    const m = D[i];
    cls =
      cls ||
      (badge.includes('Confirmat') || badge.startsWith('✓')
        ? 'b-c'
        : badge === 'Probabil' || badge === 'De verificat'
          ? 'b-p'
          : 'b-z');
    return `<button class="card" data-i="${i}" data-tip="${i}"><span class="ph"><img src="${PX}" data-id="${m[7]}" data-model="${i}" alt="Telefon ${esc(titleName(m))}"></span><span class="tx"><span class="card-status"><span class="badge ${cls}">${badge}</span>${brandStamp(m)}</span><b>${esc(titleName(m))}</b>${m[16] === 'curbat' ? '<span class="cvb">CURBAT</span>' : ''}<small>${esc(sub(m))}</small>${delta ? `<span class="delta">${esc(delta)}</span>` : ''}${why ? `<span class="why">${esc(why)}</span>` : ''}${when ? `<span class="when">Lansat: ${esc(when)}</span>` : ''}</span></button>`;
  }
  const compareLabel = (m) => `${name(m)}${isFilm(m) ? ` — ecran ${m[18]}` : ''}`;
  let compareOptionsCache = '';
  function resolveCompareModel(value) {
    const wanted = norm(value.trim());
    if (!wanted) return -1;
    let i = D.findIndex(
      (m) => euMarket(m) && [compareLabel(m), name(m), titleName(m)].some((label) => norm(label) === wanted)
    );
    if (i >= 0) return i;
    const code = value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (code) {
      i = D.findIndex(
        (m) =>
          euMarket(m) &&
          (MODEL_CODES.models[m[19]] || []).some(
            (item) =>
              String(item)
                .toLowerCase()
                .replace(/[^a-z0-9]/g, '') === code
          )
      );
      if (i >= 0) return i;
    }
    return -1;
  }
  function closestCompareModels(base) {
    if (!base) return [];
    const pool = D.filter(
      (m) =>
        euMarket(m) &&
        m.ix !== base.ix &&
        isFilm(m) === isFilm(base) &&
        (!isFilm(base) || m[18] === base[18]) &&
        m[3] > 0 &&
        m[4] > 0 &&
        m[5] > 0
    );
    const order =
        base[0] === 'Samsung'
          ? ['Samsung', 'Xiaomi']
          : base[0] === 'Xiaomi'
            ? ['Xiaomi', 'Samsung']
            : base[0] === 'Apple'
              ? ['Apple', 'Samsung', 'Xiaomi']
              : ['Samsung', 'Xiaomi', base[0]],
      fitRank = (m) => (isFilm(base) ? 0 : sameGlassByDimensions(base, m) ? 0 : strictProbableMatch(base, m) ? 1 : 2),
      fitThenNewest = (a, b) => {
        const tier = fitRank(a) - fitRank(b);
        if (tier) return tier;
        const distance = modelDistance(base, a) - modelDistance(base, b);
        return fitRank(a) === 2 ? distance || b[2] - a[2] : b[2] - a[2] || distance;
      };
    const selected = [];
    for (const preferred of order) {
      const candidate = pool.filter((m) => m[0] === preferred && !selected.includes(m)).sort(fitThenNewest)[0];
      if (candidate) selected.push(candidate);
    }
    for (const candidate of pool.sort((a, b) => brandRank(a, base) - brandRank(b, base) || fitThenNewest(a, b)))
      if (selected.length < 2 && !selected.includes(candidate)) selected.push(candidate);
    return selected.slice(0, 2).map((m) => m.ix);
  }
  const compareDimensionText = (m) => {
    const a = isFilm(m) ? m[8] : m[4],
      b = isFilm(m) ? m[9] : m[5];
    return a > 0 && b > 0 ? `${a} × ${b} mm` : 'Nu sunt publicate în catalog';
  };
  const compareDimensionLabel = (m) => (isFilm(m) ? 'Dimensiune ecran' : 'Corp exterior');
  function compareVerdict(base, candidate) {
    if (isFilm(base) || isFilm(candidate)) return 'Folii pentru aceeași zonă a ecranului — verifică modelul exact';
    if (base[16] === 'curbat' || candidate[16] === 'curbat') return 'Ecran curbat — recomandată folie hydrogel';
    if (sameGlassByDimensions(base, candidate)) return 'Potrivire strânsă după dimensiuni și cameră';
    if (strictProbableMatch(base, candidate)) return 'În limitele Magnet — probă fizică recomandată';
    return 'Cele mai apropiate după prioritizarea brandului — verifică fizic';
  }
  function compareMetric(m, base, index) {
    const dims = compareDimensionText(m),
      delta = index && base ? ` · ${deltaText(base, m).replace('Diferență față de telefon: ', '')}` : '';
    return `<div class="compare-metric compare-dimensions"><small>${compareDimensionLabel(m)}</small><b>${esc(dims)}</b>${delta ? `<span>${esc(delta)}</span>` : ''}</div>`;
  }
  function compareCard(index) {
    const id = compareIds[index],
      m = D[id];
    if (!m)
      return `<article class="compare-phone is-empty"><span class="compare-empty-icon">${index + 1}</span><b>${index === 0 ? 'Alege modelul de referință' : 'Modelul apropiat va apărea aici'}</b><small>${index === 0 ? 'Scrie numele sau codul în câmpul de mai sus.' : 'Poți selecta alt model din câmpul de deasupra.'}</small></article>`;
    const base = D[compareIds[0]],
      role =
        index === 0
          ? 'Model de referință'
          : !base
            ? 'Model selectat manual'
            : m[0] === base[0]
              ? 'Cel mai apropiat din același brand'
              : `Cel mai apropiat ${m[0]}`,
      verdict =
        index === 0
          ? 'Punct de comparație'
          : base
            ? compareVerdict(base, m)
            : 'Alege modelul de referință pentru a vedea diferențele';
    return `<article class="compare-phone"><div class="compare-photo"><img src="${PX}" data-id="${m[7]}" data-model="${id}" alt="Vedere frontală ${esc(titleName(m))}"></div><div class="compare-copy"><span class="compare-role">${esc(role)}</span><div class="compare-brand">${brandIcon(m)}<span>${esc(m[0])}</span></div><h3>${esc(titleName(m))}</h3><p class="compare-sub">${esc(sub(m))}</p>${compareMetric(m, base, index)}${!isFilm(m) ? `<div class="compare-metric"><small>Diagonală</small><b>${m[3]}″</b></div>` : ''}<div class="compare-metric"><small>Cameră frontală</small><b>${esc(camTxt[m[6]] || m[6] || 'Necunoscută')}</b></div><div class="compare-metric"><small>Ecran</small><b>${m[16] === 'curbat' ? 'Curbat' : m[16] === 'plat' ? 'Plat' : isFilm(m) ? `Pliabil · ${m[18]}` : 'Necunoscut'}</b></div><div class="compare-verdict ${index === 0 ? 'base' : base && compareVerdict(base, m).startsWith('Potrivire strânsă') ? 'close' : ''}">${esc(verdict)}</div><button class="compare-open" type="button" data-open-model="${id}">Deschide fișa modelului →</button></div></article>`;
  }
  function renderCompare() {
    main.className = 'compare-page';
    if (!compareOptionsCache)
      compareOptionsCache = D.filter(euMarket)
        .map((m) => `<option value="${esc(compareLabel(m))}" label="${esc(`${m[0]} · ${sub(m)}`)}"></option>`)
        .join('');
    main.innerHTML = `<section class="compare-intro"><span class="guide-kicker">COMPARĂ TELEFOANE</span><h2>Vezi modelele unul lângă altul</h2><p>Alege primul model. Completăm automat cele mai apropiate două modele după brand și dimensiuni; poți schimba orice câmp.</p></section><div class="compare-fields">${[0, 1, 2].map((i) => `<label class="compare-field"><span>${i === 0 ? '1 · Model de referință' : `${i + 1} · ${compareIds[i] === null ? 'Model apropiat' : 'Model comparat'}`}</span><input class="compare-input${compareErrors[i] ? ' has-error' : ''}" data-compare-slot="${i}" list="compare-model-options" value="${esc(compareValues[i] || '')}" placeholder="ex: Galaxy A18, iPhone 17" autocomplete="off"><small class="compare-error">${esc(compareErrors[i] || 'Începe să scrii și selectează modelul din sugestii.')}</small></label>`).join('')}</div><datalist id="compare-model-options">${compareOptionsCache}</datalist><div class="compare-actions"><span>Comparația folosește modelele Global / Europa din catalog.</span><button type="button" id="compare-reset">Resetează</button></div>${compareIds[0] !== null ? `<section class="compare-results"><div class="compare-results-head"><h3>Comparație</h3><p>Dimensiunile sunt afișate în aceeași ordine; diferențele sunt raportate la primul model.</p></div><div class="compare-grid">${compareIds.map((_, i) => compareCard(i)).join('')}</div><p class="compare-note">Potrivirea calculată este o orientare, nu o confirmare de la producător. Verifică fizic sticla și decupajul înainte de aplicare.</p></section>` : `<section class="compare-results compare-start"><h3>Începe cu modelul clientului</h3><p>După ce îl alegi, vei vedea lângă el două variante apropiate, cu fotografia frontală, dimensiunile, camera și tipul ecranului.</p><div class="compare-grid">${compareIds.map((_, i) => compareCard(i)).join('')}</div></section>`}`;
  }
  function renderSearch() {
    setHeroMode(false);
    const toks = norm(q.value.trim()).split(' ').filter(Boolean);
    let idx = D.map((m, i) => i).filter((i) => euMarket(D[i]) && brandAllowed(D[i]));
    let ranked = [];
    if (toks.length) {
      ranked = idx
        .map((i) => [i, Math.max(scoreModel(D[i], toks), modelCodeScore(MODEL_CODES.models[D[i][19]] || [], toks))])
        .filter((x) => x[1] >= 0)
        .sort((a, b) => b[1] - a[1] || brandRank(D[a[0]]) - brandRank(D[b[0]]) || D[b[0]][2] - D[a[0]][2]);
      const base = ranked.length ? D[ranked[0][0]] : null;
      if (base)
        ranked.sort(
          (a, b) =>
            brandRank(D[a[0]], base) - brandRank(D[b[0]], base) ||
            b[1] - a[1] ||
            modelDistance(base, D[a[0]]) - modelDistance(base, D[b[0]])
        );
      idx = ranked.map((x) => x[0]);
    } else idx.sort((a, b) => brandRank(D[a]) - brandRank(D[b]) || D[b][2] - D[a][2]);
    let summary = '';
    if (toks.length && idx.length) {
      const m = D[idx[0]],
        C = lv(m, 'C'),
        P = lv(m, 'P'),
        names = (a) =>
          orderedCandidates(m, a)
            .slice(0, 18)
            .map((x) => {
              const n = D[x[0]];
              return `<button class="compat-link" data-i="${x[0]}">${esc(titleName(n))}<small class="compat-delta">${sameDimensions(m, n) ? 'Dimensiuni identice · ' : ''}${esc(deltaText(m, n))}</small></button>`;
            })
            .join('') + (a.length > 18 ? `<span class="compat-empty">și încă ${a.length - 18}</span>` : '');
      summary = `<section class="search-summary"><h3>${isFilm(m) ? 'Pelicule apropiate pentru' : 'Sticle compatibile pentru'} ${esc(titleName(m))}</h3>${C.length ? `<div class="compat-group"><p class="compat-group-title"><span class="compat-badge c">✓ Perechi confirmate</span></p><div class="compat-tags">${names(C)}</div></div>` : ''}${P.length ? `<div class="compat-group"><p class="compat-group-title"><span class="compat-badge p">! După dimensiuni — verifică fizic</span></p><div class="compat-tags">${names(P)}</div></div>` : ''}${sugg(m).length ? `<div class="compat-group"><p class="compat-group-title"><span class="compat-badge p">${isFilm(m) ? 'Pelicule apropiate după dimensiunea ecranului' : 'Cele mai apropiate după dimensiuni — de verificat fizic'}</span></p><div class="compat-tags">${names(sugg(m))}</div></div>` : !C.length && !P.length ? `<p class="compat-empty">Nu am găsit modele apropiate după dimensiuni.</p>` : ''}</section>`;
    }
    main.innerHTML = `${!toks.length ? savedModelSections() : ''}${toks.length && idx.length === 1 ? `<p class="hint"><b>1</b> model găsit</p>` : toks.length && idx.length ? `<p class="hint"><b>${idx.length}</b> modele găsite — cele mai potrivite apar primele</p>` : !idx.length ? `<p class="hint">Niciun model găsit. Încearcă fără 4G/5G sau doar cu numărul (ex: „a13“).</p>` : ''}${summary}${idx.length && toks.length ? '<h3 class="search-results-title">Modele găsite — apasă pentru fișa și detaliile modelului</h3>' : ''}<div class="list">${idx.slice(0, limit).map(row).join('')}</div>${idx.length > limit ? `<button class="more" id="more">Arată mai multe (${idx.length - limit})</button>` : ''}`;
  }
  function cutFig(i) {
    const m = D[i];
    return `<button type="button" class="cut-model" data-i="${i}" data-tip="${i}" title="${esc(titleName(m))}" aria-label="Deschide ${esc(name(m))}; corp ${m[4]} × ${m[5]} mm"><span class="z" data-id="${m[7]}" data-model="${i}"></span><span class="cut-label">${esc(short(m))}</span></button>`;
  }
  function renderFilmDetail(i, push = true, noScroll = false) {
    const m = D[i];
    CUR = i;
    main.className = 'det';
    setHeroMode(true);
    if (push) {
      rememberRecent(i);
      location.hash = phoneHash(D[i][19]);
    }
    const near = [
        ...new Map([...lv(m, 'C'), ...lv(m, 'P'), ...sugg(m)].map((candidate) => [candidate[0], candidate])).values(),
      ].filter((candidate) => isFilm(D[candidate[0]]) && D[candidate[0]][18] === m[18] && candidate[0] !== i),
      interior = m[18] === 'interior';
    const guidance = interior
      ? `<aside class="fold-guidance"><span class="ic" aria-hidden="true">!</span><div><strong>Folie hydrogel · ecran interior</strong><p>Păstrează folia preinstalată. Samsung recomandă înlocuirea la un service autorizat.</p><a href="https://www.samsung.com/us/support/answer/ANS10001589/" target="_blank" rel="noopener">Vezi recomandările Samsung ↗</a></div></aside>`
      : '<aside class="fold-guidance"><span class="ic" aria-hidden="true">!</span><div><strong>Folie hydrogel · ecran exterior</strong><p>Alege o folie decupată pentru modelul și ecranul exterior exact.</p></div></aside>';
    main.innerHTML = `<button class="back" id="back">← Înapoi la căutare</button>
    <article class="sheet"><div class="stage"><span class="hydrogel-badge">Protecție - Folie hydrogel</span><img src="${PX}" data-id="${m[7]}" data-model="${i}" alt="${esc(name(m))}"></div>
      <div class="info"><div class="brandtag">${esc(String(m[0]).toUpperCase())}</div><h2>${esc(titleName(m))}</h2>${favoriteButton(m)}
        <div class="specs"><span class="spec"><small>Ecran</small> ${m[3]}″</span><span class="spec"><small>Dimensiune ecran</small> ${m[8]} × ${m[9]} mm</span><span class="spec"><small>Protecție</small> Folie hydrogel · ${interior ? 'interior' : 'exterior'}</span><span class="spec"><small>An</small> ${m[2]}</span></div>
      </div>
    </article>${guidance}
    <section class="sec p"><header><h3>Pelicule apropiate după dimensiunea ecranului — de verificat</h3><span class="n">${near.length}</span></header><p>Acestea sunt doar candidate după diagonală, lățime și lungime. Nu sunt confirmări de compatibilitate. Verifică forma și pelicula exactă înainte de montare.</p><div class="gal">${near.length ? near.map((x) => cw(i, x[0], card(x[0], 'Protecție - Folie hydrogel', '', 'b-p', null, deltaText(m, D[x[0]])))).join('') : '<p class="hint">Nu avem alte ecrane pliabile cu dimensiuni suficient de apropiate.</p>'}</div></section>
    <section class="sec probe"><h3>Ai probat altă peliculă pe ${esc(titleName(m))}?</h3><div class="pr"><input id="prm" list="allm" placeholder="pelicula de la… (ex: alt model)"><button class="vb ok" id="pr1">✓ Se potrivește</button><button class="vb no" id="pr0">✗ Nu se potrivește</button></div><p class="hint" id="prmsg">Votul se salvează în acest browser și nu se sincronizează cu alți consultanți.</p><datalist id="allm">${D.filter(
      euMarket
    )
      .map((x) => `<option value="${esc(name(x))}">`)
      .join('')}</datalist></section>`;
    if (!noScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function renderDetail(i, push = true, noScroll = false) {
    if (!euMarket(D[i])) {
      CUR = null;
      renderSearch();
      return;
    }
    if (isFilm(D[i])) return renderFilmDetail(i, push, noScroll);
    CUR = i;
    main.className = 'det';
    const m = D[i],
      C = lv(m, 'C'),
      P = lv(m, 'P'),
      T = lv(m, 'T');
    setHeroMode(isFilm(m));
    if (push) {
      rememberRecent(i);
      location.hash = phoneHash(D[i][19]);
    }
    const near = [...C, ...P, ...sugg(m)].map((x) => x[0]);
    const v =
      m[16] === 'curbat'
        ? `<div class="verdict p"><span class="ic">!</span>Protecție - Folie hydrogel${C.length ? ` · aceeași sticlă la ${C.length} modele` : ''}${P.length ? ` · ${P.length} sticle de verificat` : ''}</div>`
        : C.length
          ? `<div class="verdict c"><span class="ic">✓</span>Aceeași sticlă confirmată la ${C.length} modele${C.some((x) => x[1] === 'G') ? ' · aplicată regula dimensiuni + cameră' : ''}</div>`
          : P.length
            ? `<div class="verdict p"><span class="ic">!</span>${P.length} alternative probabile — verifică înainte de aplicare</div>`
            : m[15]
              ? `<div class="verdict n"><span class="ic">!</span>Fără alternativă comună — sticlă dedicată acestui model</div>`
              : sugg(m).length
                ? `<div class="verdict n"><span class="ic">!</span>Fără alternativă confirmată — modelele apropiate de mai jos sunt doar de probat</div>`
                : `<div class="verdict n"><span class="ic">!</span>Fără alternativă compatibilă cunoscută</div>`;
    main.innerHTML = `<button class="back" id="back">← Înapoi la căutare</button>
  <article class="sheet"><div class="stage">${m[16] === 'curbat' || (!C.length && !P.length) ? '<span class="hydrogel-badge">Protecție - Folie hydrogel</span>' : ''}<img src="${PX}" data-id="${m[7]}" data-model="${i}" alt="${esc(name(m))}"></div>
   <div class="info"><div class="brandtag">${esc(m[0].toUpperCase())}</div><h2>${esc(m[1])}</h2>${favoriteButton(m)}
    <div class="specs"><span class="spec cam"><i>${camSym[m[6]] || ''}</i><small>Cameră</small> ${esc(camTxt[m[6]] || m[6])}${m[3] ? '' : ' (estimat)'}</span>${m[3] ? `<span class="spec"><small>Ecran</small> ${m[3]}″</span><span class="spec"><small>Corp exterior</small> ${m[4]} × ${m[5]} mm</span>` : `<span class="spec"><small>Dimensiuni</small> lipsă – din catalogul Mietubl</span>`}${m[8] ? `<span class="spec"><small>Ecran activ</small> ${m[8]} × ${m[9]} mm</span>` : ''}${m[2] ? `<span class="spec"><small>An</small> ${m[2]}</span>` : ''}${m[16] ? `<span class="spec${m[16] === 'curbat' ? ' cv' : ''}"><small>Ecran</small> ${m[16] === 'curbat' ? '⚠ CURBAT — doar sticlă 3D / UV' : 'plat'}</span>` : ''}${m[14] ? `<span class="spec${m[14] !== 'Global' ? ' mk' : ''}"><small>Piață</small> ${MK[m[14]]}</span>` : ''}</div>
    ${v}
    ${near.length ? `<div class="cmp"><h4>COMPARĂ DECUPAJUL CAMEREI ȘI COLȚURILE</h4><div class="cut">${cutFig(i)}${near.slice(0, 19).map(cutFig).join('')}</div></div>` : ''}
   </div></article>
  ${m[16] === 'curbat' ? `<section class="sec film-fallback"><header><h3>Protecție recomandată</h3></header><p>Ecranul curbat poate lăsa margini neacoperite cu sticlă plată. Folosește folie hydrogel decupată pentru modelul exact; verifică acoperirea marginilor și metoda de aplicare.</p></section>` : ''}
  ${
    C.length && sugg(m).length
      ? `<section class="sec p"><header><h3>Cele mai apropiate după dimensiuni — de verificat</h3><span class="n">${sugg(m).length}</span></header><p>Lista folosește diagonala, dimensiunile corpului și forma camerei. Verifică fizic înainte de aplicare.</p><div class="gal">${orderedCandidates(
          m,
          sugg(m)
        )
          .map((x) => cw(i, x[0], card(x[0], 'Cel mai apropiat', x[1], 'b-p', null, deltaText(m, D[x[0]]))))
          .join('')}</div></section>`
      : ''
  }
  ${
    !C.length
      ? `<section class="sec todo"><header><h3>Cele mai apropiate modele — verifică fizic</h3></header><ol class="steps">
   ${
     sugg(m).length
       ? `<li><b>Probează sticla celui mai apropiat model</b> (aceeași cameră, dimensiuni foarte apropiate):<div class="gal">${orderedCandidates(
           m,
           sugg(m)
         )
           .map((x) => cw(i, x[0], card(x[0], 'Cel mai apropiat', x[1], 'b-p', null, deltaText(m, D[x[0]]))))
           .join('')}</div></li>`
       : ''
   }
   ${P.length ? `<li><b>Probează modelele „Probabil”</b> de mai jos (${P.length}) — același brand și aceleași dimensiuni.</li>` : ''}
   <li><b>Verifică la furnizor:</b> caută modelul exact pe <b>mietubl.com/Compatible</b> sau întreabă furnizorul de sticle ce cod de sticlă are.</li>
   <li><b>După probă:</b> dacă o sticlă a mers, notează perechea (ex. „${esc(short(m))} = …”) și trimite-o — intră în Lista Magnet ca <b>Confirmat</b>.</li>
  </ol></section>`
      : ''
  }
  ${
    C.length
      ? `<section class="sec c"><header><h3>Aceeași sticlă</h3><span class="n">${C.length}</span></header><p>Lista combină perechi confirmate de furnizori sau testate în magazin cu potriviri calculate după regula Magnet. Potrivirea calculată cere ecrane plate, același decupaj (cameră pe ecran sau picătură) și diferențe de cel mult 0,5 mm la lungimea și lățimea corpului. Tipul fiecărei perechi apare pe card.</p><div class="gal">${orderedCandidates(
          m,
          C
        )
          .map((x) =>
            cw(
              i,
              x[0],
              card(
                x[0],
                x[1] === 'G' ? '✓ Potrivire după dimensiuni' : '✓ Confirmat',
                x[1] === 'G'
                  ? 'Regula: corp ±0,5 mm și cameră de același tip'
                  : ((TC[tkey(i, x[0])] || {}).ok > (TC[tkey(i, x[0])] || {}).no ? '✓ Testat la Magnet. ' : '') +
                      (src(i, x[0])[0] || ''),
                x[1] === 'G' ? 'b-c' : null,
                null,
                deltaText(m, D[x[0]])
              )
            )
          )
          .join('')}</div></section>`
      : ''
  }
  ${
    P.length
      ? `<section class="sec p"><header><h3>Potriviri după dimensiunile telefonului — verifică fizic</h3><span class="n">${P.length}</span></header><p>Comparăm diagonala și corpul exterior: cel mult 2 mm diferență la lungime și 1 mm la lățime. Forma camerei trebuie să corespundă; curbura este comparată când avem date. Dimensiunea ecranului activ este informativă și nu intră în calcul. Verifică fizic sticla înainte de aplicare.</p><div class="gal">${orderedCandidates(
          m,
          P
        )
          .map((x) => {
            const n = D[x[0]],
              badge = sameDimensions(m, n) ? 'Dimensiuni identice' : 'Aproape compatibilă';
            return cw(i, x[0], card(x[0], badge, '', null, null, deltaText(m, n)));
          })
          .join('')}</div></section>`
      : ''
  }
  ${!C.length && !P.length && m[16] !== 'curbat' ? `<section class="sec film-fallback"><header><h3>Alternativă pentru ecran</h3></header><p>Folie flexibilă din hidrogel/TPU, decupată la plotter după șablonul modelului. Verifică modelul și varianta exactă în catalogul aparatului; dacă nu apare șablonul, cere confirmarea operatorului înainte de aplicare. La ecranele curbate, verifică acoperirea marginilor și modul de montare.</p><div class="film-tags"><span class="film-tag">Transparentă / lucioasă</span><span class="film-tag">Mată</span><span class="film-tag">Decupată pe model</span></div></section>` : ''}
  ${T.length ? `<details class="sec t"><summary>Alte branduri cu aceleași dimensiuni — doar de probat <span class="n" style="background:var(--card2);border:1px solid var(--line);padding:3px 9px;border-radius:999px;font-size:13px">${T.length}</span></summary><div><p class="hint">Potrivire doar după dimensiuni, între branduri diferite. Forma colțurilor și poziția camerei pot diferi.</p><div class="gal">${T.map((x) => cw(i, x[0], card(x[0], 'De probat', '', null, null, deltaText(m, D[x[0]])))).join('')}</div></div></details>` : ''}
  ${
    lvNo(m).length
      ? `<details class="sec t"><summary>Nu merge — testat la Magnet <span class="n">${lvNo(m).length}</span></summary><div class="gal">${lvNo(
          m
        )
          .map((x) => cw(i, x[0], card(x[0], '✗ Nu merge', '', 'b-z')))
          .join('')}</div></details>`
      : ''
  }
  ${
    true
      ? `<section class="sec probe"><h3>Ai probat altă sticlă pe ${esc(short(m))}?</h3><div class="pr"><input id="prm" list="allm" placeholder="sticla de la… (ex: Galaxy A15)"><button class="vb ok" id="pr1">✓ Merge</button><button class="vb no" id="pr0">✗ Nu merge</button></div><p class="hint" id="prmsg">Votul se salvează în acest browser și nu se sincronizează cu alți consultanți.</p><datalist id="allm">${D.filter(
          euMarket
        )
          .map((x) => `<option value="${esc(name(x))}">`)
          .join('')}</datalist></section>`
      : ''
  }`;
    if (!noScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
    ensureEvidence(i).catch(() => {});
  }
  function renderSticle() {
    const toks = norm(q.value.trim()).split(' ').filter(Boolean);
    let g = GL.filter(
      (x) =>
        x[1].some((i) => euMarket(D[i]) && brandAllowed(D[i])) &&
        (!toks.length ||
          toks.every((t) =>
            (
              norm(x[0]) +
              ' ' +
              x[1]
                .filter((i) => euMarket(D[i]) && brandAllowed(D[i]))
                .map((i) => key(D[i]))
                .join(' ')
            )
              .replace(/ /g, '')
              .includes(t)
          ))
    );
    main.innerHTML =
      `<p class="hint"><b>${g.length}</b> produse reale (sticle de protecție, sticlă OCA, ecrane) care se potrivesc la mai multe modele. Caută după model sau după textul de pe ambalaj.</p>` +
      g
        .slice(0, limit)
        .map(
          (x) =>
            `<section class="grp"><div class="gt"><span>${x[1].filter((i) => euMarket(D[i]) && brandAllowed(D[i])).length} MODELE</span>${esc(x[0])}${x[2] ? ` <small style="color:var(--mut);font-weight:600">(+${x[2]} variante)</small>` : ''}</div><div class="strip">${x[1]
              .filter((i) => euMarket(D[i]) && brandAllowed(D[i]))
              .map(
                (i) =>
                  `<button data-i="${i}" data-tip="${i}"><img src="${PX}" data-id="${D[i][7]}" data-model="${i}" alt="Telefon ${esc(name(D[i]))}">${esc(D[i][0] + ' ' + short(D[i]))}</button>`
              )
              .join('')}</div></section>`
        )
        .join('') +
      (g.length > limit ? `<button class="more" id="more">Arată mai multe (${g.length - limit})</button>` : '');
  }
  function getGuideExamples() {
    return [
      {
        i: D.findIndex((m) => euMarket(m) && isFilm(m)),
        label: 'Protecție - Folie hydrogel',
        why: 'Se folosește pentru ecrane curbate sau pliabile; la modelele pliabile, folia se listează pe fiecare ecran.',
        cls: 'b-p',
      },
      {
        i: D.findIndex((m) => euMarket(m) && !isFilm(m) && m[16] !== 'curbat' && lv(m, 'C').some((x) => x[1] !== 'G')),
        label: '✓ Confirmat',
        why: 'Perechea este susținută de o sursă concretă — de exemplu, același cod de sticlă sau o pereche testată în magazin. Sursa apare în fișă.',
        cls: 'b-c',
      },
      {
        i: D.findIndex((m) => euMarket(m) && !isFilm(m) && m[16] !== 'curbat' && lv(m, 'C').some((x) => x[1] === 'G')),
        label: '✓ Potrivire după dimensiuni',
        why: 'Aceeași formă a camerei (cameră pe ecran sau picătură), ambele ecrane plate, iar lungimea și lățimea corpului diferă cu cel mult 0,5 mm fiecare. Potrivire calculată după regula Magnet.',
        cls: 'b-c',
      },
      ...(() => {
        const base = D.findIndex((m) => m[0] === 'Samsung' && m[1] === 'Galaxy A18 4G'),
          peer = D.findIndex((m) => m[0] === 'Samsung' && m[1] === 'Galaxy A17 4G');
        if (base >= 0 && peer >= 0 && sameDimensions(D[base], D[peer]))
          return [
            {
              i: peer,
              label: 'Dimensiuni identice',
              why: `Față de ${name(D[base])}, diagonala, lungimea și lățimea coincid în catalog. Eticheta descrie măsurătorile; confirmarea sticlei apare separat.`,
              cls: 'b-c',
            },
          ];
        for (let i = 0; i < D.length; i++) {
          const j = D.findIndex((n, k) => k !== i && sameDimensions(D[i], n) && sameGlassByDimensions(D[i], n));
          if (j >= 0)
            return [
              {
                i: j,
                label: 'Dimensiuni identice',
                why: `Față de ${name(D[i])}, diagonala, lungimea și lățimea coincid în catalog. Eticheta descrie măsurătorile; confirmarea sticlei apare separat.`,
                cls: 'b-c',
              },
            ];
        }
        return [];
      })(),
      {
        i: D.findIndex(
          (m) => euMarket(m) && !isFilm(m) && m[16] !== 'curbat' && !lv(m, 'C').length && lv(m, 'P').length
        ),
        label: 'Probabil · probează fizic',
        why: 'Diagonala diferă cu cel mult 0,1″, lungimea cu 2 mm și lățimea cu 1 mm; proba fizică confirmă camera și colțurile.',
        cls: 'b-p',
      },
      {
        i: D.findIndex(
          (m) => euMarket(m) && !isFilm(m) && m[16] !== 'curbat' && !lv(m, 'C').length && !lv(m, 'P').length
        ),
        label: 'Fără alternativă',
        why: 'Nu este identificată o sticlă comună pentru alt model în baza curentă.',
        cls: 'b-z',
      },
    ].filter((x) => x.i >= 0);
  }
  function renderInfo() {
    const guideExamples = getGuideExamples();
    main.innerHTML = `<section class="guide">
  <header class="guide-head"><span class="guide-kicker">GHID RAPID</span><h2>Cum se citește</h2><p>Rezultatul arată cât de apropiate sunt ecranele și ce nivel de verificare are perechea.</p></header>
  <section class="guide-examples"><header><span class="guide-kicker">EXEMPLE ÎN REZULTATE</span><h3>Exemple de potrivire</h3><p>Eticheta arată rezultatul; explicația este în același card.</p></header><div class="guide-example-grid">${guideExamples.map((x) => card(x.i, x.label, x.why, x.cls)).join('')}</div></section>
  <section class="guide-details"><h3>Noțiuni de bază</h3><div class="guide-grid">
    <article><h4><span class="glossary-icon" aria-hidden="true">📐</span>Diagonala ecranului</h4><p>Mărimea ecranului, măsurată dintr-un colț în colțul opus. Două diagonale identice nu înseamnă automat aceeași sticlă.</p></article>
    <article><h4><span class="glossary-icon" aria-hidden="true">📷</span>Decupajul camerei</h4><p>● gaură în ecran · ▼ picătură · ▀ breton iPhone · ○ fără decupaj. Forma trebuie să corespundă.</p></article>
    <article><h4><span class="glossary-icon" aria-hidden="true">📏</span>Dimensiunile corpului</h4><p>Lungimea și lățimea exterioară a telefonului, comparate de regula Magnet. Dimensiunea ecranului activ nu intră în calcul.</p></article>
    <article><h4><span class="glossary-icon" aria-hidden="true">✅</span>Confirmat sau calculat</h4><p>„Confirmat” are o sursă concretă. „Potrivire după dimensiuni” este un calcul al aplicației; verifică fizic sticla înainte de montare.</p></article>
  </div></section>
  <section class="guide-details"><h3>Excepții de compatibilitate</h3><div class="guide-grid">
    <article><h4>Perechi iPhone</h4><p>Contează doar perechile confirmate de producători: 12 / 12 Pro au sticla lor; 13 / 13 Pro / 14 / 16e / 17e folosesc aceeași sticlă; 14 Pro / 15 / 16 la fel; 16 Pro / 17 la fel.</p></article>
    <article><h4>Sticlă proprie</h4><p>Modelul nu împarte sticla cu alt telefon, dar există sticlă dedicată pentru el.</p></article>
  </div></section>
  <aside class="guide-alert"><b>Date incomplete</b><p>Unele modele Oppo seria A 2024–2026 au informații incomplete.</p></aside>
  <footer class="guide-source"><b>Date și surse</b><span>PhoneDB.net și nanoreview.net (dimensiuni și imagini), extra.md și prom.ua (produse), Belkin, PanzerGlass și forumul Apple. Catalogul cuprinde ${D.filter(euMarket).length} modele Europa / Global din 2018–2026.</span></footer>
  </section>`;
  }
  function renderNoi() {
    const mo = ['', 'ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'];
    const rk = (m) => m[12] || String(m[2]) + '-00';
    let idx = D.map((m, i) => i).filter((i) => euMarket(D[i]) && D[i][2] >= 2025 && brandAllowed(D[i]));
    const toks = norm(q.value.trim()).split(' ').filter(Boolean);
    if (toks.length) idx = idx.filter((i) => scoreModel(D[i], toks) >= 0);
    idx.sort((a, b) => rk(D[b]).localeCompare(rk(D[a])) || D[a][1].localeCompare(D[b][1]));
    const lastAdd = D.reduce((a, m) => (m[11] > a ? m[11] : a), '');
    const recentCutoff = new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10);
    const recent = idx.filter((i) => D[i][11] === lastAdd && lastAdd > recentCutoff);
    const phones = idx.filter((i) => !isFilm(D[i]) && D[i][16] !== 'curbat'),
      conf = phones.filter((i) => lv(D[i], 'C').length).length,
      sameSize = phones.filter((i) => lv(D[i], 'C').some((x) => x[1] === 'G')).length,
      films = idx.filter((i) => isFilm(D[i])).length,
      toCheck = phones.filter((i) => !lv(D[i], 'C').length).length;
    const lbl = (m) => (m[12] ? mo[+m[12].slice(5)] + ' ' + m[12].slice(0, 4) : String(m[2]));
    main.innerHTML =
      `<p class="hint">Modele lansate în 2025–2026: <b>${idx.length}</b> · confirmate <b>${conf}</b> (dintre care <b>${sameSize}</b> după dimensiuni și cameră) · fără confirmare <b>${toCheck}</b> · Protecție - Folie hydrogel <b>${films}</b>. Baza se verifică lunar; modelele apar după verificarea datelor${lastAdd ? ` (ultima actualizare: ${lastAdd})` : ''}.</p>` +
      (recent.length
        ? `<section class="sec c"><header><h3>Adăugate recent</h3><span class="n">${recent.length}</span></header><div class="gal">${recent
            .map((i) => {
              const m = D[i],
                c = lv(m, 'C'),
                p = lv(m, 'P');
              return isFilm(m) || m[16] === 'curbat'
                ? card(i, 'Protecție - Folie hydrogel', '', 'b-p')
                : c.some((x) => x[1] === 'G')
                  ? card(i, '✓ Potrivire după dimensiuni', 'Regula: corp ±0,5 mm și cameră potrivită', 'b-c')
                  : card(
                      i,
                      c.length
                        ? `✓ Aceeași sticlă · ${c.length} modele`
                        : p.length
                          ? 'Probabil · probează fizic'
                          : 'Fără confirmare',
                      '',
                      p.length ? 'b-p' : 'b-z'
                    );
            })
            .join('')}</div></section>`
        : '') +
      `<section class="sec"><div class="gal">${idx
        .slice(0, limit)
        .map((i) => {
          const m = D[i],
            c = lv(m, 'C').length,
            p = lv(m, 'P').length;
          return isFilm(m) || m[16] === 'curbat'
            ? card(i, 'Protecție - Folie hydrogel', '', 'b-p', lbl(m))
            : c && lv(m, 'C').some((x) => x[1] === 'G')
              ? card(i, '✓ Potrivire după dimensiuni', 'Regula: corp ±0,5 mm și cameră potrivită', 'b-c', lbl(m))
              : card(
                  i,
                  c ? `✓ Aceeași sticlă · ${c} modele` : p ? 'Probabil · probează fizic' : 'Fără confirmare',
                  '',
                  c ? 'b-c' : p ? 'b-p' : 'b-z',
                  lbl(m)
                );
        })
        .join('')}</div></section>` +
      (idx.length > limit ? `<button class="more" id="more">Arată mai multe (${idx.length - limit})</button>` : '');
  }
  const categoryContent = {
    power: {
      title: 'POWER',
      subtitle: 'Încărcătoare pentru telefoane și power bank-uri',
      intro: 'Ghid simplu pentru a alege accesoriul potrivit și a înțelege ce influențează încărcarea.',
      terms: [
        [
          '⚡',
          'Lightning',
          'Conector Apple folosit pe multe modele iPhone mai vechi. Cablul uzual are Lightning la telefon și USB-A sau USB-C la încărcător; verifică modelul exact.',
        ],
        [
          '🔌',
          'Micro-USB',
          'Conector mai vechi, întâlnit la telefoane și accesorii mai vechi. Nu intră în portul USB-C; mufa se introduce într-o singură orientare.',
        ],
        [
          '↔️',
          'USB-C (Type-C)',
          'Conector reversibil folosit pe majoritatea telefoanelor actuale. Poate încărca lent sau rapid, în funcție de telefon, adaptor, cablu și protocol.',
        ],
        [
          '▰',
          'USB-A',
          'Portul dreptunghiular mare de pe multe încărcătoare și power bank-uri. Este capătul cablului care intră în adaptor; la telefon, cablul poate termina în USB-C, Lightning sau Micro-USB.',
        ],
        [
          '⚡',
          'Watt (W)',
          'Puterea de încărcare. Telefonul folosește cel mult cât acceptă; un încărcător cu mai mulți wați nu îl forțează să tragă toată puterea.',
        ],
        [
          '🔢',
          'Volt (V) și amper (A)',
          'Voltul arată tensiunea, amperul curentul. Împreună determină puterea: wați = volți × amperi.',
        ],
        [
          '🤝',
          'USB Power Delivery (PD)',
          'Un standard prin care telefonul și încărcătorul negociază puterea potrivită. Verifică dacă modelul telefonului îl acceptă.',
        ],
        [
          '🎚️',
          'PPS',
          'O funcție din USB PD care poate regla tensiunea în pași mici. Multe modele Samsung cer PD cu PPS pentru Super Fast Charging.',
        ],
        [
          'QC 3.0',
          'Quick Charge 3.0',
          'Standard de încărcare rapidă Qualcomm. Atât telefonul, cât și adaptorul trebuie să îl suporte; un port USB-C nu înseamnă automat Quick Charge.',
        ],
        [
          '🔋',
          'Power bank',
          'Baterie portabilă. Compară capacitatea, puterea de ieșire în W, porturile și standardele acceptate — nu doar numărul mAh.',
        ],
        [
          '📦',
          'mAh și Wh',
          'mAh descrie capacitatea bateriei interne; Wh exprimă energia. Energia livrată telefonului este mai mică din cauza conversiei.',
        ],
        [
          '🧵',
          'Cablul',
          'Poate limita viteza de încărcare. Alege unul evaluat pentru puterea și standardul încărcătorului.',
        ],
        [
          '🔎',
          'E-marker',
          'Cip de identificare din unele cabluri USB-C. Comunică încărcătorului ce capacități suportă cablul, lucru relevant la puteri mari.',
        ],
        [
          '🧩',
          'Încărcător cu mai multe porturi',
          'Puterea totală nu este disponibilă pe fiecare port simultan. Când conectezi încă un aparat, adaptorul poate redistribui puterea sau poate întrerupe scurt încărcarea. Verifică tabelul de ieșire simultană.',
        ],
        [
          '🪶',
          'GaN',
          'Tehnologie folosită în unele adaptoare compacte. Indică materialul semiconductorului, nu garantează singur încărcare mai rapidă sau compatibilitate.',
        ],
        [
          '📥',
          'Intrare și ieșire',
          'Intrarea (Input) arată ce poate primi încărcătorul sau power bank-ul; ieșirea (Output) arată ce poate livra telefonului. Pentru viteză contează ieșirea.',
        ],
        [
          '🗣️',
          'Negocierea încărcării',
          'Telefonul și adaptorul comunică și aleg împreună un nivel de tensiune și curent acceptat de ambele. Puterea imprimată pe adaptor este un maxim, nu o comandă.',
        ],
        [
          '🔌',
          'Profil de putere',
          'Un adaptor poate oferi mai multe combinații de volți și amperi. Telefonul folosește un profil compatibil cu bateria și standardul său.',
        ],
        [
          '🔎',
          'Când încărcarea e lentă',
          'Verifică dacă telefonul și adaptorul acceptă același standard, apoi încearcă un cablu potrivit. Puterea poate scădea dacă telefonul se încălzește sau bateria este aproape plină.',
        ],
      ],
      brandStandards: [
        [
          'Samsung',
          'AFC · USB PD cu PPS',
          '15 W Fast · 25 W SFC · 45 W SFC 2.0 · până la 60 W SFC 3.0',
          'AFC apare mai ales la generații mai vechi. SFC folosește USB Power Delivery cu PPS. Nivelul de 45 W sau 60 W funcționează doar pe telefoanele care îl acceptă; verifică și cablul cerut de model. Încărcarea wireless diferă între modelele Galaxy.',
        ],
        [
          'Xiaomi · Redmi · POCO',
          'HyperCharge · Turbo Charge',
          '67 W, 90 W sau 120 W pe anumite modele',
          'Aceste denumiri indică viteze proprietare Xiaomi, nu un nivel garantat pentru orice telefon. Pentru maxim, modelul, adaptorul și cablul trebuie să fie compatibile; unele combinații cer cablul inclus. Încărcarea wireless există doar pe anumite modele.',
        ],
        [
          'Apple iPhone',
          'USB Power Delivery · MagSafe',
          'Puterea depinde de generație și accesoriu',
          'La cablu, iPhone-ul negociază puterea prin USB PD; adaptorul trebuie să atingă cerința modelului. Modelele cu USB-C folosesc cablu USB-C, iar unele generații mai vechi au nevoie de USB-C–Lightning. MagSafe și Qi sunt opțiuni wireless distincte, cu suport și putere specifice modelului.',
        ],
      ],
      tips: [
        'Verifică puterea maximă și protocolul acceptat pentru modelul exact de telefon.',
        'Potrivește adaptorul și cablul — la încărcarea rapidă ambele contează.',
        'Puterea scrisă pe adaptor este maximul disponibil, nu puterea primită permanent de telefon.',
        'La Xiaomi, viteza HyperCharge maximă poate necesita cablul original.',
        'La power bank, verifică puterea de ieșire USB și protocolul, nu numai mAh.',
      ],
      sources: [
        ['USB-IF: USB-C și USB Power Delivery', 'https://www.usb.org/usb-charger-pd'],
        [
          'USB-IF: USB-C nu înseamnă automat Power Delivery',
          'https://www.usb.org/sites/default/files/usb_type-c_language_product_and_packaging_guidelines_20230320.pdf',
        ],
        ['Qualcomm: Quick Charge 3.0', 'https://www.qualcomm.com/products/catalog/quick-charge-30'],
        [
          'Samsung: standarde Fast și Super Fast Charging',
          'https://www.samsung.com/uk/support/mobile-devices/which-type-of-charger-does-my-galaxy-device-accept/',
        ],
        [
          'Xiaomi: HyperCharge 120 W — specificații',
          'https://www.mi.com/global/product/xiaomi-120w-hypercharge-combo-type-a/',
        ],
        ['Xiaomi: cerința cablului original pentru 120 W', 'https://www.mi.com/global/support/faq/details/KA-501040/'],
        ['Apple: încărcarea rapidă iPhone', 'https://support.apple.com/en-in/102574'],
      ],
    },
    auto: {
      title: 'AUTO',
      subtitle: 'Încărcătoare auto și suporturi pentru telefon',
      intro: 'Află cum se fixează suportul, ce ține telefonul și dacă accesoriul doar îl susține sau îl și încarcă.',
      terms: [
        [
          '🌬️',
          'Prindere pe grila de ventilație',
          'Se montează cu o clemă pe lamelele grilei. E rapid de instalat; verifică forma și rezistența grilei și dacă suportul blochează aerul.',
        ],
        [
          '🪟',
          'Ventuză pe parbriz sau bord',
          'Se fixează prin vacuum pe o suprafață netedă. Poziția și vizibilitatea trebuie să rămână confortabile și sigure.',
        ],
        [
          '🟠',
          'Bază adezivă',
          'Se lipește de o zonă plană a bordului. Verifică suprafața recomandată de producător și dacă baza se poate repoziționa.',
        ],
        [
          '🧲',
          'Suport magnetic',
          'Ține telefonul cu magneți. Poate cere o husă magnetică sau un inel metalic compatibil; magnetul nu înseamnă automat încărcare wireless.',
        ],
        [
          '🤏',
          'Suport cu clemă',
          'Brațe laterale țin telefonul mecanic. De obicei se reglează pe lățime și nu cere o husă magnetică.',
        ],
        [
          '🥤',
          'Prindere în suportul de pahare',
          'Baza intră în locașul pentru pahar și se strânge pentru a rămâne fixă. Verifică diametrul locașului și accesul la comenzile din jur.',
        ],
        [
          '⚽',
          'Articulație sferică',
          'Cap mobil care permite înclinarea și rotirea telefonului după montare. Verifică dacă se strânge ferm și nu vibrează excesiv.',
        ],
        [
          '⚡',
          'Suport cu încărcare',
          'Include încărcare Qi/Qi2 sau cablu. Verifică suportul telefonului, puterea, alinierea și alimentarea mașinii.',
        ],
        [
          '🚗',
          'Priză auto de 12/24 V',
          'Autoturismele folosesc de regulă 12 V, iar unele camioane 24 V. Priza alimentează adaptorul auto; verifică dacă adaptorul acceptă tensiunea vehiculului.',
        ],
        [
          '🔋',
          'Adaptor auto USB',
          'Se conectează la priza compatibilă și oferă porturi USB. Verifică pe etichetă dacă acceptă 12 V, 24 V sau ambele, apoi uită-te la puterea fiecărui port și standardul telefonului.',
        ],
        [
          '📏',
          'Braț telescopic',
          'Extinde suportul spre șofer sau pasager. Verifică dacă rămâne stabil și dacă telefonul nu obturează drumul ori comenzile.',
        ],
        [
          '🧲',
          'Suport magnetic Qi2',
          'Combină fixarea magnetică și încărcarea wireless doar cu telefoane sau huse compatibile. Un suport magnetic simplu poate doar să țină telefonul, fără să-l încarce.',
        ],
      ],
      tips: [
        'Verifică metoda de prindere potrivită bordului și grilei mașinii.',
        'Asigură-te că suportul nu acoperă camera, comenzile sau câmpul vizual.',
        'Separă „ține telefonul” de „încarcă telefonul”: nu toate suporturile încarcă.',
      ],
      sources: [],
    },
    service: {
      title: 'SERVICE',
      subtitle: 'Cum diagnosticăm un telefon',
      intro:
        'Pași simpli pentru consultanți: ce verifici la mufă, ecran, senzori, capac spate și cameră înainte să preiei telefonul.',
      tipsTitle: 'Înainte de preluare',
      terms: [
        [
          '1',
          'Nu se încarcă deloc',
          'Încearcă un alt cablu și un alt adaptor verificat din magazin. Dacă tot nu apare încărcarea, problema e în mufă sau pe placă.',
        ],
        [
          '2',
          'Mufa plină de scame',
          'Uită-te cu lanterna în port. Scamele din buzunar nu lasă fișa să intre până la capăt; se curăță cu un instrument nemetalic, fără apă.',
        ],
        [
          '3',
          'Merge doar într-o poziție',
          'Dacă încărcarea pornește doar când ții cablul strâmb, contactele mufei sunt slăbite sau uzate.',
        ],
        [
          '4',
          'Mesaj „lichid în port”',
          'Telefonul a detectat umezeală în mufă. Se lasă să se usuce și nu se încarcă prin cablu până dispare mesajul.',
        ],
        [
          '5',
          'Se încarcă foarte încet',
          'Verifică dacă pe ecran apare încărcarea rapidă. Fără ea, cauza poate fi cablul, adaptorul sau o mufă uzată.',
        ],
        [
          '1',
          'Atingerea nu răspunde',
          'Verifică dacă nu răspunde tot ecranul sau doar o zonă. O zonă care nu reacționează arată de obicei un touch defect, nu o problemă a sticlei de protecție.',
        ],
        [
          '2',
          'Linii, pete sau nuanță verde',
          'Liniile colorate, petele negre sau o tentă verde arată că afișajul e deteriorat, de obicei după o lovitură sau o apăsare puternică.',
        ],
        [
          '3',
          'Ecran negru, dar telefonul sună',
          'Telefonul pornește, vibrează și primește apeluri, dar imaginea lipsește: de vină e afișajul sau conexiunea lui la placă.',
        ],
        [
          '4',
          'Luminozitatea se schimbă singură',
          'Dacă ecranul pâlpâie sau luminozitatea sare, verifică întâi luminozitatea automată și modul de economisire, apoi senzorul de lumină.',
        ],
        [
          '1',
          'Ecranul nu se stinge la ureche',
          'Senzorul de proximitate e acoperit sau defect. Verifică întâi dacă sticla de protecție sau husa nu acoperă zona de sus a ecranului.',
        ],
        [
          '2',
          'Face ID sau amprenta nu merg',
          'Verifică în setări dacă senzorul mai poate fi configurat. După o lovitură sau după schimbarea ecranului, uneori nu mai poate fi activat.',
        ],
        [
          '3',
          'Ecranul nu se rotește',
          'Verifică întâi blocarea rotirii din meniul rapid. Dacă e oprită și ecranul tot nu se rotește, senzorul de mișcare poate fi defect.',
        ],
        [
          '1',
          'Sticla din spate e crăpată',
          'Prin crăpături intră praful și umezeala. Notează la preluare unde este fisura și dacă se mișcă bucăți de sticlă.',
        ],
        [
          '2',
          'Capacul se ridică',
          'Un capac care se umflă sau se desprinde poate însemna o baterie umflată. Nu se apasă și nu se pune la încărcat; telefonul se predă la service.',
        ],
        [
          '3',
          'Încărcarea fără fir nu merge',
          'După o lovitură în spate sau după schimbarea capacului, bobina de încărcare wireless poate fi deteriorată. Testează pe încărcătorul magazinului.',
        ],
        [
          '1',
          'Poze neclare sau cu pete',
          'Curăță lentila cu o lavetă. Dacă pata rămâne în același loc pe toate pozele, sticla camerei sau senzorul e afectat.',
        ],
        [
          '2',
          'Camera tremură sau face zgomot',
          'Stabilizarea optică a camerei e deteriorată. Apare des după lovituri sau vibrații puternice, de exemplu pe motocicletă.',
        ],
        [
          '3',
          'Ecran negru în aplicația Cameră',
          'Testează pe rând fiecare cameră: spate, frontală, zoom. Dacă doar una nu merge, modulul ei e defect.',
        ],
        [
          '4',
          'Sticla camerei e spartă',
          'Lentila de protecție crăpată strică pozele și lasă praful să intre. De obicei se poate schimba separat de cameră.',
        ],
      ],
      tips: [
        'Întreabă clientul când și cum a apărut problema: lovitură, apă sau după o actualizare.',
        'Repornește telefonul și testează cu accesoriile magazinului.',
        'Notează starea vizibilă și accesoriile în fișa de service.',
        'Recomandă clientului să-și salveze datele înainte de reparație.',
      ],
      sources: [],
    },
    wireless: {
      title: 'WIRELESS',
      subtitle: 'Compatibilitatea încărcării fără fir',
      intro: 'Telefonul, încărcătorul și uneori husa trebuie să fie compatibile împreună. Iată termenii de bază.',
      terms: [
        [
          'Qi',
          'Qi',
          'Standard de încărcare fără fir. Telefonul și încărcătorul trebuie să suporte Qi. Simbolul de certificare de pe produs indică testarea WPC; verifică produsul în baza oficială.',
        ],
        [
          '🧲',
          'Qi2',
          'Evoluția Qi cu aliniere magnetică pentru dispozitive și accesorii compatibile. Qi2 și Qi2 25W indică niveluri diferite; verifică ce acceptă telefonul.',
        ],
        [
          '⭕',
          'Bobină de încărcare',
          'Piesă din telefon și încărcător care transferă energia fără contact electric direct. Așază telefonul peste zona de încărcare a suportului.',
        ],
        [
          '🎯',
          'Aliniere',
          'Bobinele din telefon și încărcător trebuie să fie apropiate și centrate. O poziție greșită poate încetini sau opri încărcarea.',
        ],
        [
          '📡',
          'MPP',
          'Magnetic Power Profile din Qi2. Folosește magneți pentru a alinia telefonul și încărcătorul compatibile.',
        ],
        [
          '🍎',
          'MagSafe',
          'Sistemul magnetic Apple pentru anumite iPhone-uri și accesorii. Un dispozitiv Qi fără MagSafe poate încărca la altă putere.',
        ],
        [
          '🔋',
          'Power bank wireless',
          'Încarcă fără cablu telefoanele care au încărcare wireless. Magneții ajută la fixare și aliniere, dar nu adaugă încărcare wireless unui telefon care nu o suportă.',
        ],
        [
          '🔁',
          'Încărcare inversă',
          'Unele telefoane pot furniza energie wireless către căști sau alt accesoriu. Telefonul-sursă trebuie să aibă funcția activă și dispozitivul să fie compatibil.',
        ],
        [
          '🪙',
          'Detectarea obiectelor',
          'Unele încărcătoare Qi detectează obiecte metalice între telefon și suport și pot reduce sau opri transferul pentru siguranță. Nu lăsa monede ori chei pe suport.',
        ],
        [
          '📱',
          'Husa și alinierea',
          'O husă groasă, metalică sau cu obiecte între telefon și încărcător poate împiedica ori încetini încărcarea. Așază bobinele una peste alta.',
        ],
        [
          '5 W / 15 W',
          'BPP și EPP',
          'Profilurile Qi de bază și extins descriu niveluri diferite de transfer. Puterea efectivă depinde de telefon, încărcător și versiunea suportată.',
        ],
        [
          '🌡️',
          'Management termic',
          'Încărcarea wireless produce căldură. Telefonul poate reduce viteza dacă se încălzește; scoate husa groasă și așază-l într-un loc bine ventilat.',
        ],
        [
          '✅',
          'Certificat Qi',
          'Compatibilitatea declarată nu este același lucru cu certificarea. Verifică modelul exact în baza Wireless Power Consortium când contează standardul și nivelul de putere.',
        ],
        [
          '🔄',
          'Încărcare prin cablu vs. wireless',
          'Încărcarea wireless e comodă, dar viteza și pierderile diferă față de cablu. Compară valorile pentru telefonul și accesoriul exacte.',
        ],
      ],
      tips: [
        'Verifică în specificațiile telefonului dacă are Qi și ce putere acceptă.',
        'Nu confunda magnetul de fixare cu standardul de încărcare.',
        'Dacă telefonul nu pornește încărcarea sau se încălzește excesiv, repoziționează-l și verifică husa.',
      ],
      sources: [
        [
          'Wireless Power Consortium: Qi și Qi2',
          'https://www.wirelesspowerconsortium.com/standards/qi-wireless-charging/',
        ],
        ['Apple: MagSafe și compatibilitate', 'https://support.apple.com/en-asia/105047'],
      ],
    },
  };
  const categoryCompartments = {
    power: [
      { title: 'Porturi și conectori', indices: [0, 1, 2, 3] },
      { title: 'Putere și standarde', indices: [4, 5, 6, 7, 8, 16, 17] },
      { title: 'Cabluri, adaptoare și verificări', indices: [11, 12, 13, 14, 15, 18] },
      { title: 'Baterii portabile', indices: [9, 10] },
    ],
    auto: [
      { title: 'Unde se fixează suportul', indices: [0, 1, 2, 5] },
      { title: 'Cum ține și poziționează telefonul', indices: [3, 4, 6, 10] },
      { title: 'Încărcare și alimentare în mașină', indices: [7, 8, 9, 11] },
    ],
    service: [
      { title: 'Mufă de încărcare', indices: [0, 1, 2, 3, 4] },
      { title: 'Ecran', indices: [5, 6, 7, 8] },
      { title: 'Senzori', indices: [9, 10, 11] },
      { title: 'Capac spate', indices: [12, 13, 14] },
      { title: 'Cameră', indices: [15, 16, 17, 18] },
    ],
    wireless: [
      { title: 'Standarde și profile', indices: [0, 1, 4, 5, 10, 12] },
      { title: 'Poziționare și compatibilitate', indices: [2, 3, 8, 9] },
      { title: 'Baterie, putere și căldură', indices: [6, 7, 11, 13] },
    ],
  };
  function renderCategoryCompartments(section, c) {
    return categoryCompartments[section]
      .map((group, index) => {
        const cards = group.indices
          .map((i) => {
            const [icon, title, body] = c.terms[i],
              iconClass =
                icon === 'Qi'
                  ? ' mark-qi'
                  : icon === 'QC 3.0'
                    ? ' mark-qc'
                    : icon === '5 W / 15 W'
                      ? ' mark-power'
                      : '';
            return `<article class="category-term"><span class="term-icon${iconClass}" aria-hidden="true">${icon === '5 W / 15 W' ? '5/15W' : icon}</span><div><h3>${title}</h3><p>${body}</p></div></article>`;
          })
          .join('');
        return `<details class="category-compartment"${index === 0 ? ' open' : ''}><summary><span class="compartment-title">${group.title}</span><span class="compartment-count">${group.indices.length} ${section === 'service' ? 'verificări' : 'noțiuni'}</span><span class="compartment-toggle" aria-hidden="true"></span></summary><div class="category-terms">${cards}</div></details>`;
      })
      .join('');
  }
  const chargingWatts = [18, 20, 25, 30, 45, 60];
  let chargingWattsSelected = 25;
  function chargingMinutes(capacityMah, watts) {
    return ((capacityMah * 3.85) / 1000 / watts) * 60;
  }
  function formatChargingMinutes(minutes) {
    const rounded = Math.round(minutes);
    return rounded < 60 ? `~${rounded} min` : `~${Math.floor(rounded / 60)} h ${rounded % 60} min`;
  }
  function renderChargingSimulator() {
    return `<section class="charging-simulator" aria-labelledby="charging-simulator-title"><div class="charging-simulator-head"><span class="category-kicker">SIMULATOR · PUTERE ȘI TIMP</span><h2 id="charging-simulator-title">Cât ar dura încărcarea?</h2><p>Compară puteri diferite pentru aceeași capacitate a bateriei.</p></div><label class="charging-capacity">Capacitatea bateriei <strong><output id="charging-capacity-value" for="charging-capacity-input">5000 mAh</output></strong><input id="charging-capacity-input" type="range" min="3000" max="7000" step="500" value="5000" aria-label="Capacitatea bateriei în miliamperi-oră"><span class="charging-capacity-range"><span>3000 mAh</span><span>7000 mAh</span></span></label><div class="charging-power-options" role="group" aria-label="Alege puterea încărcătorului">${chargingWatts.map((w) => `<button type="button" data-charging-watts="${w}" aria-pressed="${w === chargingWattsSelected}">${w} W</button>`).join('')}</div><div class="charging-result" role="status" aria-live="polite"><div><span class="charging-result-label">Timp minim teoretic · <b id="charging-selected-watts">25 W</b></span><strong id="charging-selected-time">~46 min</strong><span class="charging-result-note">Telefonul trebuie să accepte puterea selectată.</span></div><span class="charging-result-icon" aria-hidden="true">W</span></div><div class="charging-chart" aria-label="Comparație teoretică a timpilor de încărcare"><h3>Timp minim teoretic pentru aceeași baterie</h3>${chargingWatts.map((w) => `<div class="charging-row" data-charging-row="${w}"><b>${w} W</b><div class="charging-track"><span class="charging-bar"></span></div><output>${formatChargingMinutes(chargingMinutes(5000, w))}</output></div>`).join('')}</div><p class="charging-caveat">Calculul presupune o tensiune nominală de 3,85 V și putere constantă — o limită ideală, nu timpul real 0–100%. Telefonul încetinește încărcarea pe măsură ce bateria se umple; contează și limita modelului, standardul, cablul și temperatura.</p></section>`;
  }
  function updateChargingSimulator() {
    const capacityInput = $('#charging-capacity-input');
    if (!capacityInput) return;
    const capacity = Number(capacityInput.value) || 5000,
      maxMinutes = chargingMinutes(capacity, Math.min(...chargingWatts));
    $('#charging-capacity-value').textContent = `${capacity} mAh`;
    $('#charging-selected-watts').textContent = `${chargingWattsSelected} W`;
    $('#charging-selected-time').textContent = formatChargingMinutes(chargingMinutes(capacity, chargingWattsSelected));
    for (const w of chargingWatts) {
      const row = main.querySelector(`[data-charging-row="${w}"]`);
      if (!row) continue;
      const minutes = chargingMinutes(capacity, w);
      row.querySelector('output').textContent = formatChargingMinutes(minutes);
      row.querySelector('.charging-bar').style.width = `${Math.max(8, (minutes / maxMinutes) * 100)}%`;
      row.classList.toggle('is-selected', w === chargingWattsSelected);
    }
  }
  function renderCategory() {
    const c = categoryContent[section];
    main.className = 'category-main';
    main.removeAttribute('role');
    main.removeAttribute('aria-labelledby');
    main.setAttribute(
      'aria-label',
      `${c.title} — ${section === 'service' ? 'diagnosticare' : 'glosar pentru începători'}`
    );
    main.innerHTML = `<section class="category-page"><span class="category-kicker">${c.title} · GHID RAPID</span><h1>${c.subtitle}</h1><p class="category-intro">${c.intro}</p><section class="category-glossary"><h2>${section === 'service' ? 'Ce verifici, pe zone' : 'Noțiuni pe înțelesul tuturor'}</h2><p class="category-compartment-hint">Alege un compartiment pentru a vedea explicațiile.</p>${renderCategoryCompartments(section, c)}</section>${c.brandStandards ? `<section class="brand-standards"><h2>Standarde și puteri pe brand</h2><p class="standard-intro">Valorile de mai jos sunt orientative. Puterea maximă este disponibilă numai când telefonul, adaptorul și cablul o acceptă împreună.</p><div class="standard-grid">${c.brandStandards.map(([brand, standard, power, details]) => `<article class="standard-card"><span class="standard-brand">${brand}</span><h3>${standard}</h3><strong>${power}</strong><p>${details}</p></article>`).join('')}</div></section>` : ''}${section === 'power' ? renderChargingSimulator() : ''}<aside class="category-checklist"><h2>${c.tipsTitle || 'Înainte să alegi'}</h2><ul>${c.tips.map((tip) => `<li>${tip}</li>`).join('')}</ul></aside>${c.sources.length ? `<footer class="category-sources"><b>Surse oficiale</b>${c.sources.map(([label, url]) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`).join('')}</footer>` : ''}</section>`;
    if (section === 'power') updateChargingSimulator();
  }
  function renderGuide() {
    main.className = 'category-main';
    main.removeAttribute('role');
    main.removeAttribute('aria-labelledby');
    main.setAttribute('aria-label', 'Ghiduri pentru accesorii');
    main.innerHTML = `<section class="category-page"><span class="category-kicker">MAGNET · GHIDURI PRACTICE</span><h1>Alege un domeniu</h1><p class="category-intro">Explicații clare despre încărcare, accesorii auto, tehnologia wireless și diagnosticarea telefoanelor.</p><div class="start-tools"><button class="start-tool" type="button" data-section-go="power"><span class="start-tool-icon">ϟ</span><span class="start-tool-label">POWER</span><strong>Încărcătoare și baterii</strong><span>USB-C, PD, PPS, Quick Charge, power bank și puterea de încărcare.</span><b>Deschide ghidul <i aria-hidden="true">→</i></b></button><button class="start-tool" type="button" data-section-go="auto"><span class="start-tool-icon">⌖</span><span class="start-tool-label">AUTO</span><strong>Suporturi și încărcare auto</strong><span>Tipuri de prindere, suporturi magnetice și adaptoare auto.</span><b>Deschide ghidul <i aria-hidden="true">→</i></b></button><button class="start-tool" type="button" data-section-go="wireless"><span class="start-tool-icon">⌁</span><span class="start-tool-label">WIRELESS</span><strong>Încărcare fără fir</strong><span>Qi, Qi2, MagSafe, aliniere și compatibilitatea accesoriilor.</span><b>Deschide ghidul <i aria-hidden="true">→</i></b></button><button class="start-tool start-tool-repair" type="button" data-section-go="service"><span class="start-tool-icon">⚒</span><span class="start-tool-label">SERVICE</span><strong>Diagnosticare telefon</strong><span>Mufă, ecran, senzori, capac spate și cameră: ce verifici înainte de reparație.</span><b>Deschide ghidul <i aria-hidden="true">→</i></b></button></div></section>`;
  }
  function renderStart() {
    main.className = 'start-main';
    main.removeAttribute('role');
    main.removeAttribute('aria-labelledby');
    main.setAttribute('aria-label', 'Despre MAGNET și instrumentele proiectului');
    main.innerHTML = `<section class="start-hero"><div class="start-copy"><span class="category-kicker">GHID PENTRU ACCESORII MOBILE</span><h1>Alegi mai ușor.<br><em>Potrivești cu încredere.</em></h1><p>Aici găsești instrumente și explicații clare ca să alegi accesoriile potrivite telefonului: de la sticla de protecție până la încărcătoare, suporturi auto și încărcare wireless.</p><button class="start-primary" type="button" data-section-go="compare">Compară sticlele pentru telefon <span aria-hidden="true">→</span></button></div><div class="start-visual" aria-hidden="true"><div class="start-phone"><div class="start-speaker"></div><div class="start-screen"><span class="start-check">✓</span><span class="start-glass">STICLĂ<br>POTRIVITĂ</span></div></div><div class="start-orbit orbit-one"></div><div class="start-orbit orbit-two"></div><span class="start-spark spark-one">✦</span><span class="start-spark spark-two">✦</span></div></section><section class="start-section"><div class="start-section-head"><span class="category-kicker">EXPLOREAZĂ</span><h2>Un loc simplu pentru întrebări practice</h2><p>Alege instrumentul de care ai nevoie. Fiecare secțiune explică termenii fără jargon inutil.</p></div><div class="start-tools"><button class="start-tool start-tool-featured" type="button" data-section-go="compare"><span class="start-tool-icon">▣</span><span class="start-tool-label">COMPARE</span><strong>Ce sticlă se potrivește?</strong><span>Compară modelele după dimensiuni și forma camerei. Vezi potrivirile calculate și confirmările disponibile.</span><b>Deschide căutarea <i aria-hidden="true">→</i></b></button><button class="start-tool" type="button" data-section-go="power"><span class="start-tool-icon">ϟ</span><span class="start-tool-label">POWER</span><strong>Încărcare și baterii</strong><span>Înțelege puterea în wați, USB Power Delivery, încărcarea rapidă și power bank-urile.</span><b>Vezi ghidul <i aria-hidden="true">→</i></b></button><button class="start-tool" type="button" data-section-go="auto"><span class="start-tool-icon">⌖</span><span class="start-tool-label">AUTO</span><strong>Suporturi și încărcare auto</strong><span>Compară prinderile pentru telefon și află cum alegi un adaptor auto potrivit.</span><b>Vezi ghidul <i aria-hidden="true">→</i></b></button><button class="start-tool" type="button" data-section-go="wireless"><span class="start-tool-icon">⌁</span><span class="start-tool-label">WIRELESS</span><strong>Încărcare fără fir</strong><span>Descoperă Qi, Qi2, MagSafe, alinierea și compatibilitatea accesoriilor.</span><b>Vezi ghidul <i aria-hidden="true">→</i></b></button></div></section><section class="start-how"><span class="category-kicker">CUM TE AJUTĂ</span><div class="start-steps"><article><span>01</span><h3>Alegi un model</h3><p>Caută după nume sau codul modelului de pe telefon ori cutie.</p></article><article><span>02</span><h3>Vezi ce se apropie</h3><p>Compară dimensiunile corpului și forma decupajului camerei.</p></article><article><span>03</span><h3>Verifici înainte de montaj</h3><p>Folosește potrivirile ca ghid practic și confirmă sticla fizic înainte de aplicare.</p></article></div></section>`;
  }
  function render() {
    main.className = '';
    main.setAttribute('aria-busy', 'false');
    document.body.classList.toggle('section-compare', section === 'compare');
    // Plan belongs to the team tools: show the way back to Echipă instead of the public menu.
    document.body.classList.toggle('section-plan', section === 'home');
    if (section === 'start') return renderStart();
    if (section === 'home') {
      if (TV.hasHomeData()) TV.homeRender();
      else TV.homeClick();
      return;
    }
    if (section === 'dashboard') return TV.renderDashboard();
    if (section === 'guide') return renderGuide();
    if (section !== 'compare') return renderCategory();
    main.removeAttribute('role');
    if (tab === 'cauta') {
      main.removeAttribute('aria-labelledby');
      main.setAttribute('aria-label', 'Rezultatele căutării');
      renderSearch();
    } else {
      main.setAttribute('aria-labelledby', 't-' + tab);
      main.setAttribute('tabindex', '0');
      tab === 'compare'
        ? renderCompare()
        : tab === 'noi'
          ? renderNoi()
          : tab === 'sticle'
            ? renderSticle()
            : renderInfo();
    }
  }
  new MutationObserver(() => hydrate(main)).observe(main, { childList: true, subtree: true });
  function setTabUI(t) {
    for (const b of ['compare', 'noi', 'sticle', 'info']) {
      const selected = b === t,
        button = $('#t-' + b);
      button.setAttribute('aria-selected', selected);
      button.tabIndex = selected ? 0 : -1;
    }
    const nav = $('.tabs'),
      active = $('#t-' + t);
    if (t === 'cauta') main.removeAttribute('aria-labelledby');
    else main.setAttribute('aria-labelledby', 't-' + t);
    if (nav && active) {
      const nr = nav.getBoundingClientRect(),
        ar = active.getBoundingClientRect();
      nav.scrollLeft = Math.max(0, nav.scrollLeft + ar.left - nr.left - 8);
    }
  }
  function dashboardSyncUrl() {
    const url = new URL(location.href);
    if (section === 'dashboard') url.searchParams.set('dashboard', '');
    else url.searchParams.delete('dashboard');
    if (section === 'home') url.searchParams.set('plan', '1');
    else url.searchParams.delete('plan');
    const next = url.pathname + url.search.replace('dashboard=', 'dashboard') + url.hash;
    if (next !== location.pathname + location.search + location.hash) history.replaceState(null, '', next);
  }
  if (section === 'dashboard' && 'scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (section === 'dashboard')
    document.querySelectorAll('.product-nav [data-section]').forEach((b) => b.removeAttribute('aria-current'));
  addEventListener('pagehide', () => {
    if (section === 'dashboard') sessionStorage.setItem('magnet-dashboard-scroll', String(Math.round(scrollY)));
  });
  function dashboardRestoreScroll() {
    const y = Number(sessionStorage.getItem('magnet-dashboard-scroll') || 0);
    sessionStorage.removeItem('magnet-dashboard-scroll');
    if (y > 0) requestAnimationFrame(() => scrollTo({ top: y, behavior: 'instant' }));
  }
  // Plan and the sales dashboard live in team-views.mjs, loaded only when one of them opens.
  let TV = null;
  const loadTeamViews = async () => {
    if (TV) return TV;
    const views = await import('./team-views.mjs?v=a73e8b9b0c');
    await views.styles;
    return (TV ??= views.install({ main, esc, currentSection: () => section, dashboardRestoreScroll }));
  };
  if (section === 'home' || section === 'dashboard') await loadTeamViews();
  if (!sessionStorage.getItem('magnet-dashboard-key') && localStorage.getItem('magnet-dashboard-key'))
    sessionStorage.setItem('magnet-dashboard-key', localStorage.getItem('magnet-dashboard-key'));
  function sectionFromUrl() {
    const q = new URLSearchParams(location.search);
    return q.has('dashboard')
      ? 'dashboard'
      : q.has('plan')
        ? 'home'
        : location.hash === '#home'
          ? 'home'
          : location.hash === '#guide'
            ? 'guide'
            : /^#(power|auto|wireless|service)$/.test(location.hash)
              ? location.hash.slice(1)
              : location.hash
                ? 'compare'
                : 'start';
  }
  // Each section gets its own address, so the browser's Back button goes to the previous section like the page's own buttons.
  function sectionUrl() {
    const hash =
      section === 'compare'
        ? /^#m\d+/.test(location.hash)
          ? location.hash
          : '#compare'
        : section === 'guide'
          ? '#guide'
          : categoryContent[section]
            ? '#' + section
            : '';
    return location.pathname + (section === 'home' ? '?plan=1' : section === 'dashboard' ? '?dashboard' : '') + hash;
  }
  // Highlight the menu item of the current section (the guides belong to GHID).
  function navCurrent() {
    const on = categoryContent[section] ? 'guide' : section;
    document.querySelectorAll('.product-nav [data-section]').forEach((item) => {
      if (item.dataset.section === on) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
  }
  navCurrent();
  window.addEventListener('popstate', () => {
    const next = sectionFromUrl();
    if (next !== section) setSection(next, true);
  });
  function setSection(next, fromHistory) {
    if (next === 'repairs') {
      location.href = 'reparatii/';
      return;
    }
    if ((next === 'home' || next === 'dashboard') && !TV) {
      loadTeamViews().then(() => setSection(next, fromHistory));
      return;
    }
    if (section === 'home' && next !== 'home') TV?.homeStop();
    const changed = section !== next;
    section = next;
    if (!fromHistory) {
      const url = sectionUrl();
      if (url !== location.pathname + location.search + location.hash)
        (changed ? history.pushState : history.replaceState).call(history, { section }, '', url);
    }
    navCurrent();
    if (section === 'compare') {
      tab = 'cauta';
      setTabUI(tab);
    }
    if (section === 'home') TV.homeClick();
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function setTab(t) {
    section = 'compare';
    dashboardSyncUrl();
    document.querySelectorAll('.product-nav [data-section]').forEach((button) => {
      if (button.dataset.section === 'compare') button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    tab = t;
    limit = 60;
    setTabUI(t);
    if (location.hash) history.replaceState(null, '', ' ');
    render();
  }
  document.querySelector('.product-nav').addEventListener('click', (event) => {
    const button = event.target.closest('[data-section]');
    if (button) setSection(button.dataset.section);
  });
  main.addEventListener('submit', (e) => {
    if (e.target.id === 'home-pin-form') {
      e.preventDefault();
      const pin = e.target.pin.value.trim();
      if (pin) TV?.homeEnter(pin, e.target.remember.checked);
    }
  });
  main.addEventListener('click', (e) => {
    if (e.target.closest('#home-refresh')) TV?.homeLoad(TV.homeKey());
    const toggle = e.target.closest('.home-details-toggle');
    if (toggle) {
      const panel = toggle.nextElementSibling,
        open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
      toggle.querySelector('span').textContent = open ? '−' : '＋';
    }
    if (e.target.closest('#home-exit')) TV?.exitHome();
  });
  document.querySelector('.site-footer').addEventListener('click', (event) => {
    const button = event.target.closest('[data-section]');
    if (button) setSection(button.dataset.section);
  });
  $('#brands').innerHTML = BR.map(
    (b) => `<button class="chip" aria-pressed="${b === 'Toate'}" data-b="${b}">${b}</button>`
  ).join('');
  $('#brands').addEventListener('click', (e) => {
    const b = e.target.closest('[data-b]');
    if (!b) return;
    brand = b.dataset.b;
    document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c === b));
    limit = 60;
    if (tab !== 'cauta') setTab('cauta');
    else render();
  });
  q.addEventListener('input', () => {
    limit = 60;
    if (location.hash) history.replaceState(null, '', ' ');
    if (tab !== 'cauta') setTab('cauta');
    else render();
  });
  $('#t-compare').onclick = () => setTab('compare');
  $('#t-noi').onclick = () => setTab('noi');
  $('#t-sticle').onclick = () => setTab('sticle');
  $('#t-info').onclick = () => setTab('info');
  $('.tabs').addEventListener('keydown', (event) => {
    const buttons = [...$('.tabs').querySelectorAll('[role="tab"]')],
      current = buttons.indexOf(document.activeElement);
    if (current < 0) return;
    let next = null;
    if (event.key === 'ArrowRight') next = (current + 1) % buttons.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next !== null) {
      event.preventDefault();
      buttons[next].focus();
      buttons[next].click();
    }
  });

  window.addEventListener('hashchange', () => {
    const index = resolveDetailHash(location.hash);
    if (Number.isInteger(index) && D[index]) {
      renderDetail(index, false);
      if (/^#m\d+$/.test(location.hash)) history.replaceState(null, '', phoneHash(D[index][19]));
    } else if (CUR >= 0) {
      CUR = -1;
      renderSearch();
    }
  });
  main.addEventListener('change', (e) => {
    if (e.target.id === 'sales-from' || e.target.id === 'sales-to') {
      TV?.selectDay('');
      return;
    }
  });
  main.addEventListener('click', (e) => {
    if (e.target.id === 'sales-refresh') {
      TV?.selectDay('');
      TV?.loadDashboardData();
      return;
    }
    const day = e.target.closest('[data-dashboard-day]');
    if (day && TV) {
      TV.selectDay(day.dataset.dashboardDay);
      TV.loadDashboardData(day.dataset.dashboardDay);
      return;
    }
  });
  main.addEventListener('input', (e) => {
    if (e.target.id === 'charging-capacity-input') {
      updateChargingSimulator();
      return;
    }
    const input = e.target.closest('.compare-input');
    if (!input) return;
    const slot = +input.dataset.compareSlot;
    if (compareErrors[slot]) {
      compareErrors[slot] = '';
      input.classList.remove('has-error');
      input.parentElement.querySelector('.compare-error').textContent =
        'Începe să scrii și selectează modelul din sugestii.';
    }
  });
  main.addEventListener('click', (e) => {
    const button = e.target.closest('[data-charging-watts]');
    if (!button) return;
    chargingWattsSelected = Number(button.dataset.chargingWatts);
    main
      .querySelectorAll('[data-charging-watts]')
      .forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    updateChargingSimulator();
  });
  main.addEventListener('change', (e) => {
    const input = e.target.closest('.compare-input');
    if (!input) return;
    const slot = +input.dataset.compareSlot,
      value = input.value.trim();
    compareValues[slot] = value;
    compareErrors[slot] = '';
    if (!value) {
      compareIds[slot] = null;
      if (slot === 0) {
        compareIds = [null, null, null];
        compareValues = ['', '', ''];
        compareErrors = ['', '', ''];
      }
      renderCompare();
      return;
    }
    const selected = resolveCompareModel(value);
    if (selected < 0) {
      compareIds[slot] = null;
      compareErrors[slot] = 'Nu am găsit modelul exact. Alege unul din sugestiile listei.';
      renderCompare();
      main.querySelector(`[data-compare-slot="${slot}"]`)?.focus();
      return;
    }
    if (slot !== 0 && compareIds.some((id, index) => index !== slot && id === selected)) {
      compareIds[slot] = null;
      compareErrors[slot] = 'Modelul este deja selectat într-un alt câmp.';
      renderCompare();
      main.querySelector(`[data-compare-slot="${slot}"]`)?.focus();
      return;
    }
    compareIds[slot] = selected;
    compareValues[slot] = compareLabel(D[selected]);
    if (slot === 0) {
      const suggestions = closestCompareModels(D[selected]);
      compareIds[1] = suggestions[0] ?? null;
      compareIds[2] = suggestions[1] ?? null;
      compareValues[1] = compareIds[1] === null ? '' : compareLabel(D[compareIds[1]]);
      compareValues[2] = compareIds[2] === null ? '' : compareLabel(D[compareIds[2]]);
      compareErrors = ['', '', ''];
    }
    renderCompare();
  });
  main.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.compare-input')) e.target.blur();
  });
  main.addEventListener('click', (e) => {
    const sectionLink = e.target.closest('[data-section-go]');
    if (sectionLink) {
      setSection(sectionLink.dataset.sectionGo);
      return;
    }
    if (e.target.closest('#compare-reset')) {
      compareIds = [null, null, null];
      compareValues = ['', '', ''];
      compareErrors = ['', '', ''];
      renderCompare();
      main.querySelector('.compare-input')?.focus();
      return;
    }
    const open = e.target.closest('[data-open-model]');
    if (open) {
      tab = 'cauta';
      setTabUI('cauta');
      renderDetail(+open.dataset.openModel);
      return;
    }
    if (e.target.closest('#favorite-toggle')) {
      toggleFavorite(CUR);
      return;
    }
    const remove = e.target.closest('[data-remove-favorite]');
    if (remove) {
      removeFavorite(remove.dataset.removeFavorite);
      return;
    }
    if (e.target.id === 'clear-recents') {
      RECENTS = [];
      saveModelLists();
      render();
      return;
    }
    const vb = e.target.closest('.vb');
    if (vb) {
      vote(vb);
      return;
    }
    if (e.target.id === 'back') {
      history.replaceState(null, '', ' ');
      tab = 'cauta';
      setTabUI('cauta');
      renderSearch();
      return;
    }
    if (e.target.id === 'more') {
      limit += 120;
      render();
      return;
    }
    const r = e.target.closest('[data-i]');
    if (r) {
      hideTip();
      tab = 'cauta';
      setTabUI('cauta');
      renderDetail(+r.dataset.i);
    }
  });
  const tip = $('#tip'),
    tipImg = tip.querySelector('img'),
    tipB = tip.querySelector('b'),
    tipS = tip.querySelector('small'),
    tipL = tip.querySelector('.cl');
  function compatTxt(m) {
    if (isFilm(m)) return '<i class="p">Protecție - Folie hydrogel</i>';
    const nm = (a) =>
      a
        .slice(0, 8)
        .map((x) => esc(D[x[0]][0] + ' ' + short(D[x[0]])))
        .join(', ') + (a.length > 8 ? ` +${a.length - 8}` : '');
    const C = lv(m, 'C'),
      P = lv(m, 'P');
    if (C.length) return `<i class="c">✓ Aceeași sticlă (${C.length}):</i>${nm(C)}`;
    if (P.length) return `<i class="p">Probabil (${P.length}):</i>${nm(P)}`;
    if (m[15]) return `<i class="n">⚠ Fără alternativă comună — sticlă dedicată</i>`;
    if (sugg(m).length)
      return `<i class="n">⚠ Fără alternativă confirmată</i><i>Cel mai apropiat de probat:</i>${nm(sugg(m))}`;
    return '<i class="n">⚠ Fără alternativă compatibilă cunoscută</i>';
  }
  function hideTip() {
    tip.classList.remove('on');
    tip.style.display = 'none';
  }
  main.addEventListener('mouseover', (e) => {
    const r = e.target.closest('.cut-model[data-tip]');
    if (!r || !matchMedia('(hover:hover)').matches) return;
    const m = D[+r.dataset.tip];
    tip.classList.toggle('cv', m[16] === 'curbat');
    tipB.innerHTML = esc(titleName(m)) + (m[16] === 'curbat' ? '<span class="cvb">CURBAT</span>' : '');
    tipS.textContent =
      sub(m) +
      ' · ' +
      (isFilm(m) ? 'Ecran ' : 'Corp exterior ') +
      m[4] +
      ' × ' +
      m[5] +
      ' mm' +
      (!isFilm(m) && m[8] && m[9] ? ' · Ecran activ ' + m[8] + ' × ' + m[9] + ' mm' : '');
    tipL.innerHTML = compatTxt(m);
    tipImg.src = PX;
    loadImage(tipImg, m[7], m.ix);
    tip.style.display = 'block';
    requestAnimationFrame(() => tip.classList.add('on'));
  });
  main.addEventListener('mousemove', (e) => {
    if (tip.style.display !== 'block') return;
    const w = tip.offsetWidth,
      h = tip.offsetHeight;
    const x = e.clientX + 28 + w > innerWidth ? e.clientX - 28 - w : e.clientX + 28;
    const y = Math.min(Math.max(8, e.clientY - h / 2), innerHeight - h - 8);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  });
  main.addEventListener('mouseout', (e) => {
    if (e.target.closest('.cut-model[data-tip]') && !e.relatedTarget?.closest?.('.cut-model[data-tip]')) hideTip();
  });
  let CUR = -1;
  function isDetailHash(hash) {
    return hash.startsWith('#phone/') || /^#m\d+$/.test(hash);
  }
  function resolveDetailHash(hash) {
    return modelIndexFromHash(hash, UID_INDEX);
  }
  function rerender() {
    if (isDetailHash(location.hash) && CUR >= 0) {
      const y = scrollY;
      renderDetail(CUR, false, true);
      scrollTo(0, y);
    } else render();
  }
  function initDB() {
    refreshVotes();
  }
  const sid = (x) =>
    String(x)
      .replace(/[^A-Za-z0-9_\-.~:@+]/g, '-')
      .slice(0, 80);
  async function vote(btn) {
    if (btn.id === 'pr1' || btn.id === 'pr0') {
      const v = $('#prm').value.trim().toLowerCase();
      const j = D.findIndex((x) => name(x).toLowerCase() === v);
      if (j < 0 || j === CUR) {
        $('#prmsg').textContent = 'Alege un model din listă.';
        return;
      }
      return doVote(CUR, j, btn.id === 'pr1');
    }
    return doVote(+btn.dataset.a, +btn.dataset.b, btn.dataset.v === '1');
  }
  async function doVote(a, b, ok) {
    const left = D[a]?.[19],
      right = D[b]?.[19];
    if (!left || !right || left === right) return;
    const [uidA, uidB] = [left, right].sort();
    const i = LOCAL_VOTES.findIndex(
      (x) =>
        [x.a, x.b]
          .filter((v) => typeof v === 'string')
          .sort()
          .join('|') === `${uidA}|${uidB}` && x.by === LOCAL_ID
    );
    if (i >= 0 && LOCAL_VOTES[i].ok === ok) LOCAL_VOTES.splice(i, 1);
    else {
      const vote = { a: uidA, b: uidB, ok, by: LOCAL_ID, at: new Date().toISOString() };
      if (i >= 0) LOCAL_VOTES[i] = vote;
      else LOCAL_VOTES.push(vote);
    }
    saveLocalVotes();
    refreshVotes();
    rerender();
  }
  function saveLocalVotes() {
    try {
      localStorage.setItem(LOCAL_VOTE_KEY, JSON.stringify(LOCAL_VOTES));
    } catch (e) {}
  }
  D = EMBEDDED_DATA.m;
  UID_INDEX = new Map(D.map((m, i) => [m[19], i]));
  LOCAL_VOTES = migrateStoredVotes(LOCAL_VOTES, D, UID_INDEX);
  saveLocalVotes();
  FAVORITES = FAVORITES.filter((uid) => UID_INDEX.has(uid));
  RECENTS = RECENTS.filter((uid) => UID_INDEX.has(uid));
  const resolveRef = (value) => (typeof value === 'number' ? value : UID_INDEX.get(value));
  for (const m of D) {
    for (const pos of [10, 13])
      if (Array.isArray(m[pos]))
        m[pos] = m[pos]
          .map((edge) => [resolveRef(edge[0]), ...edge.slice(1)])
          .filter((edge) => Number.isInteger(edge[0]));
  }
  for (const g of EMBEDDED_DATA.g || []) g[1] = g[1].map(resolveRef).filter(Number.isInteger);
  D.forEach((m, i) => (m.ix = i));
  {
    const seen = {};
    GL = [];
    for (const g of EMBEDDED_DATA.g || []) {
      const k = g[1].join(',');
      if (seen[k]) {
        seen[k][2]++;
        continue;
      }
      const x = [g[0], g[1], 0];
      seen[k] = x;
      GL.push(x);
    }
  }
  saveModelLists();
  initDB();
  const initialModel = resolveDetailHash(location.hash);
  if (Number.isInteger(initialModel) && D[initialModel]) {
    renderDetail(initialModel, false);
    if (/^#m\d+$/.test(location.hash)) history.replaceState(null, '', phoneHash(D[initialModel][19]));
  } else render();
}
