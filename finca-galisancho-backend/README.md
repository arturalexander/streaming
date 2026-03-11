# Finca Galisancho - DJI Matrice 4TD Backend

Backend para gestionar la telemetria, video stream y datos del DJI Matrice 4TD con Dock 2, conectado a traves de FlightHub Sync.

## Arquitectura

```
DJI Matrice 4TD + Dock 2
        |
   FlightHub Sync
    /        \
  MQTT       RTMP
   |          |
 mqtt.js   rtmp.js     ← Este servidor
   |          |
Firebase   HLS stream   ← Destinos
   |          |
  API      Frontend      ← Consumidores
```

## Requisitos previos

- Node.js >= 18
- Cuenta de Firebase con Firestore y Realtime Database habilitados
- FFmpeg instalado (para transcodificar RTMP a HLS)
- DJI FlightHub 2 con licencia Sync activa
- Broker MQTT accesible (puede ser el de FlightHub o uno propio como EMQX/Mosquitto)

## Instalacion local

```bash
# 1. Clonar e instalar dependencias
cd finca-galisancho-backend
npm install

# 2. Configurar variables de entorno
cp .env.example .env
# Editar .env con tus valores reales

# 3. Colocar credenciales de Firebase
# Descargar desde: Firebase Console > Project Settings > Service Accounts > Generate new private key
# Guardar como: firebase-service-account.json en la raiz del proyecto

# 4. Iniciar
npm start
```

## Despliegue en Railway

### 1. Crear proyecto en Railway

1. Ve a [railway.app](https://railway.app) y crea un nuevo proyecto
2. Conecta tu repositorio de GitHub o sube el codigo directamente
3. Railway detectara automaticamente que es un proyecto Node.js

### 2. Variables de entorno en Railway

En el dashboard de Railway, ve a **Variables** y agrega:

```
PORT=3000
MQTT_BROKER_URL=mqtt://tu-broker.com
MQTT_PORT=1883
MQTT_USERNAME=tu_usuario
MQTT_PASSWORD=tu_password
MQTT_CLIENT_ID=finca-galisancho-railway
FIREBASE_DATABASE_URL=https://tu-proyecto.firebaseio.com
FIREBASE_PROJECT_ID=tu-proyecto
RTMP_PORT=1935
RTMP_HTTP_PORT=8000
RTMP_STREAM_KEY=dron-matrice4td
TELEMETRY_SAVE_INTERVAL_MS=2000
```

### 3. Credenciales de Firebase en Railway

En lugar de subir el archivo JSON, usa la variable de entorno:
- Copia el contenido del JSON de credenciales
- Agregalo como variable `FIREBASE_CREDENTIALS_JSON` en Railway
- (Nota: necesitaras modificar `firebase.js` para leer de variable de entorno en produccion)

### 4. Puertos en Railway

Railway asigna el puerto HTTP automaticamente via `PORT`. Para RTMP necesitas un servicio TCP adicional:
- En Settings > Networking, agrega un puerto TCP publico para 1935 (RTMP)
- Y otro para 8000 (HLS/HTTP)

## Configurar FlightHub Sync

### MQTT (Telemetria)

1. En FlightHub 2, ve a **Sync** > **MQTT Configuration**
2. Configura:
   - Broker URL: `mqtt://TU_SERVIDOR_RAILWAY:1883`
   - Username/Password: los que configuraste en tu broker
   - Topics: dejalo por defecto (DJI usa `thing/product/{sn}/...`)

### RTMP (Video)

1. En FlightHub 2, ve a **Sync** > **Livestream Configuration**
2. Configura la URL RTMP: `rtmp://TU_SERVIDOR_RAILWAY:1935/live/dron-matrice4td`

## Endpoints de la API

| Metodo | Ruta | Descripcion |
|--------|------|-------------|
| GET | `/api/health` | Estado general del sistema |
| GET | `/api/telemetry/latest` | Ultima telemetria del dron |
| GET | `/api/telemetry/history` | Historico de telemetria |
| GET | `/api/dock/status` | Estado del Dock 2 |
| GET | `/api/flights` | Historico de vuelos |
| GET | `/api/flights/current` | Vuelo en curso |
| GET | `/api/stream/status` | Estado del stream de video |
| GET | `/api/mqtt/status` | Estado de la conexion MQTT |

### Parametros de consulta

- `/api/telemetry/history?limit=100&startDate=2025-01-01&endDate=2025-12-31`
- `/api/flights?limit=50`

## Datos de telemetria disponibles

El Matrice 4TD + Dock 2 envia:

**Dron:**
- GPS (lat, lng, altitud)
- Velocidad horizontal/vertical
- Orientacion (pitch, roll, yaw)
- Bateria (%, voltaje, temperatura)
- Modo de vuelo
- Estado GPS (satelites, fix)
- Distancia al home
- Gimbal (dual: termico + visual)
- Viento
- Almacenamiento

**Dock 2:**
- Estado de la tapa
- Estado de carga
- Dron en dock (si/no)
- Bateria del dron en dock
- Clima (lluvia, viento, temperatura, humedad)
- Estado de red (4G/ethernet)
- Almacenamiento

## Video Stream

El frontend puede consumir el video HLS en:
```
http://TU_SERVIDOR:8000/live/dron-matrice4td/index.m3u8
```

Usar con cualquier reproductor HLS (hls.js, Video.js, etc.)

## Notas importantes

- **Latencia RTMP**: ~6-12 segundos. DJI aun no soporta WebRTC/SRT
- **Throttle telemetria**: por defecto guarda en Firestore cada 2 segundos para evitar costos excesivos
- **Deteccion de vuelos**: el sistema detecta automaticamente inicio/fin de vuelo y guarda el registro completo con la ruta
- **FFmpeg requerido**: para la conversion RTMP → HLS necesitas FFmpeg instalado en el servidor
