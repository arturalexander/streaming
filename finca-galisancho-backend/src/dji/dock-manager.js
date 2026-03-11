// =============================================================================
// DJI Cloud API — Dock 3 Manager
// Gestiona: configuracion inicial, binding, estado del dock, requests
//
// COMO CONECTAR EL DOCK 3 A TU SERVIDOR:
// =============================================================================
//
// PASO UNICO (solo la primera vez, con DJI Pilot 2 en el RC):
//
//   1. Enciende el Dock 3 y conecta el RC Pro al Dock
//   2. En DJI Pilot 2 > Cloud Service > Open Platforms
//   3. Introduce la URL: http://{tu_ip}:3000/pilot-login
//   4. Login → Pilot 2 recibe los parametros MQTT de tu servidor
//   5. Pilot 2 configura el Dock 3 con esos parametros MQTT
//   6. A partir de aqui, el Dock 3 se conecta AUTONOMAMENTE a tu broker
//
// DESPUES DE LA CONFIGURACION INICIAL:
//
//   - El Dock 3 se conecta solo a tu broker MQTT al encenderse
//   - Envia update_topo en sys/product/{dock_sn}/status
//   - Envia live_capacity en thing/product/{dock_sn}/state
//   - Envia OSD telemetria en thing/product/{drone_sn}/osd
//   - Acepta comandos en thing/product/{dock_sn}/services
//
// ALTERNATIVA SIN PILOT 2 (via FlightHub 2):
//
//   Si ya tienes el Dock configurado en FlightHub 2, puedes cambiar
//   el servidor MQTT apuntando a tu broker desde la configuracion
//   del Dock en FlightHub. El Dock aceptara la nueva conexion.
//
// =============================================================================

const cloudGateway = require("./cloud-gateway");

// Estado de docks registrados
const docks = new Map(); // dock_sn → { sn, aircraft_sn, liveCapacity, dockOsd, ... }

// =============================================================================
// Procesar topology del Dock
// =============================================================================

/**
 * Cuando un Dock 3 se conecta y envia update_topo, registramos el dock
 * y su aircraft (Matrice 4TD) asociado.
 */
function registerDock(gatewaySn, topoData) {
  const dockInfo = {
    sn: gatewaySn,
    type: topoData.type,
    sub_type: topoData.sub_type,
    version: topoData.version,
    online: true,
    connectedAt: new Date().toISOString(),
    aircraft_sn: null,
    liveCapacity: null,
  };

  // El sub_devices[0] es el Matrice 4TD
  if (topoData.sub_devices && topoData.sub_devices.length > 0) {
    dockInfo.aircraft_sn = topoData.sub_devices[0].sn;
    console.log(
      `[Dock Manager] Dock ${gatewaySn} registrado con aircraft: ${dockInfo.aircraft_sn}`
    );
  } else {
    console.log(
      `[Dock Manager] Dock ${gatewaySn} registrado (sin aircraft conectado)`
    );
  }

  docks.set(gatewaySn, dockInfo);
  return dockInfo;
}

/**
 * Cuando un Dock se desconecta (topo vacia).
 */
function unregisterDock(gatewaySn) {
  const dock = docks.get(gatewaySn);
  if (dock) {
    dock.online = false;
    dock.disconnectedAt = new Date().toISOString();
    console.log(`[Dock Manager] Dock ${gatewaySn} desconectado`);
  }
}

// =============================================================================
// Procesar live_capacity del Dock
// =============================================================================

/**
 * El Dock publica live_capacity en thing/product/{dock_sn}/state cuando
 * el estado cambia (drone conectado/desconectado, etc.)
 *
 * Estructura de live_capacity:
 * {
 *   "available_video_number": 4,
 *   "coexist_video_number_max": 2,
 *   "device_list": [
 *     {
 *       "sn": "1ZNBK7LC00AB",
 *       "available_video_number": 4,
 *       "coexist_video_number_max": 2,
 *       "camera_list": [
 *         {
 *           "camera_index": "52-0-0",
 *           "available_video_number": 1,
 *           "coexist_video_number_max": 1,
 *           "video_list": [
 *             {
 *               "video_index": "normal-0",
 *               "video_type": "normal",
 *               "switchable_video_types": ["wide", "zoom", "ir"]
 *             }
 *           ]
 *         },
 *         ...
 *       ]
 *     }
 *   ]
 * }
 */
