/* ポチフル ダッシュボード。
   前半は DOM に触らない純粋な関数（混ぜ方・3日切り・分散）。test_dashboard.py が osascript(JXA) で検証する。
   後半が画面の組み立て。仕様は feed-spec.md。 */
var PochiDash = (function () {
  'use strict';
  var KEEP_DAYS = 3;
  var MAX_RUN = 2; // 同じ source は3枚以上連続させない
  // 表示の上限（新しい順に何件まで）。セール・入荷は新しい数件で足り、以降は似た顔ぶれが続くため（オーナー決定 2026-11-21）。
  // feed.json 自体は各20件のまま。ここに無い source は DEFAULT_CAP。
  // 漫画ポチは3件（オーナー決定 2026-11-21）。
  // マンガ新刊ポチは12件（オーナー決定 2026-11-21。20件あって、他が尽きた末尾に単独で続いたため）。
  var SOURCE_CAP = { kaden: 6, apple: 6, manga: 3, shinkan: 12 };
  // 上のどれにも当たらない source の既定の上限（feed-spec: 各 feed は最大20件。ネタフルの WP も per_page=20）。
  var DEFAULT_CAP = 20;
  // feed 1本から読む件数の上限（feed-spec: 20件。新発売ポチ（食ポチ5サイト分）だけ50件）。feed 側が守らなくても JS 側で打ち切る。
  var FEED_CAP = 20, FEED_CAP_BY_SITE = { shinhatsubai: 50 };
  // 未来日付は今日＋この日数まで（マンガ新刊ポチの「明日発売」は残す。これを超えるものは壊れた日付とみなして捨てる）。
  var FUTURE_DAYS = 2;
  // リンク先の許可リスト。題名の url はポチ各サイトと本体（netaful.jp とそのサブドメイン）の https だけ、
  // 画像のリンク先（image_link）は Amazon の商品ページ（www.amazon.co.jp・短縮 amzn.to）だけ。画像そのもの（image・icon）は https なら任意のホスト。
  var AMAZON_HOSTS = ['www.amazon.co.jp', 'amazon.co.jp', 'amzn.to'];
  // 巡回の帯の幅（日）。1日ごとに帯を分け、日付の新しい順に固める（未来日付も日付ごとに先頭へ）。各日の中で供給元ごとに巡回する
  // （オーナー決定 2026-12-10。2026-11-21 の「表示期間全体を1つの帯」から変更）。
  var BAND_DAYS = 1;
  // 同じ帯の中で source を順番に1枚ずつ出すときの巡回順（チップの並びと同じ。固定なので結果は毎回同じ）。ここに無い source は後ろに初出順。
  var SOURCE_ORDER = ['shinkan', 'conbini', 'fastfood', 'cafe', 'sushi', 'cupmen', 'famires', 'book', 'kaden', 'apple', 'campaign', 'manga', 'netaful'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // 今日（JST）を YYYY-MM-DD で返す
  function jstToday(nowMs) {
    var d = new Date(nowMs + 9 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  // 暦として実在しない日付（2026-13-45、2026-02-31）は NaN
  function dayNum(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
    if (!m) return NaN;
    var t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t);
    if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return NaN;
    return Math.round(t / 86400000);
  }
  function isHttp(u) { return typeof u === 'string' && /^https?:\/\//i.test(u); }
  function isHttps(u) { return typeof u === 'string' && /^https:\/\//i.test(u); }
  // https の URL のホスト名（小文字）。userinfo・バックスラッシュ・不正な形は null。
  function hostOf(u) {
    var m = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::443)?(?:[\/?#]|$)/i.exec(typeof u === 'string' ? u : '');
    return m ? m[1].toLowerCase() : null;
  }
  function isSiteUrl(u) {
    var h = hostOf(u);
    return !!h && (h === 'netaful.jp' || /\.netaful\.jp$/.test(h));
  }
  function isAmazonUrl(u) {
    var h = hostOf(u);
    return !!h && AMAZON_HOSTS.indexOf(h) >= 0;
  }
  function validItem(it) {
    return !!it && typeof it.id === 'string' && it.id && typeof it.title === 'string' && it.title &&
      isSiteUrl(it.url) && !isNaN(dayNum(it.date)) && typeof it.source === 'string' && it.source;
  }

  // feeds: feed.json を読んだオブジェクトの配列（失敗したものは入れない）。
  // 日付の新しい順 → 3日より古いもの・今日＋2日より先のものを捨てる→ id で重複除去 → SOURCE_CAP の source は新しいほうから上限件数まで。
  // そのうえで、帯（BAND_DAYS。いまは1日）の中は source を SOURCE_ORDER の順に1枚ずつ巡回して並べる（各 source 内は元の新しい順のまま）。帯どうしは新しい順。
  function mix(feeds, today) {
    var td = dayNum(today), floor = td - KEEP_DAYS, ceil = td + FUTURE_DAYS, all = [], seq = 0;
    function band(d) { return Math.floor((td - d) / BAND_DAYS); }
    (feeds || []).forEach(function (f) {
      if (!f || !Array.isArray(f.items)) return;
      var fcap = FEED_CAP_BY_SITE[f.site] || FEED_CAP;
      f.items.slice(0, fcap).forEach(function (it) {
        if (validItem(it) && dayNum(it.date) <= ceil) all.push({ it: it, d: dayNum(it.date), n: seq++ });
      });
    });
    all.sort(function (a, b) { return (b.d - a.d) || (a.n - b.n); });
    var seen = {}, count = {}, kept = [];
    all.forEach(function (x) {
      if (x.d < floor || seen[x.it.id]) return;
      seen[x.it.id] = true;
      var s = x.it.source, cap = SOURCE_CAP[s] !== undefined ? SOURCE_CAP[s] : DEFAULT_CAP;
      if ((count[s] || 0) >= cap) return;
      count[s] = (count[s] || 0) + 1;
      kept.push(x);
    });
    var out = [], i = 0;
    while (i < kept.length) {
      var j = i, buckets = {}, names = [];
      while (j < kept.length && band(kept[j].d) === band(kept[i].d)) {
        var k = kept[j].it.source;
        if (!buckets[k]) { buckets[k] = []; names.push(k); }
        buckets[k].push(kept[j].it);
        j++;
      }
      names.sort(function (a, b) { return rank(a, names) - rank(b, names); });
      for (var left = j - i; left > 0;) {
        names.forEach(function (k2) { if (buckets[k2].length) { out.push(buckets[k2].shift()); left--; } });
      }
      i = j;
    }
    return out;
  }
  // 巡回順の位置。SOURCE_ORDER に無いものは、その日の初出順で後ろに並ぶ
  function rank(k, names) {
    var r = SOURCE_ORDER.indexOf(k);
    return r >= 0 ? r : SOURCE_ORDER.length + names.indexOf(k);
  }

  // WordPress のタイトル（title.rendered）を平文にする。タグは落とし、実体参照は1回だけ戻す。
  // 結果は textContent で表示するので、innerHTML には一切渡さない。
  var NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '\u2026', ndash: '\u2013', mdash: '\u2014',
    lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d' };
  function decodeTitle(s) {
    return String(s == null ? '' : s).replace(/<[^>]*>/g, '').replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, function (m, dec, hex, name) {
      if (name) return Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : m;
      var cp = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return m;
      return cp > 0xffff ? String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff)) : String.fromCharCode(cp);
    }).replace(/\s+/g, ' ').trim();
  }

  // ネタフルの WordPress REST（posts の配列）を feed-spec の feed オブジェクトにする。壊れた投稿は黙って捨てる。
  function fromWp(posts) {
    var items = [];
    (Array.isArray(posts) ? posts : []).forEach(function (p) {
      if (!p || p.id == null || !isSiteUrl(p.link) || typeof p.date !== 'string') return;
      var title = decodeTitle(p.title && p.title.rendered);
      var it = { id: 'netaful:' + p.id, title: title, url: p.link, date: p.date.slice(0, 10), source: 'netaful', source_name: 'ネタフル' };
      if (isHttp(p.jetpack_featured_media_url)) it.image = p.jetpack_featured_media_url;
      if (validItem(it)) items.push(it);
    });
    return { version: 1, site: 'netaful', site_name: 'ネタフル', site_url: 'https://netaful.jp/', items: items };
  }

  // 同じ source が3枚以上連続しないよう、3枚目になるものを後ろの別 source の item と入れ替える。
  // 入れ替え相手は同じ日付のものだけ（日付ごとの固まりを崩さない）。同じ日に別 source が無ければそのまま。
  function spread(items) {
    var a = items.slice();
    for (var i = MAX_RUN; i < a.length; i++) {
      if (a[i].source === a[i - 1].source && a[i].source === a[i - 2].source) {
        for (var j = i + 1; j < a.length; j++) {
          if (a[j].date !== a[i].date) break;
          if (a[j].source !== a[i].source) {
            var t = a[i]; a[i] = a[j]; a[j] = t;
            break;
          }
        }
      }
    }
    return a;
  }

  // off: チップをオフにした source のキー配列
  function visible(items, off) {
    var o = {};
    (off || []).forEach(function (k) { o[k] = true; });
    return spread(items.filter(function (it) { return !o[it.source]; }));
  }

  // 読み込み結果（fetchFeed の結果の配列。失敗は null）を表示用にまとめる。成功した feed が1本も無ければ ok:false（新着ゼロとは区別する）。
  function settle(res, today) {
    var good = (res || []).filter(Boolean);
    return good.length ? { ok: true, items: mix(good, today) } : { ok: false, items: [] };
  }

  return { jstToday: jstToday, mix: mix, settle: settle, spread: spread, visible: visible, isHttp: isHttp, isHttps: isHttps,
    isSiteUrl: isSiteUrl, isAmazonUrl: isAmazonUrl, dayNum: dayNum, decodeTitle: decodeTitle, fromWp: fromWp };
})();

/* ---------------- 画面 ---------------- */
if (typeof document !== 'undefined') (function () {
  'use strict';
  var VIEW_KEY = 'pochi.view', OFF_KEY = 'pochi.chipsOff';
  function load(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function save(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* 使えなくても動く */ } }

  var tabs = [].slice.call(document.querySelectorAll('.pf-tab'));
  var panels = { links: document.getElementById('view-links'), dash: document.getElementById('view-dash') };
  var tabBar = document.getElementById('pf-tabs');
  var dash = document.getElementById('view-dash');
  if (!tabs.length || !panels.links || !dash) return;
  tabBar.hidden = false;

  var status = document.getElementById('dash-status');
  var list = document.getElementById('dash-list');
  var chips = [].slice.call(document.querySelectorAll('.pf-chip'));
  var feedUrls = [];
  try { feedUrls = JSON.parse(dash.getAttribute('data-feeds')) || []; } catch (e) { feedUrls = []; }
  var wpUrl = dash.getAttribute('data-wp') || '';
  var sites = {};
  chips.forEach(function (c) {
    sites[c.getAttribute('data-source')] = { name: c.getAttribute('data-name'), color: c.getAttribute('data-color'), icon: c.getAttribute('data-icon') };
  });

  var off = [];
  try { off = JSON.parse(load(OFF_KEY) || '[]'); if (!Array.isArray(off)) off = []; } catch (e) { off = []; }
  function syncChips() {
    chips.forEach(function (c) { c.setAttribute('aria-pressed', off.indexOf(c.getAttribute('data-source')) < 0 ? 'true' : 'false'); });
  }
  syncChips();

  var mixed = null, loading = false;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function fmtDate(s) {
    var m = /^\d{4}-(\d{2})-(\d{2})$/.exec(s);
    return m ? (+m[1]) + '/' + (+m[2]) : s;
  }

  function thumb(it, site) {
    var box = el('span', 'dc-thumb');
    var src = PochiDash.isHttps(it.image) ? it.image : (PochiDash.isHttps(it.icon) ? it.icon : null);
    var img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    if (src) {
      img.src = src;
      if (src === it.icon && src !== it.image) box.className += ' is-icon';
    } else {
      box.className += ' is-band';
      box.style.setProperty('--c', (site && site.color) || '');
      if (site && site.icon) img.src = site.icon; else img = null;
    }
    if (img) box.appendChild(img);
    var a = document.createElement('a');
    a.className = 'dc-imglink';
    if (PochiDash.isHttps(it.image) && PochiDash.isAmazonUrl(it.image_link)) {
      a.href = it.image_link;
      a.target = '_blank';
      a.rel = 'nofollow sponsored noopener';
      a.setAttribute('aria-label', it.title + '（商品ページを開く）');
    } else {
      a.href = it.url;
      a.tabIndex = -1;
      a.setAttribute('aria-hidden', 'true'); // 題名リンクと同じ行き先なので読み上げは重ねない
    }
    a.appendChild(box);
    return a;
  }

  function card(it) {
    var site = sites[it.source];
    var li = el('li', 'dc');
    li.style.setProperty('--c', (site && site.color) || '');
    li.appendChild(thumb(it, site));
    var body = el('div', 'dc-body');
    var meta = el('p', 'dc-meta');
    meta.appendChild(el('span', 'dc-badge', (site && site.name) || it.source_name || it.source));
    var t = el('time', 'dc-date', fmtDate(it.date));
    t.setAttribute('datetime', it.date);
    meta.appendChild(t);
    body.appendChild(meta);
    var h = el('h3', 'dc-title');
    var a = el('a', null, it.title);
    a.href = it.url;
    a.title = it.title; // 2行で切れたときの全文（カーソルを載せると出る）
    h.appendChild(a);
    body.appendChild(h);
    // brand（食ポチのチェーン名・メーカー名）は価格の前に出す
    var note = [it.brand, it.note].filter(Boolean).join(' ');
    if (note) body.appendChild(el('p', 'dc-note', note));
    li.appendChild(body);
    return li;
  }

  function render() {
    list.textContent = '';
    if (!mixed) return;
    var items = PochiDash.visible(mixed, off);
    if (!items.length) {
      status.hidden = false;
      status.textContent = '';
      status.appendChild(document.createTextNode(mixed.length ? '選んだポチの新着はまだありません。' : '新着はまだありません。'));
      return;
    }
    status.hidden = true;
    var frag = document.createDocumentFragment();
    items.forEach(function (it) { frag.appendChild(card(it)); });
    list.appendChild(frag);
  }

  function fetchFeed(url) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    return fetch(url, ctl ? { signal: ctl.signal } : {}).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(function (j) { if (timer) clearTimeout(timer); return j; },
      function () { if (timer) clearTimeout(timer); return null; }); // 1つ失敗しても他は出す
  }

  function loadFeeds() {
    if (mixed || loading) return;
    loading = true;
    status.hidden = false;
    status.textContent = '新着を読み込み中…';
    var jobs = feedUrls.map(fetchFeed);
    if (wpUrl) jobs.push(fetchFeed(wpUrl).then(function (j) { return Array.isArray(j) ? PochiDash.fromWp(j) : null; }));
    Promise.all(jobs).then(function (res) {
      var r = PochiDash.settle(res, PochiDash.jstToday(Date.now()));
      loading = false;
      if (!r.ok) { fail(); return; }
      mixed = r.items;
      render();
    }).catch(function () { loading = false; fail(); });
  }

  // 1本も読めなかった／組み立てで例外が出たとき。mixed は null のままなので、ボタンかタブの切り替えで読み直せる。
  function fail() {
    mixed = null;
    list.textContent = '';
    status.hidden = false;
    status.textContent = '新着を読み込めませんでした。';
    var b = el('button', 'dash-retry', 'もう一度読み込む');
    b.type = 'button';
    b.addEventListener('click', loadFeeds);
    status.appendChild(document.createTextNode(' '));
    status.appendChild(b);
  }

  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      var k = c.getAttribute('data-source'), i = off.indexOf(k);
      if (i < 0) off.push(k); else off.splice(i, 1);
      save(OFF_KEY, JSON.stringify(off));
      syncChips();
      render();
    });
  });

  function show(name, persist) {
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-view') === name;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
    panels.links.hidden = name !== 'links';
    panels.dash.hidden = name !== 'dash';
    if (persist) save(VIEW_KEY, name);
    if (name === 'dash') loadFeeds();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { show(t.getAttribute('data-view'), true); });
    t.addEventListener('keydown', function (e) {
      var n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (n < 0) return;
      e.preventDefault();
      n = (n + tabs.length) % tabs.length;
      tabs[n].focus();
      show(tabs[n].getAttribute('data-view'), true);
    });
  });

  show(load(VIEW_KEY) === 'dash' ? 'dash' : 'links', false);
})();
