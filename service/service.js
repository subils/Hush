/*
 * Hush helper, a webOS service (Node 8.12).
 *
 *  - Home opens Hush. It starts the invisible native app com.gsubils.hush.relay (relay/relay.c), which
 *    owns the remotes, forwards every key except Home to webOS and reports Home over a socket.
 *  - The remote must never die. The relay only starts with Hush on screen, and never in the first
 *    two minutes after a cold boot. Until a forwarded arrow key is seen by Hush, it is on trial; if
 *    two presses in a row do not reach the screen, it lets go of the remotes and waits.
 *  - Power on opens Hush. It follows the power state over LG's local API (ssap.js) and, when the
 *    screen comes back, puts Hush on top of whatever input webOS restores. A persistent Activity
 *    Manager job calls `tick` every 10 s, which keeps this service running, even after a cold boot.
 *  - Developer Mode stays alive: once a day it asks LG to extend the session, like the app's button.
 *
 * Methods: start, tick, seen, status, pause (until reboot), resume, disable, enable, renew.
 */
'use strict';
var fs = require('fs');
var net = require('net');
var https = require('https');
var Service = require('webos-service');

var APP = 'com.gsubils.hush';
var NAME = APP + '.service';
var RELAY = APP + '.relay';
var service = new Service(NAME);

var RUN = '/tmp/hush';               // this boot only (tmpfs)
var KEEP = __dirname + '/state';     // survives reboots, not reinstalls
var LOG = RUN + '/helper.log';
var SOCK = RUN + '/relay.sock';

function mkdir(d) { try { fs.mkdirSync(d); } catch (e) { if (e.code !== 'EEXIST') return false; } return true; }
mkdir(RUN);
if (!mkdir(KEEP)) KEEP = RUN;

function log(msg) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 128 * 1024) fs.renameSync(LOG, LOG + '.1');
    fs.appendFileSync(LOG, new Date().toISOString() + ' ' + msg + '\n');
  } catch (e) {}
}
function flag(dir, name, on) {
  var p = dir + '/' + name;
  if (on === undefined) return fs.existsSync(p);
  try { if (on) fs.writeFileSync(p, String(Date.now())); else if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
}
function off() { return flag(KEEP, 'disabled'); }
function uptime() { try { return Math.round(+fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]); } catch (e) { return 0; } }
function readNum(p) { try { return +fs.readFileSync(p, 'utf8') || 0; } catch (e) { return 0; } }
function launch(id, cb) {
  service.call('luna://com.webos.applicationManager/launch', { id: id, params: {} }, function (r) {
    var p = r.payload || {};
    if (cb) cb(p.returnValue ? null : (p.errorText || JSON.stringify(p)));
  });
}

// Stay resident, so `tick` answers instead of starting Node every 10 s.
service.activityManager.create('hush-keepalive', function () {});

function openHush(reason) {
  if (off()) return;
  launch(APP, function (err) { log('open (' + reason + '): ' + (err || 'ok')); });
}

/* ---------- Relay ----------
 * Only native apps may read /dev/input, so the key relay is one. It connects to this socket; when
 * the socket closes, it lets go of the remotes and exits. */
var relay = null, relayMode = 'stopped', exits = [], restartTimer = null, connectTimer = null, starting = false;
var MIN_UPTIME = 120;  // s. Grabbing the remotes earlier in a cold boot left them dead
var healthy = false;   // a forwarded key reached Hush since the relay last started
var missTimer = null, misses = 0, failures = 0, backoffUntil = 0;

