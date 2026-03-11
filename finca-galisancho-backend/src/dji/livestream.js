// =============================================================================
// DJI Cloud API — Live Stream Manager (Dock-to-Cloud)
// Maneja: live_start_push, live_stop_push, live_set_quality,
//         live_lens_change, live_camera_change
//
// FLUJO DOCK-TO-CLOUD:
//   1. Dock 3 se conecta a tu broker MQTT automaticamente
//   2. Dock 3 publica live_capacity en thing/product/{dock_sn}/state
//   3. Tu servidor envia live_start_push en thing/product/{dock_sn}/services
//   4. Dock 3 instruye al dron (via AirLink) para push RTMP a tu SRS
//   5. Tu frontend consume HTTP-FLV/HLS desde SRS
//
// Referencia:
//   https://developer.dji.com/doc/cloud-api-tutorial/en/feature-set/dock-feature-set/dock-livestream.html
//   https://developer.dji.com/doc/cloud-api-tutorial/en/api-reference/dock-to-cloud/mqtt/dock/dock3/live.html
// =============================================================================

const { URL_TYPE, VIDEO_QUALITY, VIDEO_TYPE, DOCK_CAMERA_POSITION } = require("./topics");
const cloudGateway = require("./cloud-gateway");

// Estado de streams activos
const activeStreams = new Map(); // video_id → { dockSn, url, quality, startedAt, ... }

// =============================================================================
// CAMERA INDEX — Matrice 4TD (sub-device del Dock 3)
// =============================================================================
//
// video_id = {device_sn}/{camera_index}/{video_index}
//
// camera_index = {type}-{subtype}-{gimbalindex}
//
// Matrice 4TD cameras:
//   52-0-0  : Wide (gran angular)
//   53-0-0  : Zoom
//   61-0-0  : Thermal / IR
//   165-0-0 : Telemeter (laser rangefinder)
//
// video_index:
//   normal-0  : Stream normal/principal
//   normal-1  : Stream secundario (si disponible)
//
// Dock 3 tambien tiene camara propia (interior/exterior del dock)
// Se controla con live_camera_change (position: 0=inside, 1=outside)
//
// =============================================================================

const MATRICE_4TD_CAMERAS = {
  wide: "52-0-0",
  zoom: "53-0-0",
  thermal: "61-0-0",
  ir: "61-0-0",
  telemeter: "165-0-0",
};

/**
 * Construye el video_id para una camara del Matrice 4TD.
 * @param {string} deviceSn - SN del dron (aircraft, NO del dock)
 * @param {string} cameraName - "wide" | "zoom" | "thermal" | "ir" | "telemeter"
 * @param {number} videoIndex - 0=normal, 1=secundario
 */
function buildVideoId(deviceSn, cameraName = "wide", videoIndex = 0) {
  const cameraIndex = MATRICE_4TD_CAMERAS[cameraName];
  if (!cameraIndex) {
    throw new Error(
      `Camera desconocida: "${cameraName}". Opciones: ${Object.keys(MATRICE_4TD_CAMERAS).join(", ")}`
    );
  }
  return `${deviceSn}/${cameraIndex}/normal-${videoIndex}`;
}

// =============================================================================
// LIVE START PUSH
// =============================================================================
//
// Publica en: thing/product/{dock_sn}/services
// El Dock 3 es el GATEWAY — los comandos van al SN del Dock, no del dron.
//
// JSON publicado:
// {
//   "tid": "uuid",
//   "bid": "uuid",
//   "method": "live_start_push",
//   "timestamp": 1700000000000,
//   "data": {
//     "url_type": 1,                          ← 0=Agora, 1=RTMP, 3=GB28181, 4=WebRTC
//     "url": "rtmp://192.168.1.100:1935/live/drone-thermal",
//     "video_id": "1ZNBK7LC00AB/61-0-0/normal-0",
//     "video_quality": 0                       ← 0=Auto, 1=Smooth, 2=SD, 3=HD, 4=UHD
//   }
// }
//
// Respuesta (services_reply):
// {
//   "tid": "uuid",
//   "bid": "uuid",
//   "method": "live_start_push",
//   "timestamp": 1700000000000,
//   "data": { "result": 0 }                   ← 0 = exito
// }
//
// =============================================================================

