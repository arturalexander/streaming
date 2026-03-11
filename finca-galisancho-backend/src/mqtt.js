const mqtt = require("mqtt");
const {
  saveTelemetryToFirestore,
  updateDroneState,
  updateDockState,
  saveFlightRecord,
} = require("./firebase");
const cloudGateway = require("./dji/cloud-gateway");

// --- Estado interno ---
let client = null;
let isConnected = false;
let lastTelemetry = null;
let currentFlight = null;

// Throttle: evitar escrituras excesivas a Firestore
const SAVE_INTERVAL = parseInt(process.env.TELEMETRY_SAVE_INTERVAL_MS || "2000", 10);
let lastSaveTime = 0;

// --- Parsear telemetria OSD del Matrice 4TD ---
function parseDroneTelemetry(osdData) {
  try {
    const osd = osdData || {};

    return {
      // Posicion
      latitude: osd.latitude,
      longitude: osd.longitude,
      altitude: osd.height || osd.altitude,
      elevation: osd.elevation,

      // Velocidad
      horizontalSpeed: osd.horizontal_speed,
      verticalSpeed: osd.vertical_speed,

      // Orientacion
      attitudePitch: osd.attitude_pitch,
      attitudeRoll: osd.attitude_roll,
      attitudeYaw: osd.attitude_head || osd.attitude_yaw,

      // Bateria
      batteryPercent: osd.battery?.capacity_percent,
      batteryVoltage: osd.battery?.voltage,
      batteryTemperature: osd.battery?.temperature,

      // Estado de vuelo
      flightMode: osd.mode_code,
      gpsCount: osd.position_state?.gps_number,
      gpsFixed: osd.position_state?.is_fixed,
      homeDistance: osd.home_distance,

      // Gimbal
      gimbalPitch: osd.gimbal?.gimbal_pitch,
      gimbalYaw: osd.gimbal?.gimbal_yaw,
      gimbalRoll: osd.gimbal?.gimbal_roll,

      // Viento
      windSpeed: osd.wind_speed,
      windDirection: osd.wind_direction,

      // Storage
      storageCapacity: osd.storage?.total,
      storageUsed: osd.storage?.used,

      // Live status (viene en OSD cuando hay stream activo)
      liveStatus: osd.live_status,
    };
  } catch (err) {
    console.error("[MQTT] Error parseando telemetria:", err.message);
    return null;
  }
}

// --- Parsear estado del Dock 3 ---
function parseDockStatus(dockData) {
  try {
    const dock = dockData || {};

    return {
      modeCode: dock.mode_code,
      coverState: dock.cover_state,
      putterState: dock.putter_state,
      chargeState: dock.drone_charge_state,
      droneInDock: dock.drone_in_dock,
      droneBatteryPercent: dock.drone_battery_percent,
      rainfall: dock.rainfall,
      windSpeed: dock.wind_speed,
      environmentTemperature: dock.environment_temperature,
      environmentHumidity: dock.environment_humidity,
      networkState: dock.network_state,
      networkType: dock.network_state?.type,
      storageCapacity: dock.storage?.total,
      storageUsed: dock.storage?.used,
    };
  } catch (err) {
    console.error("[MQTT] Error parseando estado del dock:", err.message);
    return null;
  }
}

