const express = require('express');
const wifi = require('node-wifi');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const QRCode = require('qrcode');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Termux detection ────────────────────────────────────────────────────────
// When running inside Termux on Android, node-wifi won't work but the
// termux-api package exposes termux-wifi-scaninfo / termux-wifi-connectioninfo.
const IS_TERMUX = Boolean(
  process.env.TERMUX_VERSION ||
  process.env.PREFIX?.includes('com.termux') ||
  process.env.HOME?.includes('com.termux')
);

if (IS_TERMUX) {
  console.log('[mode] Termux / Android — using termux-wifi-* commands');
} else {
  wifi.init({ iface: null });
  console.log('[mode] Desktop — using node-wifi');
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function getLocalIP() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

/**
 * Estimate distance from RSSI using the path-loss model.
 * d = 10 ^ ((txPower - rssi) / (10 * n))
 */
function estimateDistance(rssi, txPower = -59, n = 2.7) {
  if (!rssi) return null;
  return Math.round(Math.pow(10, (txPower - rssi) / (10 * n)) * 10) / 10;
}

function signalQuality(rssi) {
  if (rssi >= -50) return 4;
  if (rssi >= -60) return 3;
  if (rssi >= -70) return 2;
  if (rssi >= -80) return 1;
  return 0;
}

// ── Termux Wi-Fi helpers ─────────────────────────────────────────────────────

function runTermuxCmd(cmd) {
  return new Promise((resolve, reject) => {
    execFile(cmd, { timeout: 10000 }, (err, stdout) => {
      if (err) return reject(new Error(`${cmd} failed: ${err.message}`));
      try { resolve(JSON.parse(stdout)); }
      catch (e) { reject(new Error(`${cmd} returned invalid JSON: ${stdout.slice(0, 200)}`)); }
    });
  });
}

async function termuxScanNetworks() {
  const raw = await runTermuxCmd('termux-wifi-scaninfo');
  // raw is an array of { bssid, ssid, frequency_mhz, rssi, timestamp }
  return raw
    .filter(n => n.ssid)
    .map(n => ({
      ssid:      n.ssid,
      bssid:     n.bssid,
      channel:   freqToChannel(n.frequency_mhz),
      frequency: n.frequency_mhz,
      rssi:      n.rssi,
      quality:   signalQuality(n.rssi),
      security:  n.capabilities || '–',
      distance:  estimateDistance(n.rssi),
    }))
    .sort((a, b) => b.rssi - a.rssi);
}

async function termuxCurrentConnection() {
  const c = await runTermuxCmd('termux-wifi-connectioninfo');
  // c: { bssid, ssid, frequency_mhz, rssi, ip, link_speed_mbps, supplicant_state, … }
  if (!c.ssid || c.supplicant_state !== 'COMPLETED') return null;
  return {
    ssid:      c.ssid,
    bssid:     c.bssid,
    channel:   freqToChannel(c.frequency_mhz),
    frequency: c.frequency_mhz,
    rssi:      c.rssi,
    quality:   signalQuality(c.rssi),
    security:  '–',
    distance:  estimateDistance(c.rssi),
    ip:        c.ip,
    speed:     c.link_speed_mbps,
  };
}

function freqToChannel(mhz) {
  if (!mhz) return null;
  if (mhz >= 2412 && mhz <= 2484) return Math.round((mhz - 2412) / 5) + 1;
  if (mhz >= 5170 && mhz <= 5825) return Math.round((mhz - 5000) / 5);
  return null;
}

// ── API routes ───────────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/scan', async (req, res) => {
  try {
    let networks;
    if (IS_TERMUX) {
      networks = await termuxScanNetworks();
    } else {
      const raw = await wifi.scan();
      networks = raw
        .filter(n => n.ssid)
        .map(n => ({
          ssid:      n.ssid,
          bssid:     n.bssid,
          channel:   n.channel,
          frequency: n.frequency,
          rssi:      n.signal_level,
          quality:   signalQuality(n.signal_level),
          security:  n.security || n.security_flags || 'Open',
          distance:  estimateDistance(n.signal_level),
        }))
        .sort((a, b) => b.rssi - a.rssi);
    }
    res.json({ success: true, networks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/current', async (req, res) => {
  try {
    let network;
    if (IS_TERMUX) {
      network = await termuxCurrentConnection();
    } else {
      const connections = await wifi.getCurrentConnections();
      if (!connections?.length) return res.json({ success: true, connected: false, network: null });
      const c = connections[0];
      network = {
        ssid:      c.ssid,
        bssid:     c.bssid,
        channel:   c.channel,
        frequency: c.frequency,
        rssi:      c.signal_level,
        quality:   signalQuality(c.signal_level),
        security:  c.security || c.security_flags || 'Open',
        distance:  estimateDistance(c.signal_level),
        iface:     c.iface,
      };
    }
    if (!network) return res.json({ success: true, connected: false, network: null });
    res.json({ success: true, connected: true, network });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/info – tells the frontend which mode is active
app.get('/api/info', (req, res) => res.json({ termux: IS_TERMUX }));

// GET /qr – mobile-friendly QR code page
app.get('/qr', async (req, res) => {
  const url = `http://${getLocalIP()}:${PORT}`;
  try {
    const svg = await QRCode.toString(url, {
      type: 'svg', margin: 2,
      color: { dark: '#4f8ef7', light: '#0f1117' },
      width: 260,
    });
    res.send(`<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Apri sul cellulare</title>
  <style>
    body{background:#0f1117;color:#e8eaf6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
      display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100dvh;gap:20px;padding:24px;}
    h2{font-size:18px;font-weight:700;}
    p{font-size:13px;color:#7c82a8;text-align:center;max-width:280px;}
    .qr-box{background:#1a1d27;border:1px solid #2e3350;border-radius:20px;padding:20px;}
    .qr-box svg{display:block;}
    .url{background:#1a1d27;border:1px solid #2e3350;border-radius:12px;padding:10px 18px;
      font-size:15px;font-weight:600;color:#4f8ef7;word-break:break-all;text-align:center;}
    a.back{font-size:13px;color:#7c82a8;text-decoration:none;border:1px solid #2e3350;border-radius:20px;padding:8px 18px;}
  </style>
</head>
<body>
  <h2>📱 Apri sul cellulare</h2>
  <p>Inquadra il QR con la fotocamera<br>(stesso Wi-Fi del server)</p>
  <div class="qr-box">${svg}</div>
  <div class="url">${url}</div>
  <a class="back" href="/">← Torna all'app</a>
</body>
</html>`);
  } catch (err) {
    res.status(500).send('Errore QR: ' + err.message);
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true, termux: IS_TERMUX }));

// ── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, async () => {
  const localIP = getLocalIP();
  const url = `http://${localIP}:${PORT}`;

  console.log('\n╔══════════════════════════════════════╗');
  console.log('║         WiFi Scanner avviato          ║');
  console.log('╠══════════════════════════════════════╣');
  console.log(`║  Locale:  http://localhost:${PORT}       ║`);
  console.log(`║  Rete:    ${url.padEnd(26)} ║`);
  console.log('╚══════════════════════════════════════╝\n');

  try {
    const qr = await QRCode.toString(url, { type: 'terminal', small: true });
    console.log(qr);
  } catch (_) {}

  console.log('Premi Ctrl+C per fermare.\n');
});
