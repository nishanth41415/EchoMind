import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { neon } from '@neondatabase/serverless';

dotenv.config({ path: ['.env.development.local', '.env'], quiet: true });

const app = express();
const PORT = 3000;

app.use(express.json());

const sql = neon(process.env.DATABASE_URL!);

app.get('/api/readings', async (_req, res) => {
  try {
    const rows = await sql`SELECT id, device_id, voltage_v, current_a, power_w, energy_kwh, frequency_hz, power_factor, created_at FROM readings WHERE device_id = 'esp32-01' ORDER BY created_at DESC LIMIT 100`;
    res.json(rows);
  } catch (error) {
    console.error('Failed to fetch readings:', error);
    res.status(503).json({ error: 'Readings are temporarily unavailable.' });
  }
});

app.post('/api/readings', async (req, res) => {
  if (!process.env.DEVICE_API_KEY || req.get('x-api-key') !== process.env.DEVICE_API_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const { device_id = 'esp32-01', voltage_v, current_a, power_w, energy_kwh, frequency_hz, power_factor } = req.body ?? {};
  const metrics = [voltage_v, current_a, power_w, energy_kwh, frequency_hz, power_factor];
  if (device_id !== 'esp32-01' || metrics.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    return res.status(400).json({ error: 'Invalid sensor payload.' });
  }
  try {
    await sql`INSERT INTO readings (device_id, voltage_v, current_a, power_w, energy_kwh, frequency_hz, power_factor)
      VALUES (${device_id}, ${voltage_v}, ${current_a}, ${power_w}, ${energy_kwh}, ${frequency_hz}, ${power_factor})`;
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to store reading:', error);
    res.status(503).json({ error: 'Reading could not be stored.' });
  }
});

app.get('/api/command', async (req, res) => {
  const device = req.query.device ?? 'esp32-01';
  if (device !== 'esp32-01') return res.status(400).json({ error: 'Unknown device.' });
  try {
    const rows = await sql`SELECT relay1, relay2 FROM device_state WHERE device_id = ${device}`;
    res.json(rows[0] ?? { relay1: false, relay2: false });
  } catch (error) {
    console.error('Failed to fetch relay state:', error);
    res.status(503).json({ error: 'Relay state is temporarily unavailable.' });
  }
});

app.post('/api/command', async (req, res) => {
  const { device_id = 'esp32-01', relay1, relay2 } = req.body ?? {};
  if (device_id !== 'esp32-01' || typeof relay1 !== 'boolean' || typeof relay2 !== 'boolean') {
    return res.status(400).json({ error: 'Invalid relay command.' });
  }
  try {
    await sql`INSERT INTO device_state (device_id, relay1, relay2)
      VALUES (${device_id}, ${relay1}, ${relay2})
      ON CONFLICT (device_id) DO UPDATE SET relay1 = ${relay1}, relay2 = ${relay2}`;
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to update relay state:', error);
    res.status(503).json({ error: 'Relay command could not be saved.' });
  }
});

// Lazy-initialize Gemini AI client only when needed
let aiClient: GoogleGenAI | null = null;
function getAI(): GoogleGenAI | null {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      aiClient = new GoogleGenAI({ apiKey });
    }
  }
  return aiClient;
}

