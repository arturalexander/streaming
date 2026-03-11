const express = require("express");
const router = express.Router();

const mqttModule = require("../mqtt");
const { getStreamStatus } = require("../rtmp");
const cloudGateway = require("../dji/cloud-gateway");
const dockManager = require("../dji/dock-manager");
const livestream = require("../dji/livestream");
const {
  getLatestDroneState,
  getLatestDockState,
  getTelemetryHistory,
  getFlightHistory,
} = require("../firebase");

// ==========================================
// TELEMETRIA
// ==========================================

router.get("/telemetry/latest", async (req, res) => {
  try {
    const state = await getLatestDroneState();
    if (!state) {
      return res.json({ ok: true, data: null, message: "Sin datos de telemetria aun" });
    }
    res.json({ ok: true, data: state });
  } catch (err) {
    console.error("[API] Error obteniendo telemetria:", err.message);
    res.status(500).json({ ok: false, error: "Error interno" });
  }
});

router.get("/telemetry/history", async (req, res) => {
  try {
    const { limit, startDate, endDate } = req.query;
    const history = await getTelemetryHistory({
      limit: limit ? parseInt(limit, 10) : 100,
      startDate,
      endDate,
    });
    res.json({ ok: true, data: history, count: history.length });
  } catch (err) {
    console.error("[API] Error obteniendo historico:", err.message);
    res.status(500).json({ ok: false, error: "Error interno" });
  }
});

// ==========================================
// DOCK 3
// ==========================================

router.get("/dock/status", async (req, res) => {
  try {
    const state = await getLatestDockState();
    if (!state) {
      return res.json({ ok: true, data: null, message: "Sin datos del dock aun" });
    }
    res.json({ ok: true, data: state });
  } catch (err) {
    console.error("[API] Error obteniendo estado del dock:", err.message);
    res.status(500).json({ ok: false, error: "Error interno" });
  }
});

// Lista de docks registrados (via update_topo)
router.get("/docks", (req, res) => {
  const docks = dockManager.getDocks();
  res.json({ ok: true, data: docks });
});

// Dock especifico con su aircraft y camaras disponibles
router.get("/docks/:sn", (req, res) => {
  const dock = dockManager.getDock(req.params.sn);
  if (!dock) {
    return res.json({ ok: false, message: "Dock no encontrado. Esperando conexion MQTT..." });
  }
  const cameras = dockManager.getAvailableCameras(req.params.sn);
  res.json({ ok: true, data: { ...dock, cameras } });
});

// ==========================================
// VUELOS
// ==========================================

router.get("/flights", async (req, res) => {
  try {
    const { limit } = req.query;
    const flights = await getFlightHistory({
      limit: limit ? parseInt(limit, 10) : 50,
    });
    res.json({ ok: true, data: flights, count: flights.length });
  } catch (err) {
    console.error("[API] Error obteniendo vuelos:", err.message);
    res.status(500).json({ ok: false, error: "Error interno" });
  }
});

router.get("/flights/current", (req, res) => {
  const currentFlight = mqttModule.getCurrentFlight();
  res.json({
    ok: true,
    inFlight: !!currentFlight,
    data: currentFlight || null,
  });
});

// ==========================================
// LIVE STREAM (Dock-to-Cloud)
// ==========================================

// Streams activos
router.get("/live/streams", (req, res) => {
  const streams = livestream.getActiveStreams();
  res.json({ ok: true, data: streams });
});

// Info de camaras del Matrice 4TD
router.get("/live/cameras", (req, res) => {
  res.json({
    ok: true,
    data: {
      cameras: livestream.MATRICE_4TD_CAMERAS,
      url_types: { AGORA: 0, RTMP: 1, GB28181: 3, WEBRTC: 4 },
      video_quality: { AUTO: 0, SMOOTH: 1, SD: 2, HD: 3, UHD: 4 },
      video_types: ["normal", "wide", "zoom", "ir"],
    },
  });
});

/**
 * POST /api/live/start
 * Inicia un live stream desde el Dock 3 → SRS.
 *
 * Body:
 * {
 *   "dock_sn": "7CTDL...",          // SN del Dock 3 (obligatorio)
 *   "camera": "thermal",             // "wide" | "zoom" | "thermal" | "ir" (default: "wide")
 *   "url": "rtmp://...",             // URL RTMP destino (opcional, auto-genera si no se pasa)
 *   "quality": 0                     // 0=Auto, 1=Smooth, 2=SD, 3=HD, 4=UHD (default: 0)
 * }
 */