try { fs.chmodSync(RUN, 511); } catch (e) {} // 0777: the relay runs as another user
try { fs.unlinkSync(SOCK); } catch (e) {}
net.createServer(function (sock) {
  if (relay) return sock.destroy();
  clearTimeout(connectTimer); starting = false;
  relay = sock; relayMode = 'connected';
  var buf = '';
  sock.setEncoding('utf8');
  sock.on('data', function (d) {
    var lines = (buf + d).split('\n'); buf = lines.pop();
    lines.forEach(function (l) {
      if (l === 'HOME') openHush('home');
      else if (l === 'IRHOME') setTimeout(function () { openHush('home'); }, 600); // webOS saw it too
      else if (l === 'POWER') onPowerKey(sock);
      else if (l === 'KEY') onForwardedKey();
      else if (l.indexOf('READY') === 0) { relayMode = l.slice(6); log('relay ready: ' + relayMode); }
      else if (l === 'ESCAPE') { log('Home x5: relay paused until reboot'); flag(RUN, 'paused', true); }
      else if (l && l !== 'EXIT') log('relay: ' + l);
    });
  });
  sock.on('error', function () {});
  sock.on('close', function () { if (relay === sock) relayGone('disconnected'); });
}).on('error', function (e) { log('relay socket: ' + e.message); })
  .listen(SOCK, function () { try { fs.chmodSync(SOCK, 438); } catch (e) {} }); // 0666

function relayGone(why) {
  relay = null; relayMode = 'stopped'; starting = false; healthy = false;
  clearTimeout(missTimer); missTimer = null; misses = 0;
  log('relay ' + why);
  if (flag(RUN, 'paused') || off()) return;
  if (Date.now() < backoffUntil) return startRelay();
  var now = Date.now();
  exits = exits.filter(function (t) { return now - t < 300000; }).concat(now);
  if (exits.length > 5) { log('relay keeps failing: paused until reboot'); flag(RUN, 'paused', true); return; }
  clearTimeout(restartTimer);
  restartTimer = setTimeout(startRelay, [1, 2, 5, 10, 30][exits.length - 1] * 1000);
}
function startRelay() {
  if (relay || starting || off() || flag(RUN, 'paused')) return;
  clearTimeout(restartTimer);
  var wait = Math.max(backoffUntil - Date.now(), (MIN_UPTIME - uptime()) * 1000);
  if (wait > 0) { restartTimer = setTimeout(startRelay, wait + 500); return; }
  // Checked on Hush only, until it has passed once this boot: onForeground starts it there.
  if (foreground !== APP && !flag(RUN, 'checked')) return;
  starting = true; relayMode = 'starting';
  launch(RELAY, function (err) { if (err) log('relay launch: ' + err); });
  clearTimeout(connectTimer);
  connectTimer = setTimeout(function () { if (!relay) relayGone('did not connect in 8 s'); }, 8000);
}
function stopRelay() { if (relay) try { relay.end('STOP\n'); } catch (e) {} }

/* The trial. With Hush on screen, every arrow the relay forwards must show up as a keydown in the
 * app (`seen`) within 2.5 s. Two misses in a row: webOS is not getting the keys, so the relay lets
 * go and the remote talks to webOS directly again. It tries again in 2 minutes, with Hush on
 * screen; after 3 failures it stays off until the next reboot. */
function onForwardedKey() {
  if (foreground !== APP || missTimer) return;
  missTimer = setTimeout(function () {
    missTimer = null;
    if (foreground !== APP || !relay || ++misses < 2) return;
    failures++;
    log('keys are not reaching the screen: relay stopped (' + failures + '/3)');
    if (failures >= 3) flag(RUN, 'paused', true);
    backoffUntil = Date.now() + 120000;
    stopRelay();
  }, 2500);
}
function onSeen() {
  clearTimeout(missTimer); missTimer = null; misses = 0;
  if (relay && !healthy) { healthy = true; failures = 0; flag(RUN, 'checked', true); log('relay checked: keys reach the screen'); }
}

/* ---------- Power ---------- */
/* A watchdog: every 10 s it calls `tick`, which starts the service and the relay again if either
 * has died. webOS keeps it across a real power off and starts the service about a minute into the
 * boot; the relay still waits for MIN_UPTIME. */
var ACTIVITY = APP + '.boot';
function ensureActivity() {
  service.call('luna://com.palm.activitymanager/create', {
    activity: {
      name: ACTIVITY, description: 'Hush: keep the helper running',
      type: { foreground: true, persist: true }, schedule: { interval: '10s', precise: true },
      callback: { method: 'luna://' + NAME + '/tick', params: {} }
    },
    start: true, replace: true, subscribe: false
  }, function (r) { var p = r.payload || {}; log('watchdog: ' + (p.returnValue ? 'ok' : p.errorText)); });
  service.call('luna://com.palm.activitymanager/cancel', { activityName: APP + '.boot-now' }, function () {});
}

