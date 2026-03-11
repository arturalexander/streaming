// =============================================================================
// DJI Cloud API — Gateway MQTT Principal
// Maneja: topology (update_topo), OSD, state, events, requests, services_reply
// Referencia: https://developer.dji.com/doc/cloud-api-tutorial/en/overview/basic-concept/mqtt.html
// =============================================================================

const { v4: uuidv4 } = require("uuid");
const {
  SYS_TOPICS,
  THING_TOPICS,
  SUBSCRIBE_WILDCARDS,
  buildTopic,
  extractSnFromTopic,
  identifyTopicType,
} = require("./topics");
const dockManager = require("./dock-manager");

// --- Estado global de dispositivos registrados ---
const devices = new Map(); // gateway_sn → { gateway_sn, device_sn, domain, type, sub_type, ... }
const liveCapacity = new Map(); // gateway_sn → live_capacity object
const pendingServices = new Map(); // tid → { resolve, reject, timeout, method }

let mqttClient = null;

// --- Inicializar con un cliente MQTT ya conectado ---
function init(client) {
  mqttClient = client;
}

// =============================================================================
// HANDLERS POR TIPO DE TOPIC
// =============================================================================

/**
 * sys/product/{gateway_sn}/status
 * El device envia update_topo al conectarse (online) o desconectarse (offline).
 */
function handleStatus(topic, message) {
  const gatewaySn = extractSnFromTopic(topic);
  const { method, data, tid, bid, timestamp } = message;

  if (method === "update_topo") {
    console.log(`[DJI Gateway] update_topo de gateway: ${gatewaySn}`);

    // data contiene: { domain, type, sub_type, device_secret, nonce, version, sub_devices: [...] }
    const deviceInfo = {
      gateway_sn: gatewaySn,
      domain: data.domain, // 0=sub-device, 2=gateway
      type: data.type, // device type
      sub_type: data.sub_type,
      version: data.version,
      online: true,
      lastSeen: Date.now(),
      sub_devices: data.sub_devices || [],
    };

    devices.set(gatewaySn, deviceInfo);

    // Registrar en dock-manager (gestiona la relacion dock↔aircraft)
    dockManager.registerDock(gatewaySn, data);

    // Registrar sub-devices (drones conectados al gateway/dock)
    if (data.sub_devices) {
      data.sub_devices.forEach((sub) => {
        console.log(
          `[DJI Gateway]   Sub-device: ${sub.sn} (type=${sub.type}, sub_type=${sub.sub_type})`
        );
        devices.set(sub.sn, {
          gateway_sn: gatewaySn,
          device_sn: sub.sn,
          domain: 0,
          type: sub.type,
          sub_type: sub.sub_type,
          version: sub.version,
          online: true,
          lastSeen: Date.now(),
        });
      });
    }

    // Responder con status_reply
    const replyTopic = buildTopic(SYS_TOPICS.STATUS_REPLY, {
      gateway_sn: gatewaySn,
    });

    const reply = {
      tid,
      bid,
      timestamp: Date.now(),
      data: { result: 0 }, // 0 = success
    };

    mqttClient.publish(replyTopic, JSON.stringify(reply), { qos: 1 });
    console.log(`[DJI Gateway] status_reply enviado a ${gatewaySn}`);
  }
}

/**
 * thing/product/{device_sn}/osd
 * Telemetria en tiempo real del dron (0.5Hz).
 */
function handleOsd(topic, message) {
  const deviceSn = extractSnFromTopic(topic);
  // message.data contiene los campos OSD del Matrice 4TD
  return { deviceSn, osd: message.data || message };
}

/**
 * thing/product/{device_sn}/state
 * Cambios de estado (event-driven): live_capacity, firmware_version, etc.
 */
function handleState(topic, message) {
  const deviceSn = extractSnFromTopic(topic);
  const data = message.data || message;

  // Capturar live_capacity si viene (el Dock la publica cuando el aircraft se conecta)
  if (data.live_capacity) {
    liveCapacity.set(deviceSn, data.live_capacity);
    dockManager.updateLiveCapacity(deviceSn, data.live_capacity);
  }

  return { deviceSn, state: data };
}

/**
 * thing/product/{gateway_sn}/services_reply
 * Respuesta a comandos que enviamos (live_start_push, live_stop_push, etc.)
 */
function handleServicesReply(topic, message) {
  const gatewaySn = extractSnFromTopic(topic);
  const { tid, bid, method, data } = message;

  console.log(
    `[DJI Gateway] services_reply de ${gatewaySn}: method=${method}, result=${data?.result}`
  );

  // Resolver la promesa pendiente
  const pending = pendingServices.get(tid);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingServices.delete(tid);
    if (data?.result === 0) {
      pending.resolve({ gatewaySn, method, data });
    } else {
      pending.reject(
        new Error(
          `Service ${method} failed: result=${data?.result}, output=${JSON.stringify(data?.output)}`
        )
      );
    }
  }

  return { gatewaySn, method, result: data?.result, data };
}

/**
 * thing/product/{gateway_sn}/events
 * Eventos del device: file_upload_callback, hms, fly_zones, etc.
 */
