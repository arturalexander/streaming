// =============================================================================
// DJI Cloud API — Definicion de Topics MQTT
// Referencia: https://developer.dji.com/doc/cloud-api-tutorial/en/api-reference/pilot-to-cloud/mqtt/topic-definition.html
// =============================================================================

/**
 * Genera los topics MQTT para un gateway (Remote Controller / Dock) y su sub-device (dron).
 *
 * Convencion DJI Cloud API:
 *   - sys/   → Lifecycle del dispositivo (registro, topo online/offline)
 *   - thing/ → Thing Model (Property, Service, Event)
 *
 * {gateway_sn} = SN del RC o Dock (ej: "1581F5FKD232800D4TK8")
 * {device_sn}  = SN del dron/aircraft (ej: "1581F5AKB23AG0L0087Y")
 */

// --- Topics del SISTEMA (sys/) ---
const SYS_TOPICS = {
  // Device online/offline + topology (update_topo)
  STATUS: "sys/product/{gateway_sn}/status",
  STATUS_REPLY: "sys/product/{gateway_sn}/status_reply",
};

// --- Topics del Thing Model (thing/) ---
const THING_TOPICS = {
  // OSD: Telemetria de vuelo en tiempo real (~0.5Hz)
  OSD: "thing/product/{device_sn}/osd",

  // State: Propiedades que cambian por evento (live_capacity, firmware_version, etc.)
  STATE: "thing/product/{device_sn}/state",

  // Services: Comandos cloud→device (live_start_push, live_stop_push, etc.)
  SERVICES: "thing/product/{gateway_sn}/services",
  SERVICES_REPLY: "thing/product/{gateway_sn}/services_reply",

  // Events: Eventos device→cloud (file_upload_callback, hms, etc.)
  EVENTS: "thing/product/{gateway_sn}/events",
  EVENTS_REPLY: "thing/product/{gateway_sn}/events_reply",

  // Requests: Peticiones device→cloud (config, license)
  REQUESTS: "thing/product/{gateway_sn}/requests",
  REQUESTS_REPLY: "thing/product/{gateway_sn}/requests_reply",

  // Property set: Configurar propiedades del device
  PROPERTY_SET: "thing/product/{gateway_sn}/property/set",
  PROPERTY_SET_REPLY: "thing/product/{gateway_sn}/property/set_reply",

  // DRC: Direct Remote Control (vuelo manual remoto)
  DRC_UP: "thing/product/{gateway_sn}/drc/up",
  DRC_DOWN: "thing/product/{gateway_sn}/drc/down",
};

// --- Wildcards para suscripcion ---
const SUBSCRIBE_WILDCARDS = [
  // Sys
  "sys/product/+/status",

  // Thing Model — gateway
  "thing/product/+/services_reply",
  "thing/product/+/events",
  "thing/product/+/requests",
  "thing/product/+/property/set_reply",

  // Thing Model — device (osd, state)
  "thing/product/+/osd",
  "thing/product/+/state",

  // DRC upstream
  "thing/product/+/drc/up",
];

// --- Helpers ---

function buildTopic(template, vars) {
  let topic = template;
  for (const [key, value] of Object.entries(vars)) {
    topic = topic.replace(`{${key}}`, value);
  }
  return topic;
}

/**
 * Extrae el SN del topic MQTT.
 * Ej: "thing/product/ABC123/osd" → "ABC123"
 */
function extractSnFromTopic(topic) {
  const parts = topic.split("/");
  // El SN siempre esta en la posicion 2 (0-indexed)
  return parts[2] || null;
}

/**
 * Identifica el tipo de topic.
 */
function identifyTopicType(topic) {
  if (topic.includes("/osd")) return "osd";
  if (topic.includes("/state")) return "state";
  if (topic.includes("/services_reply")) return "services_reply";
  if (topic.includes("/services")) return "services";
  if (topic.includes("/events_reply")) return "events_reply";
  if (topic.includes("/events")) return "events";
  if (topic.includes("/requests_reply")) return "requests_reply";
  if (topic.includes("/requests")) return "requests";
  if (topic.includes("/status_reply")) return "status_reply";
  if (topic.includes("/status")) return "status";
  if (topic.includes("/property/set_reply")) return "property_set_reply";
  if (topic.includes("/property/set")) return "property_set";
  if (topic.includes("/drc/up")) return "drc_up";
  if (topic.includes("/drc/down")) return "drc_down";
  return "unknown";
}

// =============================================================================
// Enum url_type para Live Streaming
// =============================================================================
// IMPORTANTE: Los valores son DIFERENTES entre Pilot-to-Cloud y Dock-to-Cloud
//
// Dock-to-Cloud (Dock 2/3):     Pilot-to-Cloud (RC):
//   0 = Agora                     1 = Agora
//   1 = RTMP                      2 = RTMP
//   3 = GB28181                   3 = RTSP (solo Pilot)
//   4 = WebRTC (WHIP)             4 = GB28181
// =============================================================================

// Usar estos valores para Dock 3
const URL_TYPE = {
  AGORA: 0,
  RTMP: 1,
  GB28181: 3,
  WEBRTC: 4,
};

// --- Enum video_quality ---
// Dock-to-Cloud specs:
//   0 = Adaptive (auto)
//   1 = Smooth (960x540, 512Kbps)
//   2 = SD (1280x720, 1Mbps)
//   3 = HD (1280x720, 1.5Mbps)
//   4 = UHD (1920x1080, 3Mbps)
const VIDEO_QUALITY = {
  AUTO: 0,
  SMOOTH: 1,
  SD: 2,
  HD: 3,
  ULTRA_HD: 4,
};

// --- Enum video_type (para live_lens_change) ---
const VIDEO_TYPE = {
  NORMAL: "normal",
  WIDE: "wide",
  ZOOM: "zoom",
  IR: "ir",
};

// --- Dock camera position (para live_camera_change) ---
const DOCK_CAMERA_POSITION = {
  INSIDE: 0, // Camara dentro del dock
  OUTSIDE: 1, // Camara fuera del dock (del dron)
};

module.exports = {
  SYS_TOPICS,
  THING_TOPICS,
  SUBSCRIBE_WILDCARDS,
  URL_TYPE,
  VIDEO_QUALITY,
  VIDEO_TYPE,
  DOCK_CAMERA_POSITION,
  buildTopic,
  extractSnFromTopic,
  identifyTopicType,
};
