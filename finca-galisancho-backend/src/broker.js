const aedes = require("aedes")();
const { createServer } = require("net");

let server = null;

// --- Broker MQTT embebido (Aedes) ---
// DJI Pilot 2 / Dock 3 se conectan aqui directamente.
// Alternativa: usar EMQX via docker-compose (ver docker-compose.yml)
function start() {
  const port = parseInt(process.env.MQTT_PORT || "1883", 10);
  server = createServer(aedes.handle);

  // Eventos del broker
  aedes.on("client", (client) => {
    console.log(`[Broker] Cliente conectado: ${client.id}`);
  });

  aedes.on("clientDisconnect", (client) => {
    console.log(`[Broker] Cliente desconectado: ${client.id}`);
  });

  aedes.on("publish", (packet, client) => {
    if (client) {
      // Solo loguear topics DJI (evitar ruido de $SYS)
      if (
        packet.topic.startsWith("thing/") ||
        packet.topic.startsWith("sys/")
      ) {
        console.log(
          `[Broker] ${client.id} → ${packet.topic} (${packet.payload.length} bytes)`
        );
      }
    }
  });

  // Autenticacion
  const brokerUser = process.env.MQTT_BROKER_USERNAME;
  const brokerPass = process.env.MQTT_BROKER_PASSWORD;

  if (brokerUser && brokerPass) {
    aedes.authenticate = (client, username, password, callback) => {
      const passwordStr = password ? password.toString() : "";
      const authorized =
        username === brokerUser && passwordStr === brokerPass;

      if (authorized) {
        callback(null, true);
      } else {
        console.warn(`[Broker] Autenticacion fallida para: ${username}`);
        const error = new Error("Credenciales invalidas");
        error.returnCode = 4;
        callback(error, false);
      }
    };
    console.log("[Broker] Autenticacion habilitada");
  } else {
    console.log("[Broker] Autenticacion deshabilitada (acceso abierto)");
  }

  // Autorizar publicacion — permitir todos los topics DJI
  aedes.authorizePublish = (client, packet, callback) => {
    callback(null);
  };

  // Autorizar suscripcion
  aedes.authorizeSubscribe = (client, sub, callback) => {
    callback(null, sub);
  };

  server.listen(port, () => {
    console.log(`[Broker] MQTT broker escuchando en puerto ${port}`);
    console.log(
      `[Broker] DJI Pilot 2 / Dock 3 deben apuntar a: mqtt://TU_IP:${port}`
    );
  });
}

function stop() {
  if (server) {
    server.close();
    aedes.close();
    console.log("[Broker] Detenido");
  }
}

module.exports = { start, stop };
