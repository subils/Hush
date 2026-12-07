/*
 * A tiny client for LG's local control API (SSAP) over TLS WebSocket, for Node 8 on the TV.
 *   var s = require('./ssap')({ host: '127.0.0.1', key: '...', log: fn });
 *   s.subscribe(uri, fn(payload));  s.request(uri, payload, fn(err, payload));
 * Reconnects and resubscribes on its own.
 */
'use strict';
var tls = require('tls');
var crypto = require('crypto');

var PERMISSIONS = [
  'LAUNCH', 'LAUNCH_WEBAPP', 'APP_TO_APP', 'CLOSE', 'CONTROL_AUDIO', 'CONTROL_DISPLAY',
  'CONTROL_INPUT_MEDIA_PLAYBACK', 'CONTROL_INPUT_TV', 'CONTROL_POWER', 'READ_APP_STATUS',
  'READ_CURRENT_CHANNEL', 'READ_INPUT_DEVICE_LIST', 'READ_NETWORK_STATE', 'READ_RUNNING_APPS',
  'READ_TV_CHANNEL_LIST', 'WRITE_NOTIFICATION_TOAST', 'READ_POWER_STATE', 'READ_COUNTRY_INFO',
  'READ_INSTALLED_APPS', 'READ_SETTINGS'
]; // the manifest the key was paired with (tools/tv.mjs)

module.exports = function (opts) {
  var log = opts.log || function () {};
  var sock = null, buf = Buffer.alloc(0), open = false, registered = false, n = 0;
  var pending = {}, subs = [], retry = 1000, timer = null, closed = false;

  function frame(text) {
    var data = Buffer.from(text, 'utf8'), len = data.length, head;
    if (len < 126) { head = Buffer.alloc(2); head[1] = 0x80 | len; }
    else if (len < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(len, 6); }
    head[0] = 0x81;
    var mask = crypto.randomBytes(4), out = Buffer.alloc(len);
    for (var i = 0; i < len; i++) out[i] = data[i] ^ mask[i & 3];
    return Buffer.concat([head, mask, out]);
  }
  function send(obj) { if (sock && open) sock.write(frame(JSON.stringify(obj))); }

  function onMessage(text) {
    var m; try { m = JSON.parse(text); } catch (e) { return; }
    if (m.id === 'register_0') {
      if (m.type === 'registered') {
        registered = true; retry = 1000;
        log('SSAP connected');
        subs.forEach(function (s) { send({ type: 'subscribe', id: s.id, uri: s.uri, payload: s.payload || {} }); });
      } else if (m.type === 'error') log('SSAP rejected the key: ' + m.error);
      return;
    }
    for (var i = 0; i < subs.length; i++) if (subs[i].id === m.id) { if (m.payload) subs[i].cb(m.payload); return; }
    var p = pending[m.id];
    if (p) { delete pending[m.id]; p(m.type === 'error' ? m.error : null, m.payload || {}); }
  }

  function parse() {
    while (buf.length >= 2) {
      var op = buf[0] & 0x0f, len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = buf.readUInt32BE(6); off = 10; }
      if (buf[1] & 0x80) off += 4; // servers do not mask, but just in case
      if (buf.length < off + len) return;
      var payload = buf.slice(off, off + len);
      buf = buf.slice(off + len);
      if (op === 1) onMessage(payload.toString('utf8'));
      else if (op === 8) { sock.destroy(); return; }
      else if (op === 9) { var pong = Buffer.from([0x8a, 0x80, 0, 0, 0, 0]); sock.write(pong); }
    }
  }

  function connect() {
    if (closed) return;
    var key = crypto.randomBytes(16).toString('base64'), handshake = true;
    buf = Buffer.alloc(0); open = false; registered = false;
    sock = tls.connect({ host: opts.host, port: 3001, rejectUnauthorized: false }, function () {
      sock.write('GET / HTTP/1.1\r\nHost: ' + opts.host + ':3001\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    sock.on('data', function (d) {
      buf = Buffer.concat([buf, d]);
      if (handshake) {
        var end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        var head = buf.slice(0, end).toString();
        buf = buf.slice(end + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { log('SSAP: no upgrade (' + head.split('\r\n')[0] + ')'); sock.destroy(); return; }
        handshake = false; open = true;
        send({
          type: 'register', id: 'register_0',
          payload: { forcePairing: false, pairingType: 'PROMPT', 'client-key': opts.key,
            manifest: { manifestVersion: 1, appVersion: '1.1', permissions: PERMISSIONS } }
        });
      }
      parse();
    });
    sock.on('error', function (e) { if (retry <= 2000) log('SSAP: ' + e.message); });
    sock.on('close', function () {
      open = false; registered = false; sock = null;
      Object.keys(pending).forEach(function (id) { pending[id]('disconnected', {}); delete pending[id]; });
      if (closed) return;
      clearTimeout(timer);
      timer = setTimeout(connect, retry);
      retry = Math.min(retry * 2, 30000);
    });
  }
  connect();

  return {
    subscribe: function (uri, cb, payload) {
      var s = { id: 'sub' + (++n), uri: uri, payload: payload, cb: cb };
      subs.push(s);
      if (registered) send({ type: 'subscribe', id: s.id, uri: uri, payload: payload || {} });
    },
    request: function (uri, payload, cb) {
      if (!registered) { if (cb) cb('not connected', {}); return; }
      var id = 'req' + (++n);
      if (cb) {
        pending[id] = cb;
        setTimeout(function () { if (pending[id]) { delete pending[id]; cb('timeout', {}); } }, 10000);
      }
      send({ type: 'request', id: id, uri: uri, payload: payload || {} });
    },
    reconnect: function () { if (sock) sock.destroy(); else { clearTimeout(timer); retry = 1000; connect(); } },
    close: function () { closed = true; clearTimeout(timer); if (sock) sock.destroy(); }
  };
};
