// =============================================================================
// DJI Cloud API — HTTPS Login / Token Service para DJI Pilot 2
// Referencia: https://developer.dji.com/doc/cloud-api-tutorial/en/feature-set/pilot-feature-set/pilot-access-to-cloud.html
// =============================================================================
//
// FLUJO DE CONEXION DJI PILOT 2 → Tu Servidor:
//
// 1. El usuario abre DJI Pilot 2 > Cloud Service > Open Platforms
// 2. Introduce la URL de tu servidor: http://{tu_ip}:{port}/pilot-login
// 3. Pilot 2 carga esa URL en su WebView interno
// 4. Tu H5 page muestra un formulario de login
// 5. Al hacer login, tu servidor genera un token JWT
// 6. Tu H5 page llama a window.djiBridge.platformSetInformation(...) para configurar
//    el nombre de la plataforma, workspace, etc.
// 7. Tu H5 page llama a window.djiBridge.apiSetToken(token) para almacenar el token
// 8. Pilot 2 recibe el token y lo usa para autenticar las conexiones MQTT
//
// MQTT CONNECTION:
// Despues del login, tu H5 page debe enviar los parametros MQTT al Pilot 2 via JSBridge:
//   - window.djiBridge.platformLoadComponent(...)
//   - Esto carga el "cloud module" de Pilot 2 que se conecta a tu broker MQTT
//
// =============================================================================

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const router = express.Router();

// Almacen de tokens activos (en produccion usa Redis o DB)
const tokens = new Map();

// Configuracion
const TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 horas
const PLATFORM_NAME = process.env.PLATFORM_NAME || "Finca Galisancho";
const WORKSPACE_NAME = process.env.WORKSPACE_NAME || "DJI Matrice 4TD";
const WORKSPACE_ID = process.env.WORKSPACE_ID || "finca-galisancho-ws-001";

// =============================================================================
// 1. Pagina de Login H5 (WebView del DJI Pilot 2)
// =============================================================================

/**
 * GET /pilot-login
 * Sirve la pagina H5 de login que carga DJI Pilot 2 en su WebView.
 */
router.get("/pilot-login", (req, res) => {
  res.send(buildLoginPage());
});

// =============================================================================
// 2. API de Autenticacion
// =============================================================================

/**
 * POST /manage/api/v1/login
 * DJI Pilot 2 H5 page envia credenciales y recibe token + configuracion MQTT.
 *
 * Request:
 * {
 *   "username": "piloto1",
 *   "password": "secreto",
 *   "flag": 1
 * }
 *
 * Response:
 * {
 *   "code": 0,
 *   "message": "success",
 *   "data": {
 *     "access_token": "...",
 *     "expires_in": 86400,
 *     "user_id": "...",
 *     "username": "piloto1",
 *     "workspace_id": "finca-galisancho-ws-001",
 *     "mqtt": {
 *       "address": "mqtt://tu_ip:1883",
 *       "username": "dji_pilot",
 *       "password": "...",
 *       "client_id": "pilot-{sn}",
 *       "expire_time": 86400
 *     }
 *   }
 * }
 */
router.post("/manage/api/v1/login", (req, res) => {
  const { username, password } = req.body;

  // Validar credenciales
  const validUser = process.env.PILOT_USERNAME || "admin";
  const validPass = process.env.PILOT_PASSWORD || "admin123";

  if (username !== validUser || password !== validPass) {
    return res.json({
      code: 1,
      message: "Invalid credentials",
      data: null,
    });
  }

  // Generar token
  const token = crypto.randomBytes(32).toString("hex");
  const userId = crypto.randomUUID();
  const expiresIn = TOKEN_EXPIRY_MS / 1000;

  tokens.set(token, {
    userId,
    username,
    createdAt: Date.now(),
    expiresAt: Date.now() + TOKEN_EXPIRY_MS,
  });

  // Responder con token + config MQTT
  const mqttHost = process.env.MQTT_EXTERNAL_HOST || process.env.MQTT_HOST || "localhost";
  const mqttPort = process.env.MQTT_PORT || "1883";

  res.json({
    code: 0,
    message: "success",
    data: {
      access_token: token,
      expires_in: expiresIn,
      user_id: userId,
      username,
      workspace_id: WORKSPACE_ID,
      // Parametros MQTT para que Pilot 2 se conecte al broker
      mqtt: {
        address: `mqtt://${mqttHost}:${mqttPort}`,
        username: process.env.MQTT_USERNAME || "",
        password: process.env.MQTT_PASSWORD || "",
        client_id: `pilot-${username}-${Date.now()}`,
        expire_time: expiresIn,
      },
    },
  });

  console.log(`[Pilot Login] Usuario autenticado: ${username}`);
});