// Local fallback knowledge engine when API key is unconfigured or offline
function generateLocalResponse(query: string, context: any): string {
  const q = (query || '').toLowerCase();
  if (q.includes('fan') || q.includes('72w') || q.includes('surge') || q.includes('anomaly')) {
    return `🔍 **Anomaly Diagnostic Report:**\n\n- **Target Appliance:** Living Room Ceiling Fan (GPIO 18 / Relay 1)\n- **Current Power:** 72W (Normal baseline: 52W)\n- **Deviation:** +42.3% above expected evening load curve\n- **Z-Score:** 2.85 (Warning severity threshold)\n\n**Recommendation:** Mechanical bearing friction or continuous high-speed operation detected. Isolating the load or scheduling a 45-minute cool-down can prevent ₹120 in unnecessary monthly energy cost.`;
  }
  if (q.includes('turn off') || q.includes('isolate') || q.includes('relay') || q.includes('switch off')) {
    return 'Remote optocoupled relay controls are active. You can command the ESP32 to disconnect or isolate high-draw circuits directly from the Appliances view or using the chatbot action buttons.';
  }
  if (q.includes('save') || q.includes('bill') || q.includes('cost') || q.includes('₹') || q.includes('rupee')) {
    return `💡 **Top 3 Actionable Reductions (Target: -₹580/mo):**\n\n1. **Peak Shifting (18:00 - 22:00):** Run heavy laundry and ironing during morning hours to avoid peak tariffs.\n2. **Standby Vampire Loads:** Idle entertainment and laptop chargers consume ~0.45 kWh/day (₹81/month).\n3. **Fan Speed Calibration:** Dropping fan speed step late at night lowers wattage from 72W to 42W (Save ₹160/month).\n\n*Current tariff set at ₹${context?.tariffRate || 6}/kWh.*`;
  }
  if (q.includes('tomorrow') || q.includes('forecast') || q.includes('predict')) {
    return `📈 **Predictive Forecast:** Tomorrow's household energy is projected at **5.10 kWh** (±0.38 kWh confidence band, 94% ML accuracy) with an estimated cost of ₹${((context?.tariffRate || 6) * 5.1).toFixed(2)}. Peak load expected between 19:30 - 21:00.`;
  }
  if (q.includes('esp32') || q.includes('sensor') || q.includes('true rms') || q.includes('zmpt') || q.includes('acs712')) {
    return `⚡ **ESP32 IoT Pipeline:**\n\n- **ZMPT101B Voltage Sensor:** Connected to GPIO 34 ADC pin\n- **ACS712 Current Sensor:** Connected to GPIO 35 ADC pin\n- **Sampling Algorithm:** Dual-core FreeRTOS task samples 1,000 discrete points per 50Hz AC wave to compute **True RMS**:\n  $$V_{\\text{RMS}} = \\sqrt{\\frac{1}{N} \\sum_{i=1}^N (V_i - V_{\\text{ref}})^2}$$\n- **Active Power:** Real-time integration of instantaneous $P = V(t) \\times I(t)$ with continuous power factor calculation.`;
  }
  return `I analyzed your current household telemetry:\n\n- **Active Power:** ${context?.power || 72}W\n- **True RMS Voltage:** ${context?.voltage || 231.2}V AC @ 50Hz\n- **Eco-Score:** ${context?.ecoScore || 92}/100 (Grade A+)\n- **Active Alerts:** ${context?.activeAlert || 'Living Room Fan draw +42% over baseline'}\n\nAsk me about specific circuits, energy saving tips, or tariff calculations!`;
}

// 1. Health API Route
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 2. Chatbot AI API Route
app.post('/api/chat', async (req, res) => {
  try {
    const { message, context } = req.body;
    const ai = getAI();

    if (!ai || !process.env.GEMINI_API_KEY) {
      return res.json({
        reply: generateLocalResponse(message, context),
        source: 'local_engine',
      });
    }

    const systemPrompt = `You are EcoMind AI Copilot, a helpful household energy intelligence assistant embedded in an IoT smart energy monitoring platform with an ESP32 microcontroller, ZMPT101B voltage sensor, and ACS712 current sensor.
Current live system state:
- Live Grid Voltage: ${context?.voltage || 231.2} V RMS @ 50Hz
- Live Current: ${context?.current || 0.31} A
- Live Power: ${context?.power || 72} W
- Power Factor: ${context?.powerFactor || 0.98}
- Today's Energy: 4.82 kWh
- Tariff Rate: ₹${context?.tariffRate || 6}/kWh
- Active Alert: ${context?.activeAlert || 'Living Room Fan drawing 72W (42% above normal baseline 52W)'}
- Eco-Score: ${context?.ecoScore || 92}/100

Answer the user's question clearly, concisely, and practically with helpful energy saving advice, circuit diagnostics, or engineering calculations. Keep responses readable with bullet points.`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: [
        {
          role: 'user',
          parts: [{ text: `${systemPrompt}\n\nUser Question: ${message}` }],
        },
      ],
    });

    const reply = response.text || generateLocalResponse(message, context);
    return res.json({ reply, source: 'gemini' });
  } catch (error) {
    console.error('Gemini API error in /api/chat:', error);
    return res.json({
      reply: generateLocalResponse(req.body.message, req.body.context),
      source: 'local_fallback',
    });
  }
});

// 3. Mount Vite Middleware for Dev and Static Files for Production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Hosted previews proxy HTTP but do not expose Vite's HMR WebSocket.
        // Keep filesystem watching enabled so hard reloads still serve updated modules.
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
