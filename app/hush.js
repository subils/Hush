/* Hush: a quiet home screen for LG webOS TVs. ES5 only: webOS 5 runs Chromium 68. */
(function () {
  "use strict";
  var C = window.CONFIG || {}, TV = window.TV_APPS || { apps: [], inputs: [] };
  var COLS = 5, K = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, BACK: 461 };
  var $ = function (id) { return document.getElementById(id); };

  // [name, slug, tile colour, glow colour]. Optional artwork: logos/<slug>.png and glow/<slug>.png.
  var BRANDS = [
    [/netflix/i, "netflix", "#F2F2F4", "#E50914"], [/youtube/i, "youtube", "#F2F2F4", "#FF0033"],
    [/prime/i, "prime", "#1560F5", "#1A5CFF"],     [/disney/i, "disney", "#13296F", "#1E3FC0"],
    [/hbo|^max$/i, "hbo", "#4A2BEB", "#5A2BE6"],   [/apple tv/i, "apple", "#000000", "#6E6E73"],
    [/movistar/i, "movistar", "#0A8BE8", "#019DF4"], [/3cat|tv3/i, "3cat", "#F2F2F4", "#E3104E"],
    [/twitch/i, "twitch", "#9146FF", "#9146FF"],   [/dazn/i, "dazn", "#09111C", "#D9D21C"],
    [/rtve/i, "rtve", "#000000", "#F26B1D"],       [/filmin/i, "filmin", "#36383A", "#16E08F"],
    [/plex/i, "plex", "#1F1F1F", "#E5A00D"],       [/rakuten/i, "rakuten", "#F2F2F4", "#BF0000"]
  ];

  /* ---------- webOS ---------- */
  var calls = [];
  function luna(uri, params, cb) {
    if (!window.PalmServiceBridge) { if (cb) cb({ returnValue: true }); return; } // desktop preview
    var b = new window.PalmServiceBridge();
    calls.push(b); // keep a reference until it answers
    b.onservicecallback = function (msg) {
      calls.splice(calls.indexOf(b), 1);
      var r; try { r = JSON.parse(msg); } catch (e) { r = {}; }
      if (cb) cb(r);
    };
    b.call(uri, JSON.stringify(params || {}));
  }
  function launch(id) {
    luna("luna://com.webos.applicationManager/launch", { id: id, params: {} }, function (r) {
      if (r.returnValue === false) $("msg").textContent = r.errorText || "Could not open " + id;
    });
  }
  function helper(method) { luna("luna://com.gsubils.hush.service/" + method, {}); }
  function onParams(raw) {
    var p = {}; try { p = JSON.parse(raw || "{}"); } catch (e) {}
    if (p.hush === "off") { helper("disable"); setTimeout(function () { window.close(); }, 1500); }
  }

  /* ---------- Tiles ---------- */
  function brand(name) {
    for (var i = 0; i < BRANDS.length; i++) if (BRANDS[i][0].test(name)) return BRANDS[i];
    return null;
  }

  function makeTile(app) {
    var b = brand(app.name), el = document.createElement("div"), img = new Image();
    el.className = "tile";
    el.item = { name: app.name, glow: b ? b[1] : null, color: b ? b[3] : app.color, open: function () { launch(app.id); } };
    function label() { el.innerHTML = "<b></b>"; el.firstChild.textContent = app.name; }
    function icon() {
      if (!app.icon) return label();
      el.style.backgroundColor = app.bg || app.color || "#1B1B20";
      img.className = "icon"; img.onerror = label; img.src = app.icon;
    }
    el.appendChild(img);
    if (b) { el.style.backgroundColor = b[2]; img.onerror = icon; img.src = "logos/" + b[1] + ".png"; }
    else icon();
    return el;
  }

  var SYM = {
    tv: '<rect x="6" y="12" width="36" height="24" rx="3" fill="none" stroke="#fff" stroke-width="2.5"/><path d="M17 42h14" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>',
    hdmi: '<path d="M7 20h28l6 4-6 4H7z" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/><path d="M14 28v3h20v-3" fill="none" stroke="#fff" stroke-width="2.5"/>'
  };
  function makeInput(it) {
    var el = document.createElement("div");
    el.className = "tile input" + (it.on ? "" : " off");
    el.innerHTML = '<div class="in-ico"><svg viewBox="0 0 48 48">' + SYM[it.sym] + '</svg></div><div class="in-lbl"></div>';
    el.lastChild.textContent = it.label;
    el.item = { name: it.label, open: function () { launch(it.id); } };
    return el;
  }

  var HOUSE = '<svg viewBox="0 0 54 54" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M14 25.5L27 15l13 10.5"/><path d="M18 22.5V38h18V22.5"/><path d="M24 38v-8h6v8"/></svg>';
  function makeCapsule() {
    var el = document.createElement("div");
    el.className = "pill";
    el.innerHTML = '<span class="time"></span><span class="home">' + HOUSE + "</span>";
    function tick() { var d = new Date(); el.firstChild.textContent = d.getHours() + ":" + ("0" + d.getMinutes()).slice(-2); }
    tick(); setInterval(tick, 10000);
    el.item = { name: null, open: function () { launch("com.webos.app.home"); } };
    return el;
  }

  /* ---------- Glow: the focused app's colour, cross-faded between two layers ---------- */
  var glows = [$("glow-a"), $("glow-b")], glowIdx = 0, glowKey = null, art = {};
  function glowFor(item) {
    var g = item.glow || (item.color ? null : "default");
    if (g && art[g]) return "url(glow/" + g + ".png) no-repeat";
    var c = item.color || "#3A3A55";
    return "radial-gradient(70px 53px at 67px 62px, " + c + ", " + c + "00)";
  }
  function setGlow(item) {
    var key = glowFor(item);
    if (key === glowKey) return;
    glowKey = key;
    var back = glows[1 - glowIdx];
    back.style.background = key;
    back.className = "glow on";
    glows[glowIdx].className = "glow";
    glowIdx = 1 - glowIdx;
  }

  /* ---------- Layout and focus ---------- */
  var pageEl = $("page"), nameEl = $("appname"), ring = $("ring");
  var rows = [], cur = { r: 1, c: 0 }, focused = null, scrolled = false;

  function addRow(items, make, dock) {
    var row = document.createElement("div"), holder = row, tiles = [];
    row.className = dock ? "row dock" : "row";
    if (dock) { holder = document.createElement("div"); holder.className = "tray"; row.appendChild(holder); }
    for (var i = 0; i < items.length; i++) tiles.push(holder.appendChild(make(items[i])));
    $("rows").appendChild(row);
    rows.push(tiles);
  }

  function render() {
    var el = rows[cur.r][cur.c];
    if (focused) focused.className = focused.className.replace(" focus", "");
    el.className += " focus";
    focused = el;
    if (el.pos) ring.style.transform = "translate(" + (el.pos[0] - 17) + "px," + (el.pos[1] - 11.5) + "px)";
    ring.className = el.pos ? "" : "hide";
    if (el.item.name) nameEl.textContent = el.item.name;
    setGlow(el.item);
    var down = cur.r > 1; // past the dock, the page slides up one row at a time
    pageEl.style.transform = "translateY(" + (down ? -(430 + (cur.r - 2) * 262) : 0) + "px)";
    if (down !== scrolled) { pageEl.className = down ? "scrolled" : ""; scrolled = down; }
  }

  function move(key) {
    var r = cur.r, c = cur.c;
    if (key === K.OK) { sound("click"); return rows[r][c].item.open(); }
    if (key === K.LEFT) c--; else if (key === K.RIGHT) c++;
    else if (key === K.UP) r--; else if (key === K.DOWN) r++;
    else return;
    while (r > 0 && r < rows.length - 1 && !rows[r].length) r += r > cur.r ? 1 : -1; // skip an empty dock
    if (r < 0 || r >= rows.length || !rows[r].length) return sound("navigate", 0.72, 0.6); // an edge
    if (r !== cur.r) c = r === 0 ? rows[0].length - 1 : Math.min(c, rows[r].length - 1);
    if (c < 0 || c >= rows[r].length) return sound("navigate", 0.72, 0.6);
    cur.r = r; cur.c = c;
    sound("navigate");
    render();
  }

  function positions() { // read layout once: every read is expensive on the TV
    for (var r = 1; r < rows.length; r++)
      for (var c = 0; c < rows[r].length; c++)
        if (!rows[r][c].pos) rows[r][c].pos = [rows[r][c].offsetLeft, rows[r][c].offsetTop];
  }

  function hex(c) { return /^#[0-9a-f]{6}$/i.test(c || "") ? c : null; }

  function rank(list, name) {
    for (var i = 0; i < list.length; i++) if (list[i].toLowerCase() === name.toLowerCase()) return i;
    return list.length;
  }

  function build() {
    // Only the apps listed in config.js, with their names; everything else on the TV stays hidden.
    var apps = [];
    for (var i = 0; i < (C.apps || []).length; i++)
      for (var j = 0; j < TV.apps.length; j++)
        if (TV.apps[j].id === C.apps[i].id) {
          var a = TV.apps[j];
          apps.push({ id: a.id, name: C.apps[i].name, icon: a.icon, bg: a.bg, color: hex(a.iconColor) });
        }
    var dock = C.dock || [], order = C.order || [];
    var top = apps.filter(function (a) { return rank(dock, a.name) < dock.length; });
    var rest = apps.filter(function (a) { return top.indexOf(a) < 0; });
    top.sort(function (x, y) { return rank(dock, x.name) - rank(dock, y.name); });
    rest.sort(function (x, y) { return rank(order, x.name) - rank(order, y.name) || x.name.localeCompare(y.name); });

    var cap = makeCapsule();
    $("pills").appendChild(cap);
    rows.push([cap]);
    addRow(top, makeTile, true);
    for (var s = 0; s < rest.length; s += COLS) addRow(rest.slice(s, s + COLS), makeTile, false);

    var inputs = [{ id: "com.webos.app.livetv", label: "TV", sym: "tv", on: true }];
    for (var n = 0; n < (TV.inputs || []).length; n++) {
      var m = /^com\.webos\.app\.hdmi(\d+)$/.exec(TV.inputs[n].appId || "");
      if (m) inputs.push({ id: m[0], label: "HDMI " + m[1], sym: "hdmi", on: TV.inputs[n].connected });
    }
    addRow(inputs, makeInput, false);

    positions();
    cur.r = top.length ? 1 : 2;
    render();

    BRANDS.concat([[0, "default"]]).forEach(function (b) { // optional glow artwork, used once loaded
      var im = new Image();
      im.onload = function () { art[b[1]] = true; if (focused) { glowKey = null; setGlow(focused.item); } };
      im.src = "glow/" + b[1] + ".png";
    });
  }

  /* ---------- Sounds: decoded once, played through Web Audio for no lag ---------- */
  var audio = null, sounds = {}, VOLUME = 0.6;
  function loadSounds() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio = new AC();
    ["navigate", "click", "back"].forEach(function (k) {
      var x = new XMLHttpRequest();
      x.open("GET", "sounds/" + k + ".wav");
      x.responseType = "arraybuffer";
      x.onload = function () { if (x.response) audio.decodeAudioData(x.response, function (b) { sounds[k] = b; }, function () {}); };
      x.send();
    });
  }
  function sound(k, rate, vol) {
    if (!sounds[k]) return;
    if (audio.state === "suspended") audio.resume();
    var src = audio.createBufferSource(), gain = audio.createGain();
    src.buffer = sounds[k];
    src.playbackRate.value = rate || 1;
    gain.gain.value = (vol || 1) * VOLUME;
    src.connect(gain); gain.connect(audio.destination);
    src.start(0);
  }

  /* ---------- Keys: one move per frame, at most two queued ---------- */
  var queue = [], ticking = false;
  function tick() {
    move(queue.shift());
    if (queue.length) requestAnimationFrame(tick); else ticking = false;
  }
  var seenAt = 0; // tells the helper the remote's keys reach the screen (see service.js)
  window.addEventListener("keydown", function (e) {
    if (Date.now() - seenAt > 400) { seenAt = Date.now(); helper("seen"); }
    if (e.keyCode === K.BACK) { e.preventDefault(); return sound("back"); } // this is home: Back goes nowhere
    if (queue.length < 2) queue.push(e.keyCode);
    if (!ticking) { ticking = true; requestAnimationFrame(tick); }
  });

  function fit() { // a fixed 1920x1080 stage, scaled to the real screen
    var st = $("stage"), s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    st.style.webkitTransform = st.style.transform = s === 1 ? "" : "scale(" + s + ")";
  }
  window.addEventListener("resize", fit);
  window.onerror = function (m) { $("msg").textContent = m; };
  document.addEventListener("webOSRelaunch", function (e) { onParams(JSON.stringify(e.detail || {})); });

  fit();
  build();
  loadSounds();
  if (window.PalmSystem) onParams(window.PalmSystem.launchParams);
  setTimeout(function () { helper("start"); }, 1500);
})();