function handleEvents(topic, message) {
  const gatewaySn = extractSnFromTopic(topic);
  const { tid, bid, method, data, need_reply } = message;

  console.log(
    `[DJI Gateway] Evento de ${gatewaySn}: method=${method}, need_reply=${need_reply}`
  );

  // Si el device requiere ACK, enviarlo
  if (need_reply === 1) {
    const replyTopic = buildTopic(THING_TOPICS.EVENTS_REPLY, {
      gateway_sn: gatewaySn,
    });

    const reply = {
      tid,
      bid,
      method,
      timestamp: Date.now(),
      data: { result: 0 },
    };

    mqttClient.publish(replyTopic, JSON.stringify(reply), { qos: 1 });
  }

  return { gatewaySn, method, data };
}

/**
 * thing/product/{gateway_sn}/requests
 * Peticiones del device: config, storage_config, etc.
 */
function handleRequests(topic, message) {
  const gatewaySn = extractSnFromTopic(topic);
  const { tid, bid, method, data } = message;

  console.log(`[DJI Gateway] Request de ${gatewaySn}: method=${method}`);

  // Responder segun el tipo de request
  const replyTopic = buildTopic(THING_TOPICS.REQUESTS_REPLY, {
    gateway_sn: gatewaySn,
  });

  let replyData;

  if (method === "storage_config_get") {
    // El device solicita configuracion de almacenamiento (S3/OSS)
    replyData = {
      result: 0,
      output: {
        bucket: process.env.STORAGE_BUCKET || "",
        region: process.env.STORAGE_REGION || "",
        credentials: {
          access_key_id: process.env.STORAGE_ACCESS_KEY || "",
          access_key_secret: process.env.STORAGE_SECRET_KEY || "",
          expire: 3600,
          security_token: "",
        },
        endpoint: process.env.STORAGE_ENDPOINT || "",
        provider: process.env.STORAGE_PROVIDER || "aws",
        object_key_prefix: `dji/${gatewaySn}/`,
      },
    };
  } else {
    // Delegar al dock-manager (airport_bind_status, config, etc.)
    replyData = dockManager.handleDockRequest(gatewaySn, method, data);
  }

  const reply = {
    tid,
    bid,
    method,
    timestamp: Date.now(),
    data: replyData,
  };

  mqttClient.publish(replyTopic, JSON.stringify(reply), { qos: 1 });

  return { gatewaySn, method, data };
}

// =============================================================================
// ENVIAR COMANDOS (Cloud → Device)
// =============================================================================

/**
 * Envia un servicio (comando) al device via MQTT y espera la respuesta.
 * Topic: thing/product/{gateway_sn}/services
 *
 * @param {string} gatewaySn - SN del gateway
 * @param {string} method - Nombre del servicio (ej: "live_start_push")
 * @param {object} data - Payload del servicio
 * @param {number} timeoutMs - Timeout en ms (default 15s)
 * @returns {Promise<object>} - Respuesta del device
 */
function sendService(gatewaySn, method, data, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!mqttClient) {
      return reject(new Error("MQTT client not initialized"));
    }

    const tid = uuidv4();
    const bid = uuidv4();

    const message = {
      tid,
      bid,
      method,
      timestamp: Date.now(),
      data,
    };

    const topic = buildTopic(THING_TOPICS.SERVICES, {
      gateway_sn: gatewaySn,
    });

    // Registrar pending con timeout
    const timeout = setTimeout(() => {
      pendingServices.delete(tid);
      reject(new Error(`Service ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    pendingServices.set(tid, { resolve, reject, timeout, method });

    mqttClient.publish(topic, JSON.stringify(message), { qos: 1 }, (err) => {
      if (err) {
        clearTimeout(timeout);
        pendingServices.delete(tid);
        reject(new Error(`Failed to publish ${method}: ${err.message}`));
      } else {
        console.log(
          `[DJI Gateway] Service enviado: ${method} → ${gatewaySn} (tid=${tid})`
        );
      }
    });
  });
}

// =============================================================================
// ROUTER DE MENSAJES MQTT
// =============================================================================

/**
 * Procesa un mensaje MQTT entrante y lo enruta al handler correcto.
 * Retorna un objeto { type, ... } con los datos parseados.
 */
function routeMessage(topic, rawPayload) {
  let message;
  try {
    message = JSON.parse(rawPayload.toString());
  } catch (err) {
    console.error(`[DJI Gateway] JSON invalido en topic ${topic}`);
    return null;
  }

  const type = identifyTopicType(topic);

  switch (type) {
    case "status":
      handleStatus(topic, message);
      return { type, ...message };

    case "osd":
      return { type, ...handleOsd(topic, message) };

    case "state":
      return { type, ...handleState(topic, message) };

    case "services_reply":
      return { type, ...handleServicesReply(topic, message) };

    case "events":
      return { type, ...handleEvents(topic, message) };

    case "requests":
      return { type, ...handleRequests(topic, message) };

    default:
      console.log(`[DJI Gateway] Topic no manejado: ${topic} (type=${type})`);
      return { type, topic, message };
  }
}

// =============================================================================
// GETTERS
// =============================================================================

function getDevices() {
  return Object.fromEntries(devices);
}

function getDevice(sn) {
  return devices.get(sn) || null;
}

function getLiveCapacity(sn) {
  return liveCapacity.get(sn) || null;
}

function getSubscribeTopics() {
  return SUBSCRIBE_WILDCARDS;
}

module.exports = {
  init,
  routeMessage,
  sendService,
  getDevices,
  getDevice,
  getLiveCapacity,
  getSubscribeTopics,
};
