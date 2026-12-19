// Finds devices on the home network, the way a phone app does: SSDP/UPnP
// (TVs, speakers, bridges, routers) and mDNS/Bonjour (printers, Chromecast,
// HomeKit, ESPHome, Home Assistant...). Used by the builder, to know what is
// really there before it writes a module, and by modules that are allowed to.
import dgram from 'node:dgram';

const SCAN_MS = 3000;
let cache = { at: 0, devices: [] };

// ---- SSDP -------------------------------------------------------------------
function ssdp() {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = dgram.createSocket('udp4');
    const done = () => { try { socket.close(); } catch { /* closed */ } resolve([...found.values()]); };
    socket.on('error', done);
    socket.on('message', (msg, from) => {
      const head = Object.fromEntries(String(msg).split('\r\n').slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]; }));
      if (!head.location || found.has(head.location)) return;
      found.set(head.location, { address: from.address, location: head.location, server: head.server || '', kind: head.st || '' });
    });
    socket.bind(0, () => {
      const q = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n');
      try { socket.send(q, 1900, '239.255.255.250'); } catch { /* no network */ }
      setTimeout(done, SCAN_MS);
    });
  });
}
const tag = (xml, name) => (xml.match(new RegExp(`<${name}>([^<]*)</${name}>`)) || [])[1] || '';
async function describeUpnp(d) {
  try {
    const xml = await (await fetch(d.location, { signal: AbortSignal.timeout(2500) })).text();
    return { name: tag(xml, 'friendlyName') || d.server, maker: tag(xml, 'manufacturer'), model: [tag(xml, 'modelName'), tag(xml, 'modelNumber')].filter(Boolean).join(' '), address: d.address, url: d.location, found_by: 'upnp' };
  } catch {
    return { name: d.server || d.kind, maker: '', model: '', address: d.address, url: d.location, found_by: 'upnp' };
  }
}

// ---- mDNS -------------------------------------------------------------------
function question(name, type = 12) {
  const parts = name.split('.').filter(Boolean).flatMap((p) => [Buffer.from([p.length]), Buffer.from(p)]);
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...parts, Buffer.from([0, 0, type, 0, 1])]);
}
function readName(buf, at, depth = 0) {
  const labels = [];
  let end = null;
  while (at < buf.length && depth < 12) {
    const len = buf[at];
    if (len === 0) { at++; break; }
    if ((len & 0xc0) === 0xc0) { // a pointer to an earlier name
      end ??= at + 2;
      at = ((len & 0x3f) << 8) | buf[at + 1];
      depth++;
      continue;
    }
    labels.push(buf.toString('utf8', at + 1, at + 1 + len));
    at += 1 + len;
  }
  return [labels.join('.'), end ?? at];
}
function parse(buf) {
  const records = [];
  try {
    let at = 12;
    for (let i = 0; i < buf.readUInt16BE(4); i++) { at = readName(buf, at)[1] + 4; }
    const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
    for (let i = 0; i < total && at < buf.length; i++) {
      const [name, next] = readName(buf, at);
      const type = buf.readUInt16BE(next);
      const len = buf.readUInt16BE(next + 8);
      const data = next + 10;
      if (type === 12) records.push({ type: 'PTR', name, value: readName(buf, data)[0] });
      else if (type === 33) records.push({ type: 'SRV', name, port: buf.readUInt16BE(data + 4), value: readName(buf, data + 6)[0] });
      else if (type === 1 && len === 4) records.push({ type: 'A', name, value: [...buf.subarray(data, data + 4)].join('.') });
      else if (type === 16) {
        const txt = {};
        for (let p = data; p < data + len;) { const l = buf[p]; const kv = buf.toString('utf8', p + 1, p + 1 + l); const eq = kv.indexOf('='); if (eq > 0) txt[kv.slice(0, eq)] = kv.slice(eq + 1, eq + 81); p += 1 + l; }
        records.push({ type: 'TXT', name, value: txt });
      }
      at = data + len;
    }
  } catch { /* a malformed packet: keep what was read */ }
  return records;
}
function mdns() {
  return new Promise((resolve) => {
    const records = [];
    const asked = new Set();
    const socket = dgram.createSocket('udp4');
    const ask = (name) => { if (asked.has(name)) return; asked.add(name); try { socket.send(question(name), 5353, '224.0.0.251'); } catch { /* no network */ } };
    const done = () => {
      try { socket.close(); } catch { /* closed */ }
      const devices = [];
      for (const ptr of records.filter((r) => r.type === 'PTR' && !r.name.startsWith('_services.'))) {
        const srv = records.find((r) => r.type === 'SRV' && r.name === ptr.value);
        const address = srv && records.find((r) => r.type === 'A' && r.name === srv.value)?.value;
        const txt = records.find((r) => r.type === 'TXT' && r.name === ptr.value)?.value || {};
        const service = ptr.name.replace(/\.local$/, '');
        if (devices.some((d) => d.name === ptr.value.split('.')[0] && d.service === service)) continue;
        devices.push({ name: ptr.value.split('.')[0], service, address: address || '', port: srv?.port || 0, host: srv?.value || '', maker: txt.manufacturer || txt.usb_MFG || '', model: txt.md || txt.model || txt.ty || '', found_by: 'mdns' });
      }
      resolve(devices);
    };
    socket.on('error', done);
    socket.on('message', (msg) => {
      for (const r of parse(msg)) {
        records.push(r);
        if (r.type === 'PTR' && r.name.startsWith('_services.')) ask(r.value); // a kind of service: ask who offers it
      }
    });
    socket.bind(0, () => {
      ask('_services._dns-sd._udp.local');
      for (const s of ['_hap._tcp', '_googlecast._tcp', '_hue._tcp', '_esphomelib._tcp', '_home-assistant._tcp', '_ipp._tcp', '_airplay._tcp', '_sonos._tcp', '_shelly._tcp', '_http._tcp', '_mqtt._tcp']) ask(`${s}.local`);
      setTimeout(done, SCAN_MS);
    });
  });
}

async function scan() {
  const [upnp, bonjour] = await Promise.all([ssdp().then((list) => Promise.all(list.slice(0, 40).map(describeUpnp))), mdns()]);
  const seen = new Set();
  return [...upnp, ...bonjour].filter((d) => { const k = `${d.name}|${d.address}|${d.service || d.url}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 80);
}

// Everything found, newest scan at most a minute old. Callers at the same time share one scan.
let scanning = null;
export async function discover({ fresh = false } = {}) {
  if (!fresh && Date.now() - cache.at < 60000) return cache.devices;
  scanning ||= scan().then((devices) => { cache = { at: Date.now(), devices }; return devices; }).finally(() => { scanning = null; });
  return scanning;
}