/**
 * Inicia un live stream desde el dron (via Dock 3) hacia tu servidor RTMP/SRS.
 *
 * @param {object} params
 * @param {string} params.dockSn - SN del Dock 3 (gateway)
 * @param {string} params.deviceSn - SN del dron Matrice 4TD (aircraft/sub-device)
 * @param {string} params.url - URL destino RTMP (ej: "rtmp://192.168.1.100:1935/live/drone-thermal")
 * @param {number} [params.urlType=1] - 0=Agora, 1=RTMP, 3=GB28181, 4=WebRTC
 * @param {string} [params.camera="wide"] - "wide" | "zoom" | "thermal" | "ir" | "telemeter"
 * @param {number} [params.quality=0] - 0=Auto, 1=Smooth, 2=SD, 3=HD, 4=UHD
 * @returns {Promise<object>} Respuesta del Dock
 */
async function startLiveStream({
  dockSn,
  deviceSn,
  url,
  urlType = URL_TYPE.RTMP,
  camera = "wide",
  quality = VIDEO_QUALITY.AUTO,
}) {
  const videoId = buildVideoId(deviceSn, camera);

  const serviceData = {
    url_type: urlType,
    url,
    video_id: videoId,
    video_quality: quality,
  };

  console.log(
    `[LiveStream] Iniciando stream Dock→Cloud: dock=${dockSn}, camera=${camera}, url=${url}`
  );
  console.log(`[LiveStream] video_id=${videoId}, url_type=${urlType}, quality=${quality}`);

  const result = await cloudGateway.sendService(
    dockSn, // El comando va al DOCK (gateway), no al dron
    "live_start_push",
    serviceData
  );

  activeStreams.set(videoId, {
    dockSn,
    deviceSn,
    camera,
    url,
    urlType,
    quality,
    videoId,
    startedAt: new Date().toISOString(),
  });

  return { ...result, videoId };
}

// =============================================================================
// LIVE STOP PUSH
// =============================================================================

/**
 * Detiene un live stream activo.
 * @param {string} dockSn - SN del Dock 3
 * @param {string} videoId - video_id del stream a detener
 */
async function stopLiveStream(dockSn, videoId) {
  console.log(`[LiveStream] Deteniendo stream: dock=${dockSn}, video_id=${videoId}`);

  const result = await cloudGateway.sendService(dockSn, "live_stop_push", {
    video_id: videoId,
  });

  activeStreams.delete(videoId);
  return result;
}

// =============================================================================
// LIVE SET QUALITY
// =============================================================================

/**
 * Cambia la calidad de un stream activo sin detenerlo.
 * @param {string} dockSn
 * @param {string} videoId
 * @param {number} quality - 0=Auto, 1=Smooth, 2=SD, 3=HD, 4=UHD
 */
async function setStreamQuality(dockSn, videoId, quality) {
  console.log(`[LiveStream] Cambiando calidad: video_id=${videoId}, quality=${quality}`);

  const result = await cloudGateway.sendService(dockSn, "live_set_quality", {
    video_id: videoId,
    video_quality: quality,
  });

  const stream = activeStreams.get(videoId);
  if (stream) stream.quality = quality;

  return result;
}

// =============================================================================
// LIVE LENS CHANGE (cambiar tipo de lente: wide, zoom, ir, normal)
// =============================================================================

/**
 * Cambia el tipo de lente/video en un stream activo.
 * NO necesitas detener y reiniciar el stream.
 *
 * @param {string} dockSn
 * @param {string} videoId - video_id actual
 * @param {string} videoType - "normal" | "wide" | "zoom" | "ir"
 */
async function changeLens(dockSn, videoId, videoType) {
  console.log(`[LiveStream] Cambiando lente: video_id=${videoId}, tipo=${videoType}`);

  return cloudGateway.sendService(dockSn, "live_lens_change", {
    video_id: videoId,
    video_type: videoType,
  });
}

// =============================================================================
// LIVE CAMERA CHANGE (camara del Dock: interior vs exterior)
// =============================================================================

/**
 * Cambia entre la camara interna del Dock y la camara del dron.
 * Solo disponible en Dock 2/3.
 *
 * @param {string} dockSn
 * @param {number} position - 0=Inside dock, 1=Outside dock (dron)
 */
async function changeDockCamera(dockSn, position) {
  console.log(`[LiveStream] Cambiando camara dock: dock=${dockSn}, position=${position}`);

  return cloudGateway.sendService(dockSn, "live_camera_change", {
    position,
  });
}

// =============================================================================
// GETTERS
// =============================================================================

function getActiveStreams() {
  return Object.fromEntries(activeStreams);
}

function getActiveStream(videoId) {
  return activeStreams.get(videoId) || null;
}

module.exports = {
  startLiveStream,
  stopLiveStream,
  setStreamQuality,
  changeLens,
  changeDockCamera,
  buildVideoId,
  getActiveStreams,
  getActiveStream,
  MATRICE_4TD_CAMERAS,
  URL_TYPE,
  VIDEO_QUALITY,
  VIDEO_TYPE,
  DOCK_CAMERA_POSITION,
};
