const express = require('express');
const wifi = require('node-wifi');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize node-wifi (null = use first available interface)
wifi.init({ iface: null });

app.use(express.static(path.join(__dirname, 'public')));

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

// Health check
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`WiFi Scanner running at http://localhost:${PORT}`);
  console.log('Press Ctrl+C to stop.');
});
