// =============================================================================
// Finca Galisancho — DJI Matrice 4TD Dashboard Frontend
// =============================================================================

const API = window.location.origin;
// SRS corre en otro puerto — en produccion va detras de nginx en la misma URL
const SRS_BASE = window.SRS_URL || `${window.location.protocol}//${window.location.hostname}:8080`;

// --- Estado ---
let currentStream = null; // { videoId, dockSn, camera }
let flvPlayer = null;
let telemetryInterval = null;
let map = null;
let droneMarker = null;
let dronePath = null;
let pathCoords = [];

// =============================================================================
// INICIALIZACION
// =============================================================================

document.addEventListener("DOMContentLoaded", () => {
  initMap();
  loadDocks();
  startTelemetryPolling();
  log("Dashboard iniciado", "info");
});

// =============================================================================
// DOCKS
// =============================================================================

async function loadDocks() {
  try {
    const resp = await fetch(`${API}/api/docks`);
    const { data } = await resp.json();
    const docks = Object.values(data);

    const sel = document.getElementById("dockSelect");
    sel.innerHTML = '<option value="">Selecciona Dock...</option>';

    if (docks.length === 0) {
      sel.innerHTML = '<option value="">Esperando Dock 3...</option>';
      updateStatus("mqtt", false);
      log("Esperando conexion del Dock 3 al broker MQTT...", "info");
      // Reintentar en 5s
      setTimeout(loadDocks, 5000);
      return;
    }

    docks.forEach((dock) => {
      const opt = document.createElement("option");
      opt.value = dock.sn;
      opt.textContent = `Dock ${dock.sn.substring(0, 8)}... ${dock.online ? "" : "(offline)"}`;
      if (dock.aircraft_sn) {
        opt.textContent += ` + ${dock.aircraft_sn.substring(0, 8)}...`;
      }
      sel.appendChild(opt);
    });

    updateStatus("mqtt", true);
    log(`${docks.length} dock(s) detectados`, "success");

    // Auto-select si solo hay uno
    if (docks.length === 1) {
      sel.value = docks[0].sn;
      onDockSelected(docks[0].sn);
    }
  } catch (err) {
    log(`Error cargando docks: ${err.message}`, "error");
    setTimeout(loadDocks, 5000);
  }
}

async function onDockSelected(dockSn) {
  if (!dockSn) return;
  try {
    const resp = await fetch(`${API}/api/docks/${dockSn}`);
    const { data } = await resp.json();

    if (data.cameras && data.cameras.length > 0) {
      log(`Dock ${dockSn.substring(0, 8)}: ${data.cameras.length} camaras disponibles`, "success");
    }

    // Habilitar boton de start
    document.getElementById("btnStart").disabled = false;
  } catch (err) {
    log(`Error: ${err.message}`, "error");
  }
}

// =============================================================================
// LIVE STREAM — START / STOP
// =============================================================================

async function startStream() {
  const dockSn = document.getElementById("dockSelect").value;
  const camera = document.getElementById("cameraSelect").value;
  const quality = parseInt(document.getElementById("qualitySelect").value, 10);

  if (!dockSn) {
    log("Selecciona un Dock primero", "error");
    return;
  }

  setBtnLoading("btnStart", true);
  log(`Iniciando stream: camera=${camera}, quality=${quality}...`, "info");

  try {
    const resp = await fetch(`${API}/api/live/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dock_sn: dockSn, camera, quality }),
    });

    const result = await resp.json();

    if (!result.ok) {
      log(`Error: ${result.error}`, "error");
      setBtnLoading("btnStart", false);
      return;
    }

    currentStream = {
      videoId: result.data.videoId,
      dockSn: dockSn,
      camera: camera,
      urls: result.data.stream_urls,
    };

    log(`Stream iniciado. Conectando video...`, "success");
    log(`RTMP: ${currentStream.urls.rtmp_input}`, "info");
    log(`HTTP-FLV: ${currentStream.urls.http_flv}`, "info");

    // Conectar video player (HTTP-FLV = baja latencia)
    connectVideoPlayer(currentStream.urls.http_flv);

    // UI
    document.getElementById("btnStart").style.display = "none";
    document.getElementById("btnStop").style.display = "inline-block";
    document.getElementById("videoBadge").classList.add("active");
    updateStatus("stream", true);
  } catch (err) {
    log(`Error iniciando stream: ${err.message}`, "error");
  }

  setBtnLoading("btnStart", false);
}

async function stopStream() {
  if (!currentStream) return;

  try {
    await fetch(`${API}/api/live/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dock_sn: currentStream.dockSn,
        video_id: currentStream.videoId,
      }),
    });

    log("Stream detenido", "info");
  } catch (err) {
    log(`Error deteniendo stream: ${err.message}`, "error");
  }

  disconnectVideoPlayer();
  currentStream = null;

  document.getElementById("btnStart").style.display = "inline-block";
  document.getElementById("btnStop").style.display = "none";
  document.getElementById("videoBadge").classList.remove("active");
  document.getElementById("videoPlaceholder").style.display = "flex";
  updateStatus("stream", false);
}