// =============================================================================
// 3. Token Refresh
// =============================================================================

/**
 * POST /manage/api/v1/token/refresh
 */
router.post("/manage/api/v1/token/refresh", (req, res) => {
  const oldToken = req.headers["x-auth-token"];
  const tokenData = oldToken ? tokens.get(oldToken) : null;

  if (!tokenData) {
    return res.json({ code: 1, message: "Invalid or expired token", data: null });
  }

  // Revocar token viejo y crear nuevo
  tokens.delete(oldToken);
  const newToken = crypto.randomBytes(32).toString("hex");
  const expiresIn = TOKEN_EXPIRY_MS / 1000;

  tokens.set(newToken, {
    ...tokenData,
    createdAt: Date.now(),
    expiresAt: Date.now() + TOKEN_EXPIRY_MS,
  });

  res.json({
    code: 0,
    message: "success",
    data: {
      access_token: newToken,
      expires_in: expiresIn,
    },
  });
});

// =============================================================================
// 4. Workspace & Platform Info
// =============================================================================

/**
 * GET /manage/api/v1/workspaces/current
 */
router.get("/manage/api/v1/workspaces/current", authMiddleware, (req, res) => {
  res.json({
    code: 0,
    message: "success",
    data: {
      workspace_id: WORKSPACE_ID,
      workspace_name: WORKSPACE_NAME,
      platform_name: PLATFORM_NAME,
      workspace_desc: "Plataforma de gestion de drones DJI Matrice 4TD + Dock 3",
    },
  });
});

/**
 * GET /manage/api/v1/users/current
 */
router.get("/manage/api/v1/users/current", authMiddleware, (req, res) => {
  res.json({
    code: 0,
    message: "success",
    data: {
      user_id: req.tokenData.userId,
      username: req.tokenData.username,
      workspace_id: WORKSPACE_ID,
    },
  });
});

// =============================================================================
// 5. Live Streaming REST endpoints (Web → Server → MQTT → Device)
// =============================================================================

/**
 * GET /manage/api/v1/live/capacity
 * Consulta la capacidad de live streaming de los devices conectados.
 */
router.get("/manage/api/v1/live/capacity", authMiddleware, (req, res) => {
  const cloudGateway = require("./cloud-gateway");
  const devices = cloudGateway.getDevices();
  const capacities = {};

  for (const [sn, device] of Object.entries(devices)) {
    const cap = cloudGateway.getLiveCapacity(sn);
    if (cap) {
      capacities[sn] = cap;
    }
  }

  res.json({
    code: 0,
    message: "success",
    data: capacities,
  });
});

/**
 * POST /manage/api/v1/live/streams/start
 *
 * Request:
 * {
 *   "gateway_sn": "1581F5FKD232800D4TK8",
 *   "device_sn": "1ZNBK7LC00AB",
 *   "camera": "thermal",
 *   "url": "rtmp://192.168.1.100:1935/live/drone-thermal",
 *   "url_type": 2,
 *   "quality": 0
 * }
 */
router.post("/manage/api/v1/live/streams/start", authMiddleware, async (req, res) => {
  try {
    const livestream = require("./livestream");
    const { gateway_sn, device_sn, camera, url, url_type, quality } = req.body;

    const rtmpUrl =
      url ||
      `rtmp://${process.env.SRS_HOST || "localhost"}:${process.env.SRS_RTMP_PORT || "1935"}/live/${device_sn}-${camera || "wide"}`;

    const result = await livestream.startLiveStream({
      gatewaySn: gateway_sn,
      deviceSn: device_sn,
      url: rtmpUrl,
      urlType: url_type || 2,
      camera: camera || "wide",
      quality: quality || 0,
    });

    res.json({ code: 0, message: "success", data: result });
  } catch (err) {
    console.error("[Pilot Login] Error starting stream:", err.message);
    res.json({ code: 1, message: err.message, data: null });
  }
});

/**
 * POST /manage/api/v1/live/streams/stop
 *
 * Request:
 * { "gateway_sn": "...", "video_id": "..." }
 */
