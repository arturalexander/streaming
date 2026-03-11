const NodeMediaServer = require("node-media-server");

let nms = null;
let activeStreams = new Map();

// --- Configuracion del servidor RTMP ---
function getConfig() {
  return {
    rtmp: {
      port: parseInt(process.env.RTMP_PORT || "1935", 10),
      chunk_size: 60000,
      gop_cache: true,
      ping: 30,
      ping_timeout: 60,
    },
    http: {
      port: parseInt(process.env.RTMP_HTTP_PORT || "8000", 10),
      allow_origin: "*",
      mediaroot: "./media",
    },
    // Nota: trans (HLS via FFmpeg) deshabilitado por bug en node-media-server v2.7.4
    // El frontend puede consumir el stream via HTTP-FLV o WebSocket-FLV
    // que node-media-server sirve nativamente sin FFmpeg
    // URL FLV: http://TU_SERVIDOR:8000/live/STREAM_KEY.flv
    // URL WS-FLV: ws://TU_SERVIDOR:8000/live/STREAM_KEY.flv
  };
}

// --- Iniciar servidor RTMP ---
function start() {
  const config = getConfig();
  nms = new NodeMediaServer(config);

  // Eventos del stream
  nms.on("preConnect", (id, args) => {
    console.log(`[RTMP] Cliente conectando: ${id}`, args);
  });

  nms.on("postConnect", (id, args) => {
    console.log(`[RTMP] Cliente conectado: ${id}`);
  });

  nms.on("doneConnect", (id, args) => {
    console.log(`[RTMP] Cliente desconectado: ${id}`);
    activeStreams.delete(id);
  });

  nms.on("prePublish", (id, StreamPath, args) => {
    console.log(`[RTMP] Stream iniciando: ${StreamPath} (${id})`);

    // Validar stream key si esta configurada
    const expectedKey = process.env.RTMP_STREAM_KEY;
    if (expectedKey) {
      const streamKey = StreamPath.split("/").pop();
      if (streamKey !== expectedKey) {
        console.warn(`[RTMP] Stream key invalida: ${streamKey}. Rechazando.`);
        const session = nms.getSession(id);
        if (session) session.reject();
        return;
      }
    }
  });

  nms.on("postPublish", (id, StreamPath, args) => {
    console.log(`[RTMP] Stream activo: ${StreamPath}`);
    activeStreams.set(id, {
      path: StreamPath,
      startedAt: new Date().toISOString(),
    });
  });

  nms.on("donePublish", (id, StreamPath, args) => {
    console.log(`[RTMP] Stream finalizado: ${StreamPath}`);
    activeStreams.delete(id);
  });

  nms.run();

  const rtmpPort = config.rtmp.port;
  const httpPort = config.http.port;
  console.log(`[RTMP] Servidor RTMP escuchando en puerto ${rtmpPort}`);
  console.log(`[RTMP] Servidor HTTP/HLS escuchando en puerto ${httpPort}`);
  console.log(`[RTMP] URL para FlightHub Sync: rtmp://TU_SERVIDOR:${rtmpPort}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}`);
  console.log(`[RTMP] URL HTTP-FLV para frontend: http://TU_SERVIDOR:${httpPort}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}.flv`);
  console.log(`[RTMP] URL WS-FLV para frontend: ws://TU_SERVIDOR:${httpPort}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}.flv`);
}

// --- Detener servidor ---
function stop() {
  if (nms) {
    nms.stop();
    console.log("[RTMP] Servidor detenido");
  }
}

// --- Estado del stream ---
function getStreamStatus() {
  const streams = Array.from(activeStreams.values());
  return {
    active: streams.length > 0,
    count: streams.length,
    streams,
    urls: {
      rtmpInput: `rtmp://TU_SERVIDOR:${process.env.RTMP_PORT || 1935}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}`,
      httpFlv: `http://TU_SERVIDOR:${process.env.RTMP_HTTP_PORT || 8000}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}.flv`,
      wsFlv: `ws://TU_SERVIDOR:${process.env.RTMP_HTTP_PORT || 8000}/live/${process.env.RTMP_STREAM_KEY || "dron-matrice4td"}.flv`,
    },
  };
}

module.exports = {
  start,
  stop,
  getStreamStatus,
};