// --- Conectar al broker MQTT ---
function connect() {
  const brokerUrl = process.env.MQTT_BROKER_URL || "mqtt://localhost:1883";

  const options = {
    clientId: process.env.MQTT_CLIENT_ID || `finca-galisancho-server-${Date.now()}`,
    clean: true,
    connectTimeout: 10000,
    reconnectPeriod: 5000,
    protocolVersion: 5, // MQTT v5 — requerido por DJI Cloud API
  };

  if (process.env.MQTT_USERNAME) {
    options.username = process.env.MQTT_USERNAME;
    options.password = process.env.MQTT_PASSWORD;
  }

  console.log(`[MQTT] Conectando a ${brokerUrl}...`);
  client = mqtt.connect(brokerUrl, options);

  client.on("connect", () => {
    isConnected = true;
    console.log("[MQTT] Conectado al broker");

    // Inicializar DJI Cloud Gateway con este cliente
    cloudGateway.init(client);

    // Suscribirse a TODOS los topics DJI Cloud API
    const topics = cloudGateway.getSubscribeTopics();

    topics.forEach((topic) => {
      client.subscribe(topic, { qos: 1 }, (err) => {
        if (err) {
          console.error(`[MQTT] Error suscribiendo a ${topic}:`, err.message);
        } else {
          console.log(`[MQTT] Suscrito a: ${topic}`);
        }
      });
    });
  });

  client.on("message", async (topic, payload) => {
    try {
      // Enrutar mensaje a traves del DJI Cloud Gateway
      const result = cloudGateway.routeMessage(topic, payload);
      if (!result) return;

      switch (result.type) {
        case "osd": {
          // Telemetria del dron
          const telemetry = parseDroneTelemetry(result.osd);
          if (!telemetry) return;

          lastTelemetry = { ...telemetry, deviceSn: result.deviceSn, receivedAt: Date.now() };

          await updateDroneState(lastTelemetry);

          const now = Date.now();
          if (now - lastSaveTime >= SAVE_INTERVAL) {
            lastSaveTime = now;
            await saveTelemetryToFirestore(lastTelemetry);
          }

          handleFlightDetection(telemetry);
          break;
        }

        case "state": {
          // State del device (live_capacity, etc.)
          // Si es un dock, parsear como dock
          const devices = cloudGateway.getDevices();
          const device = devices[result.deviceSn];
          if (device && device.domain === 2) {
            // Es un gateway/dock
            const dockStatus = parseDockStatus(result.state);
            if (dockStatus) {
              await updateDockState(dockStatus);
            }
          }
          break;
        }

        case "status":
          console.log(
            `[MQTT] Device topology actualizada. Devices:`,
            Object.keys(cloudGateway.getDevices())
          );
          break;

        case "services_reply":
          // Ya manejado internamente por cloudGateway (resuelve promesas)
          break;

        case "events":
          console.log(
            `[MQTT] Evento: method=${result.method}`,
            JSON.stringify(result.data).substring(0, 200)
          );
          break;

        case "requests":
          // Ya manejado internamente por cloudGateway
          break;
      }
    } catch (err) {
      console.error("[MQTT] Error procesando mensaje:", err.message);
    }
  });

  client.on("error", (err) => {
    console.error("[MQTT] Error de conexion:", err.message);
  });

  client.on("close", () => {
    isConnected = false;
    console.log("[MQTT] Conexion cerrada");
  });

  client.on("reconnect", () => {
    console.log("[MQTT] Reconectando...");
  });
}

// --- Detectar inicio/fin de vuelo ---
function handleFlightDetection(telemetry) {
  const isFlying =
    telemetry.flightMode !== undefined &&
    telemetry.flightMode !== 0 &&
    telemetry.altitude > 0;

  if (isFlying && !currentFlight) {
    currentFlight = {
      startedAt: new Date().toISOString(),
      startLat: telemetry.latitude,
      startLng: telemetry.longitude,
      maxAltitude: telemetry.altitude,
      path: [],
    };
    console.log("[MQTT] Vuelo detectado - inicio registro");
  } else if (isFlying && currentFlight) {
    if (telemetry.altitude > currentFlight.maxAltitude) {
      currentFlight.maxAltitude = telemetry.altitude;
    }
    currentFlight.path.push({
      lat: telemetry.latitude,
      lng: telemetry.longitude,
      alt: telemetry.altitude,
      t: Date.now(),
    });
  } else if (!isFlying && currentFlight) {
    currentFlight.endedAt = new Date().toISOString();
    currentFlight.endLat = telemetry.latitude;
    currentFlight.endLng = telemetry.longitude;
    currentFlight.duration =
      new Date(currentFlight.endedAt) - new Date(currentFlight.startedAt);

    saveFlightRecord(currentFlight).catch((err) =>
      console.error("[MQTT] Error guardando vuelo:", err.message)
    );

    console.log(
      `[MQTT] Vuelo finalizado - duracion: ${Math.round(currentFlight.duration / 1000)}s`
    );
    currentFlight = null;
  }
}

// --- Publicar en un topic (helper para uso externo) ---
function publish(topic, message, opts = { qos: 1 }) {
  if (client && isConnected) {
    client.publish(topic, JSON.stringify(message), opts);
  }
}

// --- Desconectar ---
function disconnect() {
  if (client) {
    client.end();
    console.log("[MQTT] Desconectado");
  }
}

// --- Getters ---
function getStatus() {
  return { connected: isConnected };
}

function getLastTelemetry() {
  return lastTelemetry;
}

function getCurrentFlight() {
  return currentFlight;
}

function getClient() {
  return client;
}

module.exports = {
  connect,
  disconnect,
  publish,
  getStatus,
  getLastTelemetry,
  getCurrentFlight,
  getClient,
};