router.post("/live/start", async (req, res) => {
  try {
    const { dock_sn, camera, url, quality } = req.body;

    if (!dock_sn) {
      return res.status(400).json({ ok: false, error: "dock_sn es obligatorio" });
    }

    // Obtener el SN del aircraft del dock
    const aircraftSn = dockManager.getAircraftSn(dock_sn);
    if (!aircraftSn) {
      return res.status(400).json({
        ok: false,
        error: `Dock ${dock_sn} no tiene aircraft conectado. Verifica que el dron este en el dock.`,
      });
    }

    const cam = camera || "wide";
    const srsHost = process.env.SRS_HOST || "localhost";
    const srsPort = process.env.SRS_RTMP_PORT || "1935";
    const rtmpUrl = url || `rtmp://${srsHost}:${srsPort}/live/${aircraftSn}-${cam}`;

    const result = await livestream.startLiveStream({
      dockSn: dock_sn,
      deviceSn: aircraftSn,
      url: rtmpUrl,
      urlType: livestream.URL_TYPE.RTMP,
      camera: cam,
      quality: quality || 0,
    });

    // Generar URLs de consumo para el frontend
    const srsHttpPort = process.env.SRS_HTTP_PORT || "8080";
    const streamKey = `${aircraftSn}-${cam}`;

    res.json({
      ok: true,
      data: {
        ...result,
        stream_urls: {
          rtmp_input: rtmpUrl,
          http_flv: `http://${srsHost}:${srsHttpPort}/live/${streamKey}.flv`,
          hls: `http://${srsHost}:${srsHttpPort}/live/${streamKey}.m3u8`,
        },
      },
    });
  } catch (err) {
    console.error("[API] Error starting live stream:", err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * POST /api/live/stop
 * Body: { "dock_sn": "...", "video_id": "..." }
 */
router.post("/live/stop", async (req, res) => {
  try {
    const { dock_sn, video_id } = req.body;
    const result = await livestream.stopLiveStream(dock_sn, video_id);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * POST /api/live/quality
 * Body: { "dock_sn": "...", "video_id": "...", "quality": 3 }
 */
router.post("/live/quality", async (req, res) => {
  try {
    const { dock_sn, video_id, quality } = req.body;
    const result = await livestream.setStreamQuality(dock_sn, video_id, quality);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * POST /api/live/lens
 * Cambia tipo de lente sin detener el stream.
 * Body: { "dock_sn": "...", "video_id": "...", "video_type": "ir" }
 */
router.post("/live/lens", async (req, res) => {
  try {
    const { dock_sn, video_id, video_type } = req.body;
    const result = await livestream.changeLens(dock_sn, video_id, video_type);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * POST /api/live/dock-camera
 * Cambia entre camara interna/externa del Dock.
 * Body: { "dock_sn": "...", "position": 1 }  (0=inside, 1=outside)
 */
router.post("/live/dock-camera", async (req, res) => {
  try {
    const { dock_sn, position } = req.body;
    const result = await livestream.changeDockCamera(dock_sn, position);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==========================================
// DISPOSITIVOS (todos)
// ==========================================

router.get("/devices", (req, res) => {
  const devices = cloudGateway.getDevices();
  res.json({ ok: true, data: devices });
});

// ==========================================
// STREAM RTMP (node-media-server fallback)
// ==========================================

router.get("/stream/status", (req, res) => {
  const status = getStreamStatus();
  res.json({ ok: true, data: status });
});

// ==========================================
// MQTT STATUS
// ==========================================

router.get("/mqtt/status", (req, res) => {
  const status = mqttModule.getStatus();
  res.json({ ok: true, data: status });
});

// ==========================================
// HEALTH CHECK
// ==========================================

router.get("/health", (req, res) => {
  const mqttStatus = mqttModule.getStatus();
  const streamStatus = getStreamStatus();
  const docks = dockManager.getDocks();
  const streams = livestream.getActiveStreams();

  res.json({
    ok: true,
    uptime: process.uptime(),
    mqtt: mqttStatus.connected ? "connected" : "disconnected",
    stream: streamStatus.active ? "active" : "inactive",
    docksOnline: Object.values(docks).filter((d) => d.online).length,
    activeStreams: Object.keys(streams).length,
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;
