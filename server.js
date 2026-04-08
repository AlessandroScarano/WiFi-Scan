const express = require('express');
const wifi = require('node-wifi');
const path = require('path');
const os = require('os');
const QRCode = require('qrcode');

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize node-wifi (null = use first available interface)
wifi.init({ iface: null });

app.use(express.static(path.join(__dirname, 'public')));

/** Return the first non-loopback IPv4 address of this machine */
function getLocalIP() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

/**
 * Estimate distance from an access point using the RSSI path-loss model.
 * Formula: d = 10 ^ ((txPower - rssi) / (10 * n))
 *   txPower : reference RSSI at 1 metre (approx. -59 dBm for 2.4 GHz)
 *   n       : path-loss exponent (2.7 is a typical indoor value)
 */
function estimateDistance(rssi, txPower = -59, n = 2.7) {
  if (rssi === 0 || rssi === null || rssi === undefined) return null;
  const distance = Math.pow(10, (txPower - rssi) / (10 * n));
  return Math.round(distance * 10) / 10; // round to 1 decimal
}

/** Map RSSI to a 0-4 quality level */
function signalQuality(rssi) {
  if (rssi >= -50) return 4;   // excellent
  if (rssi >= -60) return 3;   // good
  if (rssi >= -70) return 2;   // fair
  if (rssi >= -80) return 1;   // weak
  return 0;                    // no signal
}

// GET /api/scan  –  list all visible networks
app.get('/api/scan', async (req, res) => {
  try {
    const networks = await wifi.scan();

    const result = networks
      .filter(n => n.ssid) // skip hidden SSIDs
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
      .sort((a, b) => b.rssi - a.rssi); // strongest first

    res.json({ success: true, networks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/current  –  currently connected network
app.get('/api/current', async (req, res) => {
  try {
    const connections = await wifi.getCurrentConnections();

    if (!connections || connections.length === 0) {
      return res.json({ success: true, connected: false, network: null });
    }

    const c = connections[0];
    const network = {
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

    res.json({ success: true, connected: true, network });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /qr  –  HTML page with QR code pointing to this app
app.get('/qr', async (req, res) => {
  const localIP = getLocalIP();
  const url = `http://${localIP}:${PORT}`;
  try {
    const svgString = await QRCode.toString(url, {
      type: 'svg',
      margin: 2,
      color: { dark: '#4f8ef7', light: '#0f1117' },
      width: 260,
    });

    res.send(`<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Apri su cellulare</title>
  <style>
    body {
      background:#0f1117; color:#e8eaf6;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
      display:flex; flex-direction:column; align-items:center;
      justify-content:center; min-height:100dvh; gap:20px; padding:24px;
    }
    h2 { font-size:18px; font-weight:700; }
    p  { font-size:13px; color:#7c82a8; text-align:center; max-width:280px; }
    .qr-box {
      background:#1a1d27; border:1px solid #2e3350;
      border-radius:20px; padding:20px;
    }
    .qr-box svg { display:block; }
    .url {
      background:#1a1d27; border:1px solid #2e3350;
      border-radius:12px; padding:10px 18px;
      font-size:15px; font-weight:600; color:#4f8ef7;
      word-break:break-all; text-align:center;
    }
    a.back {
      font-size:13px; color:#7c82a8; text-decoration:none;
      border:1px solid #2e3350; border-radius:20px; padding:8px 18px;
    }
  </style>
</head>
<body>
  <h2>📱 Apri sul cellulare</h2>
  <p>Inquadra il QR code con la fotocamera del telefono<br>(deve essere sulla stessa rete Wi-Fi)</p>
  <div class="qr-box">${svgString}</div>
  <div class="url">${url}</div>
  <a class="back" href="/">← Torna all'app</a>
</body>
</html>`);
  } catch (err) {
    res.status(500).send('Errore generazione QR: ' + err.message);
  }
});

// Health check
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, async () => {
  const localIP = getLocalIP();
  const url = `http://${localIP}:${PORT}`;

  console.log('\n╔══════════════════════════════════╗');
  console.log('║        WiFi Scanner avviato       ║');
  console.log('╠══════════════════════════════════╣');
  console.log(`║  PC:      http://localhost:${PORT}   ║`);
  console.log(`║  Rete:    ${url.padEnd(24)} ║`);
  console.log(`║  QR code: ${(url + '/qr').padEnd(24)} ║`);
  console.log('╚══════════════════════════════════╝');
  console.log('\nQR code nel terminale:\n');

  // Print QR to terminal as well
  try {
    const qrTerminal = await QRCode.toString(url, { type: 'terminal', small: true });
    console.log(qrTerminal);
  } catch (_) { /* ignore if terminal doesn't support it */ }

  console.log('Premi Ctrl+C per fermare.\n');
});