// =============================================================================
// LIVE STREAM — LENS / QUALITY
// =============================================================================

async function changeLens(videoType) {
  if (!currentStream) return;

  try {
    await fetch(`${API}/api/live/lens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dock_sn: currentStream.dockSn,
        video_id: currentStream.videoId,
        video_type: videoType,
      }),
    });
    log(`Lente cambiada a: ${videoType}`, "success");

    // Actualizar botones
    document.querySelectorAll(".lens-btn").forEach((b) => b.classList.remove("active"));
    document.querySelector(`.lens-btn[data-type="${videoType}"]`)?.classList.add("active");
  } catch (err) {
    log(`Error cambiando lente: ${err.message}`, "error");
  }
}

async function changeQuality() {
  if (!currentStream) return;
  const quality = parseInt(document.getElementById("qualitySelect").value, 10);

  try {
    await fetch(`${API}/api/live/quality`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dock_sn: currentStream.dockSn,
        video_id: currentStream.videoId,
        quality,
      }),
    });
    log(`Calidad cambiada a: ${quality}`, "success");
  } catch (err) {
    log(`Error: ${err.message}`, "error");
  }
}

// =============================================================================
// VIDEO PLAYER (flv.js para HTTP-FLV, baja latencia)
// =============================================================================

function connectVideoPlayer(url) {
  const videoEl = document.getElementById("videoPlayer");
  const placeholder = document.getElementById("videoPlaceholder");

  disconnectVideoPlayer();

  if (typeof flvjs !== "undefined" && flvjs.isSupported()) {
    flvPlayer = flvjs.createPlayer({
      type: "flv",
      url: url,
      isLive: true,
    }, {
      enableWorker: true,
      enableStashBuffer: false,
      stashInitialSize: 128,
      lazyLoad: false,
    });

    flvPlayer.attachMediaElement(videoEl);
    flvPlayer.load();
    flvPlayer.play().catch(() => {});

    flvPlayer.on(flvjs.Events.ERROR, (errType, errDetail) => {
      log(`Video error: ${errType} - ${errDetail}`, "error");
      // Reintentar en 3s
      setTimeout(() => {
        if (currentStream) connectVideoPlayer(url);
      }, 3000);
    });

    placeholder.style.display = "none";
    log("Video player conectado (HTTP-FLV)", "success");
  } else {
    // Fallback: HLS con video nativo
    const hlsUrl = url.replace(".flv", ".m3u8");
    if (typeof Hls !== "undefined" && Hls.isSupported()) {
      const hls = new Hls({ liveDurationInfinity: true, lowLatencyMode: true });
      hls.loadSource(hlsUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => videoEl.play());
      placeholder.style.display = "none";
      log("Video player conectado (HLS fallback)", "info");
    } else {
      videoEl.src = hlsUrl;
      videoEl.play().catch(() => {});
      placeholder.style.display = "none";
    }
  }
}

function disconnectVideoPlayer() {
  if (flvPlayer) {
    flvPlayer.pause();
    flvPlayer.unload();
    flvPlayer.detachMediaElement();
    flvPlayer.destroy();
    flvPlayer = null;
  }
}

// =============================================================================
// TELEMETRIA (polling cada 1s)
// =============================================================================

function startTelemetryPolling() {
  if (telemetryInterval) clearInterval(telemetryInterval);
  telemetryInterval = setInterval(fetchTelemetry, 1000);
  fetchTelemetry();
}

async function fetchTelemetry() {
  try {
    const resp = await fetch(`${API}/api/telemetry/latest`);
    const { data } = await resp.json();
    if (data) updateTelemetryUI(data);
  } catch (err) {
    // silencioso
  }
}

function updateTelemetryUI(t) {
  setTelem("altitude", t.altitude, "m");
  setTelem("speed", t.horizontalSpeed, "m/s");
  setTelem("distance", t.homeDistance, "m");
  setTelem("satellites", t.gpsCount, "");
  setTelem("heading", t.attitudeYaw, "deg");
  setTelem("vspeed", t.verticalSpeed, "m/s");

  // Bateria
  const batt = t.batteryPercent;
  if (batt !== undefined && batt !== null) {
    setTelem("battery", batt, "%");
    const fill = document.getElementById("batteryFill");
    if (fill) {
      fill.style.width = `${batt}%`;
      fill.className = "battery-fill " + (batt > 50 ? "high" : batt > 20 ? "medium" : "low");
    }
  }

  // Mapa
  if (t.latitude && t.longitude && map) {
    const pos = [t.latitude, t.longitude];

    if (!droneMarker) {
      droneMarker = L.circleMarker(pos, {
        radius: 8,
        color: "#22d3ee",
        fillColor: "#22d3ee",
        fillOpacity: 0.9,
        weight: 2,
      }).addTo(map);
      map.setView(pos, 17);
    } else {
      droneMarker.setLatLng(pos);
    }

    // Path
    pathCoords.push(pos);
    if (pathCoords.length > 500) pathCoords.shift();

    if (!dronePath) {
      dronePath = L.polyline(pathCoords, {
        color: "#22d3ee",
        weight: 2,
        opacity: 0.5,
      }).addTo(map);
    } else {
      dronePath.setLatLngs(pathCoords);
    }

    // Centrar mapa cada 10 updates
    if (pathCoords.length % 10 === 0) {
      map.panTo(pos);
    }
  }
}

function setTelem(id, value, unit) {
  const el = document.getElementById(`telem-${id}`);
  if (!el) return;
  if (value === undefined || value === null) {
    el.innerHTML = `--<span class="telem-unit">${unit}</span>`;
    return;
  }
  const formatted = typeof value === "number" ? value.toFixed(1) : value;
  el.innerHTML = `${formatted}<span class="telem-unit">${unit}</span>`;
}

// =============================================================================
// MAPA (Leaflet)
// =============================================================================

function initMap() {
  const mapEl = document.getElementById("map");
  if (!mapEl) return;

  map = L.map("map", {
    zoomControl: false,
    attributionControl: false,
  }).setView([40.9, -5.6], 15); // Galisancho, Salamanca aprox

  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
    maxZoom: 20,
  }).addTo(map);

  L.control.zoom({ position: "bottomright" }).addTo(map);
}

// =============================================================================
// UI HELPERS
// =============================================================================

function updateStatus(type, online) {
  const dot = document.getElementById(`status-${type}`);
  if (dot) {
    dot.className = `status-dot ${online ? (type === "stream" ? "streaming" : "online") : "offline"}`;
  }
}

function setBtnLoading(id, loading) {
  const btn = document.getElementById(id);
  if (btn) btn.disabled = loading;
}

function log(msg, type = "") {
  const panel = document.getElementById("logPanel");
  if (!panel) return;

  const time = new Date().toLocaleTimeString("es-ES", { hour12: false });
  const entry = document.createElement("div");
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<span class="time">${time}</span><span class="msg">${msg}</span>`;
  panel.appendChild(entry);
  panel.scrollTop = panel.scrollHeight;

  // Max 100 entries
  while (panel.children.length > 100) {
    panel.removeChild(panel.firstChild);
  }
}

// Exponer globalmente para onclick
window.startStream = startStream;
window.stopStream = stopStream;
window.changeLens = changeLens;
window.changeQuality = changeQuality;
window.onDockSelected = onDockSelected;
window.loadDocks = loadDocks;