router.post("/manage/api/v1/live/streams/stop", authMiddleware, async (req, res) => {
  try {
    const livestream = require("./livestream");
    const { gateway_sn, video_id } = req.body;
    const result = await livestream.stopLiveStream(gateway_sn, video_id);
    res.json({ code: 0, message: "success", data: result });
  } catch (err) {
    res.json({ code: 1, message: err.message, data: null });
  }
});

/**
 * POST /manage/api/v1/live/streams/update
 * Cambiar calidad del stream.
 */
router.post("/manage/api/v1/live/streams/update", authMiddleware, async (req, res) => {
  try {
    const livestream = require("./livestream");
    const { gateway_sn, video_id, quality } = req.body;
    const result = await livestream.setStreamQuality(gateway_sn, video_id, quality);
    res.json({ code: 0, message: "success", data: result });
  } catch (err) {
    res.json({ code: 1, message: err.message, data: null });
  }
});

/**
 * POST /manage/api/v1/live/streams/switch
 * Cambiar camara/lente sin detener stream.
 */
router.post("/manage/api/v1/live/streams/switch", authMiddleware, async (req, res) => {
  try {
    const livestream = require("./livestream");
    const { gateway_sn, video_id, new_video_id } = req.body;
    const result = await livestream.changeLens(gateway_sn, video_id, new_video_id);
    res.json({ code: 0, message: "success", data: result });
  } catch (err) {
    res.json({ code: 1, message: err.message, data: null });
  }
});

// =============================================================================
// Middleware de autenticacion
// =============================================================================

function authMiddleware(req, res, next) {
  const token = req.headers["x-auth-token"];
  if (!token) {
    return res.status(401).json({ code: 1, message: "Token required" });
  }

  const tokenData = tokens.get(token);
  if (!tokenData || Date.now() > tokenData.expiresAt) {
    tokens.delete(token);
    return res.status(401).json({ code: 1, message: "Token expired" });
  }

  req.tokenData = tokenData;
  next();
}

// =============================================================================
// H5 Login Page (se carga en el WebView de DJI Pilot 2)
// =============================================================================

