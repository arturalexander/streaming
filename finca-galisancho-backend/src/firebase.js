const admin = require("firebase-admin");
const path = require("path");

// --- Inicializar Firebase Admin SDK ---
const credentialsPath = path.resolve(
  process.env.FIREBASE_CREDENTIALS_PATH || "./firebase-service-account.json"
);

let serviceAccount;
try {
  serviceAccount = require(credentialsPath);
} catch (err) {
  console.error(
    `[Firebase] No se encontro el archivo de credenciales en: ${credentialsPath}`
  );
  console.error(
    "[Firebase] Descarga el JSON desde Firebase Console > Project Settings > Service Accounts"
  );
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: process.env.FIREBASE_DATABASE_URL,
});

const db = admin.firestore();
const rtdb = admin.database();

// --- Referencia al estado en tiempo real ---
const droneStateRef = rtdb.ref("drone/state");
const dockStateRef = rtdb.ref("dock/state");

// --- Guardar telemetria en Firestore (historico) ---
async function saveTelemetryToFirestore(data) {
  try {
    const docRef = await db.collection("telemetry").add({
      ...data,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    });
    return docRef.id;
  } catch (err) {
    console.error("[Firebase] Error guardando telemetria en Firestore:", err.message);
    throw err;
  }
}

// --- Guardar vuelo completo ---
async function saveFlightRecord(flightData) {
  try {
    const docRef = await db.collection("flights").add({
      ...flightData,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log(`[Firebase] Vuelo registrado: ${docRef.id}`);
    return docRef.id;
  } catch (err) {
    console.error("[Firebase] Error guardando vuelo:", err.message);
    throw err;
  }
}

// --- Actualizar estado en tiempo real (Realtime DB) ---
async function updateDroneState(state) {
  try {
    await droneStateRef.set({
      ...state,
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.error("[Firebase] Error actualizando estado del dron:", err.message);
  }
}

async function updateDockState(state) {
  try {
    await dockStateRef.set({
      ...state,
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.error("[Firebase] Error actualizando estado del dock:", err.message);
  }
}

// --- Obtener ultimo estado ---
async function getLatestDroneState() {
  const snapshot = await droneStateRef.once("value");
  return snapshot.val();
}

async function getLatestDockState() {
  const snapshot = await dockStateRef.once("value");
  return snapshot.val();
}

// --- Obtener historico de telemetria ---
async function getTelemetryHistory({ limit = 100, startDate, endDate } = {}) {
  let query = db.collection("telemetry").orderBy("timestamp", "desc");

  if (startDate) {
    query = query.where("timestamp", ">=", new Date(startDate));
  }
  if (endDate) {
    query = query.where("timestamp", "<=", new Date(endDate));
  }

  query = query.limit(limit);

  const snapshot = await query.get();
  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
    timestamp: doc.data().timestamp?.toDate?.()?.toISOString() || null,
  }));
}

// --- Obtener historico de vuelos ---
async function getFlightHistory({ limit = 50 } = {}) {
  const snapshot = await db
    .collection("flights")
    .orderBy("createdAt", "desc")
    .limit(limit)
    .get();

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
    createdAt: doc.data().createdAt?.toDate?.()?.toISOString() || null,
  }));
}

module.exports = {
  admin,
  db,
  rtdb,
  saveTelemetryToFirestore,
  saveFlightRecord,
  updateDroneState,
  updateDockState,
  getLatestDroneState,
  getLatestDockState,
  getTelemetryHistory,
  getFlightHistory,
};