function updateLiveCapacity(dockSn, liveCapacity) {
  const dock = docks.get(dockSn);
  if (dock) {
    dock.liveCapacity = liveCapacity;
    console.log(
      `[Dock Manager] live_capacity actualizada para dock ${dockSn}: ` +
        `${liveCapacity.available_video_number} streams disponibles, ` +
        `max ${liveCapacity.coexist_video_number_max} simultaneos`
    );

    // Log camaras disponibles
    if (liveCapacity.device_list) {
      liveCapacity.device_list.forEach((device) => {
        console.log(`[Dock Manager]   Aircraft ${device.sn}:`);
        if (device.camera_list) {
          device.camera_list.forEach((cam) => {
            const types = cam.video_list?.[0]?.switchable_video_types || [];
            console.log(
              `[Dock Manager]     Camera ${cam.camera_index}: tipos=[${types.join(", ")}]`
            );
          });
        }
      });
    }
  }
  return liveCapacity;
}

// =============================================================================
// Consultar estado
// =============================================================================

function getDocks() {
  return Object.fromEntries(docks);
}

function getDock(sn) {
  return docks.get(sn) || null;
}

/**
 * Obtiene el SN del aircraft asociado a un dock.
 * Util para construir el video_id.
 */
function getAircraftSn(dockSn) {
  const dock = docks.get(dockSn);
  return dock?.aircraft_sn || null;
}

/**
 * Devuelve las camaras disponibles de un dock (sacadas del live_capacity).
 */
function getAvailableCameras(dockSn) {
  const dock = docks.get(dockSn);
  if (!dock?.liveCapacity?.device_list) return [];

  const cameras = [];
  dock.liveCapacity.device_list.forEach((device) => {
    if (device.camera_list) {
      device.camera_list.forEach((cam) => {
        cameras.push({
          device_sn: device.sn,
          camera_index: cam.camera_index,
          video_list: cam.video_list,
        });
      });
    }
  });
  return cameras;
}

// =============================================================================
// Responder a requests del Dock
// =============================================================================

/**
 * El Dock puede enviar requests de configuracion.
 * Metodos conocidos:
 *   - "config" → El dock pide config al arrancar
 *   - "storage_config_get" → Config de almacenamiento S3/OSS
 *   - "airport_bind_status" → Estado de binding
 *   - "airport_organization_get" → Info de organizacion
 *   - "airport_organization_bind" → Binding del dock a la org
 */
function handleDockRequest(dockSn, method, data) {
  switch (method) {
    case "airport_bind_status":
      // El dock pregunta si esta bindeado a una organizacion
      return {
        result: 0,
        output: {
          is_device_bind_organization: true,
          organization_id: process.env.WORKSPACE_ID || "finca-galisancho-ws-001",
          organization_name: process.env.WORKSPACE_NAME || "Finca Galisancho",
        },
      };

    case "airport_organization_get":
      return {
        result: 0,
        output: {
          organization_id: process.env.WORKSPACE_ID || "finca-galisancho-ws-001",
          organization_name: process.env.WORKSPACE_NAME || "Finca Galisancho",
        },
      };

    case "airport_organization_bind":
      console.log(`[Dock Manager] Dock ${dockSn} binding a organizacion`);
      return { result: 0 };

    case "config":
      return {
        result: 0,
        output: {
          ntp_server_host: process.env.NTP_SERVER || "pool.ntp.org",
          app_id: process.env.DJI_APP_ID || "",
          app_key: process.env.DJI_APP_KEY || "",
          app_license: process.env.DJI_APP_LICENSE || "",
        },
      };

    default:
      console.log(`[Dock Manager] Request no manejado: ${method}`);
      return { result: 0 };
  }
}

module.exports = {
  registerDock,
  unregisterDock,
  updateLiveCapacity,
  handleDockRequest,
  getDocks,
  getDock,
  getAircraftSn,
  getAvailableCameras,
};