function buildLoginPage() {
  const mqttHost = process.env.MQTT_EXTERNAL_HOST || process.env.MQTT_HOST || "localhost";
  const mqttPort = process.env.MQTT_PORT || "1883";
  const appId = process.env.DJI_APP_ID || "";
  const appKey = process.env.DJI_APP_KEY || "";
  const appLicense = process.env.DJI_APP_LICENSE || "";

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Finca Galisancho - DJI Cloud Login</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #1a1a2e; color: #eee;
      display: flex; justify-content: center; align-items: center;
      min-height: 100vh;
    }
    .login-card {
      background: #16213e; border-radius: 12px; padding: 40px;
      width: 90%; max-width: 400px; box-shadow: 0 8px 32px rgba(0,0,0,0.3);
    }
    h1 { font-size: 20px; margin-bottom: 8px; color: #00d4ff; }
    .subtitle { font-size: 13px; color: #888; margin-bottom: 24px; }
    .field { margin-bottom: 16px; }
    label { display: block; font-size: 13px; color: #aaa; margin-bottom: 4px; }
    input {
      width: 100%; padding: 12px; border: 1px solid #333; border-radius: 8px;
      background: #0f3460; color: #eee; font-size: 15px; outline: none;
    }
    input:focus { border-color: #00d4ff; }
    button {
      width: 100%; padding: 14px; border: none; border-radius: 8px;
      background: #00d4ff; color: #1a1a2e; font-size: 16px; font-weight: 600;
      cursor: pointer; margin-top: 8px;
    }
    button:hover { background: #00b8d9; }
    button:disabled { background: #555; cursor: not-allowed; }
    .status { margin-top: 16px; font-size: 13px; text-align: center; min-height: 20px; }
    .status.ok { color: #4caf50; }
    .status.error { color: #f44336; }
    .status.info { color: #ff9800; }
  </style>
</head>
<body>
  <div class="login-card">
    <h1>${PLATFORM_NAME}</h1>
    <div class="subtitle">DJI Cloud API - ${WORKSPACE_NAME}</div>

    <div class="field">
      <label>Usuario</label>
      <input id="username" type="text" placeholder="Introduce tu usuario">
    </div>
    <div class="field">
      <label>Contrasena</label>
      <input id="password" type="password" placeholder="Introduce tu contrasena">
    </div>
    <button id="loginBtn" onclick="doLogin()">Conectar</button>
    <div id="status" class="status"></div>
  </div>

  <script>
    // =========================================================================
    // FLUJO COMPLETO DE LOGIN DJI PILOT 2
    // =========================================================================
    //
    // 1. Verificar licencia DJI
    // 2. Login HTTP → obtener token + MQTT config
    // 3. Configurar workspace en Pilot 2 via JSBridge
    // 4. Almacenar token en Pilot 2 via JSBridge
    // 5. Cargar cloud module (conexion MQTT)
    //
    // JSBridge disponible: window.djiBridge (solo dentro de DJI Pilot 2 WebView)
    // =========================================================================

    const API_BASE = window.location.origin;
    const isDJIPilot = typeof window.djiBridge !== 'undefined';

    function setStatus(msg, type) {
      const el = document.getElementById('status');
      el.textContent = msg;
      el.className = 'status ' + type;
    }

    async function doLogin() {
      const username = document.getElementById('username').value.trim();
      const password = document.getElementById('password').value.trim();
      if (!username || !password) {
        setStatus('Introduce usuario y contrasena', 'error');
        return;
      }

      const btn = document.getElementById('loginBtn');
      btn.disabled = true;
      setStatus('Conectando...', 'info');

      try {
        // === PASO 1: Verificar licencia DJI (solo dentro de Pilot 2) ===
        if (isDJIPilot) {
          setStatus('Verificando licencia DJI...', 'info');
          const appId = '${appId}';
          const appKey = '${appKey}';
          const appLicense = '${appLicense}';

          if (appId && appKey && appLicense) {
            const licenseResult = window.djiBridge.platformVerifyLicense(
              appId, appKey, appLicense
            );
            console.log('License verification:', licenseResult);
          }
        }

        // === PASO 2: Login HTTP ===
        setStatus('Autenticando...', 'info');
        const resp = await fetch(API_BASE + '/manage/api/v1/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, flag: 1 })
        });
        const result = await resp.json();

        if (result.code !== 0) {
          setStatus('Error: ' + result.message, 'error');
          btn.disabled = false;
          return;
        }

        const { access_token, workspace_id, mqtt } = result.data;

        // === PASO 3: Configurar workspace en Pilot 2 ===
        if (isDJIPilot) {
          setStatus('Configurando workspace...', 'info');

          // Establecer ID del workspace
          window.djiBridge.platformSetWorkspaceId(workspace_id);

          // Establecer informacion de la plataforma
          window.djiBridge.platformSetInformation(
            '${PLATFORM_NAME}',
            '${WORKSPACE_NAME}',
            'Plataforma de gestion de drones'
          );

          // === PASO 4: Almacenar token en Pilot 2 ===
          window.djiBridge.apiSetToken(access_token);

          // === PASO 5: Cargar Cloud Module (inicia conexion MQTT) ===
          setStatus('Conectando al broker MQTT...', 'info');

          // platformLoadComponent carga el modulo cloud con los parametros MQTT
          const mqttParams = JSON.stringify({
            host: mqtt.address,
            username: mqtt.username,
            password: mqtt.password,
            clientId: mqtt.client_id,
          });

          window.djiBridge.platformLoadComponent('cloud', mqttParams);

          setStatus('Conectado a ${PLATFORM_NAME}', 'ok');
        } else {
          // Fuera de Pilot 2 (debug en navegador normal)
          setStatus('Login OK. Token: ' + access_token.substring(0, 16) + '...', 'ok');
          console.log('Login response:', result.data);
          console.log('MQTT config:', mqtt);
        }
      } catch (err) {
        setStatus('Error de conexion: ' + err.message, 'error');
        console.error('Login error:', err);
      }

      btn.disabled = false;
    }

    // Auto-check token al cargar
    (async function() {
      if (isDJIPilot) {
        const existingToken = window.djiBridge.apiGetToken();
        if (existingToken) {
          setStatus('Token existente encontrado, verificando...', 'info');
          try {
            const resp = await fetch(API_BASE + '/manage/api/v1/users/current', {
              headers: { 'x-auth-token': existingToken }
            });
            const result = await resp.json();
            if (result.code === 0) {
              setStatus('Sesion activa: ' + result.data.username, 'ok');
              return;
            }
          } catch (e) {}
          setStatus('Token expirado, inicia sesion de nuevo', 'info');
        }
      }
    })();
  </script>
</body>
</html>`;
}

// Exportar router y helpers
module.exports = {
  router,
  tokens,
  authMiddleware,
};
