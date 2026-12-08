// Ultra-lichte MQTT 3.1.1 client over WebSocket (0 externe libraries, werkt op Tizen 6.5 & iOS Safari).
(function () {
  'use strict';
  function encStr(s) {
    var b = [];
    for (var i = 0; i < s.length; i++) b.push(s.charCodeAt(i) & 0xff);
    return [(b.length >> 8) & 0xff, b.length & 0xff].concat(b);
  }
  function encLen(n) {
    var out = [];
    do { var d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; out.push(d); } while (n > 0);
    return out;
  }
  function pkt(type, body) {
    return new Uint8Array([type].concat(encLen(body.length), body));
  }

  function connect(opts) {
    var url = opts.url || 'wss://broker.emqx.io:8084/mqtt';
    var cid = 'tvp_' + Math.random().toString(36).slice(2, 10);
    var ws = null, ping = 0, closed = false, ready = false, subs = [];
    var api = {
      onReady: opts.onReady || function () {},
      onMessage: opts.onMessage || function () {},
      onStatus: opts.onStatus || function () {},
      subscribe: function (topic) {
        if (subs.indexOf(topic) < 0) subs.push(topic);
        if (ready && ws && ws.readyState === 1) {
          var body = [0, 1].concat(encStr(topic), [0]);
          ws.send(pkt(0x82, body));
        }
      },
      publish: function (topic, msg) {
        if (!ready || !ws || ws.readyState !== 1) return false;
        var payload = [];
        for (var i = 0; i < msg.length; i++) payload.push(msg.charCodeAt(i) & 0xff);
        ws.send(pkt(0x30, encStr(topic).concat(payload)));
        return true;
      },
      close: function () { closed = true; clearInterval(ping); if (ws) ws.close(); }
    };

    function open() {
      if (closed) return;
      ready = false;
      api.onStatus('verbinden');
      try { ws = new WebSocket(url, 'mqtt'); } catch (e) { setTimeout(open, 2500); return; }
      ws.binaryType = 'arraybuffer';
      ws.onopen = function () {
        var vh = [0, 4, 77, 81, 84, 84, 4, 2, 0, 60]; // MQTT v4, CleanSession, keepAlive 60s
        ws.send(pkt(0x10, vh.concat(encStr(cid))));
      };
      ws.onmessage = function (ev) {
        var u = new Uint8Array(ev.data), off = 0;
        while (off < u.length) {
          var h = u[off++], type = h >> 4;
          var mult = 1, len = 0, b;
          do { b = u[off++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
          var end = off + len;
          if (type === 2) { // CONNACK
            ready = true;
            api.onStatus('verbonden');
            subs.forEach(function (t) { api.subscribe(t); });
            api.onReady();
            clearInterval(ping);
            ping = setInterval(function () { if (ws && ws.readyState === 1) ws.send(new Uint8Array([0xC0, 0])); }, 25000);
          } else if (type === 3) { // PUBLISH
            var tlen = (u[off] << 8) | u[off + 1];
            var topic = '';
            for (var i = 0; i < tlen; i++) topic += String.fromCharCode(u[off + 2 + i]);
            var pStart = off + 2 + tlen + ((h & 6) ? 2 : 0);
            var msg = '';
            for (var j = pStart; j < end; j++) msg += String.fromCharCode(u[j]);
            api.onMessage(topic, msg);
          }
          off = end;
        }
      };
      ws.onclose = function () {
        ready = false; clearInterval(ping);
        api.onStatus('verbroken');
        if (!closed) setTimeout(open, 2000);
      };
      ws.onerror = function () {};
    }
    open();
    return api;
  }

  window.MqttLite = { connect: connect };
})();