/* webOS restores the last input about 0.6 s after the screen turns on. Launching earlier loses the
 * race, so Hush waits for it and goes on top. HDMI-CEC sources can grab the screen again a few
 * times while they wake, so for 15 s every switch away is answered (8 at most, 1 s apart). */
var ssap = null, powerState = null, foreground = '', emptyInput = null, usedInput = null;
var guardUntil = 0, guardLaunches = 0, guardLast = 0, wakeTimer = null, guardTimer = null;
var GUARD_MS = 15000, GUARD_MAX = 8, GUARD_GAP = 1000;

function wake() {
  log('screen on');
  guardUntil = Date.now() + GUARD_MS; guardLaunches = 0; guardLast = 0;
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(function () {
    if (!guardLaunches) { guardLaunches++; guardLast = Date.now(); openHush('power'); }
  }, 1200);
}
function onPower(p) {
  var st = (p.state || '?') + (p.processing ? ' / ' + p.processing : ''), prev = powerState;
  if (st !== prev) log('power: ' + st);
  powerState = st;
  if (prev && p.state === 'Active' && !p.processing && prev.split(' / ')[0] !== 'Active') {
    if (/Suspend/.test(prev)) setMode('suspend');
    wake();
  }
}
function onForeground(p) {
  var id = p.appId || '';
  if (id) foreground = id;
  if (id === APP) startRelay();
  if (!id || id === APP || Date.now() > guardUntil || guardLaunches >= GUARD_MAX) return;
  clearTimeout(wakeTimer); clearTimeout(guardTimer);
  guardTimer = setTimeout(function () {
    if (foreground === APP || Date.now() > guardUntil || guardLaunches >= GUARD_MAX) return;
    guardLaunches++; guardLast = Date.now();
    log(foreground + ' took the screen: back on top (' + guardLaunches + '/' + GUARD_MAX + ')');
    openHush('power');
  }, guardLast ? Math.max(0, GUARD_GAP - (Date.now() - guardLast)) : 0);
}

/* Power off: the relay holds the key (up to 800 ms) while an empty HDMI input becomes the "last
 * input", then lets it through. Next power on shows black, not a set-top box, until Hush opens.
 * Switching later, once webOS is already shutting down, is too late: it has saved the input. */
function refreshInputs() {
  if (ssap) ssap.request('ssap://tv/getExternalInputList', {}, function (err, p) {
    var free = (p.devices || []).filter(function (d) { return /^com\.webos\.app\.hdmi\d$/.test(d.appId || '') && !d.connected; });
    var used = (p.devices || []).filter(function (d) { return /^com\.webos\.app\.hdmi\d$/.test(d.appId || '') && d.connected; });
    if (!err) { emptyInput = free.length ? free[free.length - 1].appId : null; usedInput = used.length ? used[0].appId : null; }
  });
}
/* Only when the TV is known to suspend (Quick Start+ on). If it powers off for real, Hush cannot
 * start by itself at boot, so the TV is left on a connected input instead of an empty one. */
function mode() { try { return fs.readFileSync(KEEP + '/power-mode', 'utf8'); } catch (e) { return 'cold'; } }
function setMode(m) { if (mode() !== m) { try { fs.writeFileSync(KEEP + '/power-mode', m); } catch (e) {} log('power mode: ' + m); } }
function onPowerKey(sock) {
  var sent = false, id = mode() === 'suspend' ? emptyInput : usedInput;
  function go() { if (!sent) { sent = true; try { sock.write('GO\n'); } catch (e) {} } }
  if (!id || off() || powerState !== 'Active' || foreground === id) return go();
  setTimeout(go, 600);
  launch(id, function (err) { log('power key: parked on ' + id + ': ' + (err || 'ok')); setTimeout(go, 150); });
}

// Suspend without SSAP: the wall clock jumps, the monotonic one does not.
var skew = null;
setInterval(function () {
  var t = process.hrtime(), s = Date.now() - (t[0] * 1000 + t[1] / 1e6);
  if (skew !== null && s - skew > 8000 && Date.now() > guardUntil)
    setTimeout(function () { if (Date.now() > guardUntil) wake(); }, 1500);
  skew = s;
}, 2000);

