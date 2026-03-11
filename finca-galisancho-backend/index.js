require("dotenv").config();

const express = require("express");
const cors = require("cors");
const apiRoutes = require("./src/routes/api");
const { router: pilotLoginRouter } = require("./src/dji/pilot-login");
const brokerModule = require("./src/broker");
const mqttModule = require("./src/mqtt");
const rtmpModule = require("./src/rtmp");

const app = express();
const PORT = parseInt(process.env.PORT || "3000", 10);

// --- Middleware ---
app.use(cors());
app.use(express.json());

// --- DJI Cloud API HTTPS (necesario para configuracion inicial del Dock via Pilot 2) ---
app.use("/", pilotLoginRouter);

// --- API REST (tu plataforma web) ---
app.use("/api", apiRoutes);

// --- Ruta raiz ---
app.get("/", (req, res) => {
  res.json({
    name: "Finca Galisancho - DJI Cloud API (Dock-to-Cloud)",
    version: "2.0.0",
    description: "DJI Matrice 4TD + Dock 3 — Streaming + Telemetria",
    endpoints: {
      // Tu plataforma web
      health: "/api/health",
      docks: "/api/docks",
      dockDetail: "/api/docks/:sn",
      devices: "/api/devices",
      liveStart: "POST /api/live/start",
      liveStop: "POST /api/live/stop",
      liveQuality: "POST /api/live/quality",
      liveLens: "POST /api/live/lens",
      liveDockCamera: "POST /api/live/dock-camera",
      liveStreams: "/api/live/streams",
      liveCameras: "/api/live/cameras",
      telemetryLatest: "/api/telemetry/latest",
      telemetryHistory: "/api/telemetry/history",
      dockStatus: "/api/dock/status",
      flights: "/api/flights",
      // Config inicial Dock (via DJI Pilot 2, solo primera vez)
      pilotLogin: "/pilot-login",
    },
  });
});

// --- Iniciar servicios ---
async function startServices() {
  console.log("===========================================");
  console.log("  Finca Galisancho - DJI Cloud API");
  console.log("  Matrice 4TD + Dock 3 (Dock-to-Cloud)");
  console.log("===========================================\n");

  // 1. Express
  app.listen(PORT, () => {
    console.log(`[Express] API en puerto ${PORT}`);
    console.log(`[Express] Health: http://localhost:${PORT}/api/health`);
    console.log(`[Express] Config Dock (1a vez): http://localhost:${PORT}/pilot-login\n`);
  });

  // 2. Broker MQTT (Aedes embebido)
  try {
    brokerModule.start();
    await new Promise((resolve) => setTimeout(resolve, 500));
  } catch (err) {
    console.error("[Broker] Error:", err.message);
  }

  // 3. Cliente MQTT → DJI Cloud Gateway
  try {
    mqttModule.connect();
    console.log("[MQTT] DJI Cloud Gateway iniciado");
    console.log("[MQTT] Esperando conexion del Dock 3...\n");
  } catch (err) {
    console.error("[MQTT] Error:", err.message);
  }

  // 4. RTMP fallback (node-media-server)
  try {
    rtmpModule.start();
    console.log("");
  } catch (err) {
    console.error("[RTMP] Error:", err.message);
  }

  console.log("===========================================");
  console.log("  Servicios listos. Flujo:");
  console.log("  1. Dock 3 conecta a mqtt://TU_IP:1883");
  console.log("  2. Envia update_topo + live_capacity");
  console.log("  3. POST /api/live/start → stream RTMP");
  console.log("  4. Frontend consume HTTP-FLV/HLS de SRS");
  console.log("===========================================\n");
}

// --- Shutdown ---
function shutdown() {
  console.log("\n[Server] Apagando...");
  mqttModule.disconnect();
  rtmpModule.stop();
  brokerModule.stop();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

startServices().catch((err) => {
  console.error("[Server] Error fatal:", err);
  process.exit(1);
});