(function () {
  var key = null;
  try { key = JSON.parse(fs.readFileSync(__dirname + '/ssap-key.json', 'utf8')).key; } catch (e) {}
  if (!key) return log('no pairing key: power on is not followed (npm run pair)');
  ssap = require('./ssap')({ host: '127.0.0.1', key: key, log: log });
  ssap.subscribe('ssap://com.webos.service.tvpower/power/getPowerState', onPower);
  ssap.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo', onForeground);
  setTimeout(refreshInputs, 3000); setInterval(refreshInputs, 600000);
})();

/* ---------- Developer Mode ---------- */
function lge(path, cb) {
  var token;
  try { token = fs.readFileSync('/var/luna/preferences/devmode_enabled', 'utf8').trim(); } catch (e) { return cb('no session token'); }
  if (!/^[0-9A-Za-z]+$/.test(token)) return cb('unexpected token');
  var req = https.get('https://developer.lge.com/secure/' + path + '?sessionToken=' + token, function (res) {
    var body = '';
    res.on('data', function (d) { body += d; if (body.length > 4096) req.abort(); });
    res.on('end', function () { cb(null, res.statusCode, body.slice(0, 300).replace(/\s+/g, ' ')); });
  });
  req.setTimeout(20000, function () { req.abort(); });
  req.on('error', function (e) { cb(e.message); });
}
function renew(force, done) {
  done = done || function () {};
  if (!force && Date.now() - readNum(KEEP + '/renewed') < 20 * 3600 * 1000) return done({ skipped: true });
  lge('ResetDevModeSession.dev', function (err, status, body) {
    var ok = !err && status === 200 && /success/i.test(body);
    if (ok) try { fs.writeFileSync(KEEP + '/renewed', String(Date.now())); } catch (e) {}
    log('Developer Mode renewal: ' + (err || 'HTTP ' + status + ' ' + body));
    done({ ok: ok, status: status, body: body, error: err });
  });
}
setInterval(function () { renew(false); }, 3600 * 1000);

/* ---------- Start ---------- */
log('service started (pid ' + process.pid + ', uptime ' + uptime() + ' s)');
if (!off()) {
  if (!flag(RUN, 'booted')) {
    flag(RUN, 'booted', true);
    setMode('cold'); // /tmp was wiped: the TV really powered off, or lost power
    openHush('boot');
  }
  startRelay();
  ensureActivity();
  setTimeout(function () { renew(false); }, 60000);
}

function status() {
  var tail = '';
  try { tail = fs.readFileSync(LOG, 'utf8').split('\n').slice(-40).join('\n'); } catch (e) {}
  return { returnValue: true, relay: relayMode, checked: healthy, disabled: off(), paused: flag(RUN, 'paused'), renewed: readNum(KEEP + '/renewed'), log: tail };
}
service.register('start', function (m) { startRelay(); m.respond(status()); });
service.register('status', function (m) { m.respond(status()); });
service.register('seen', function (m) { onSeen(); m.respond({ returnValue: true }); });
service.register('tick', function (m) {
  startRelay();
  m.respond({ returnValue: true });
  if (m.activity) service.activityManager.complete(m.activity, { restart: true }, function () {});
});
service.register('pause', function (m) { flag(RUN, 'paused', true); stopRelay(); log('paused'); m.respond(status()); });
service.register('resume', function (m) { flag(RUN, 'paused', false); exits = []; failures = 0; backoffUntil = 0; startRelay(); log('resumed'); m.respond(status()); });
service.register('disable', function (m) {
  flag(KEEP, 'disabled', true); stopRelay();
  service.call('luna://com.palm.activitymanager/cancel', { activityName: ACTIVITY }, function () { log('disabled'); m.respond(status()); });
});
service.register('enable', function (m) {
  flag(KEEP, 'disabled', false); flag(RUN, 'paused', false); exits = []; failures = 0; backoffUntil = 0;
  startRelay(); ensureActivity(); log('enabled'); m.respond(status());
});
service.register('renew', function (m) { renew(true, function (r) { r.returnValue = true; m.respond(r); }); });
