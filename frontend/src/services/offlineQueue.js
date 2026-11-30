import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { randomUUID } from 'expo-crypto';
import api from './api';
import { UPLOAD_TIMEOUT_MS } from './apiConfig';

const STORAGE_KEY = 'offlineReports';
const PHOTO_DIR = `${FileSystem.documentDirectory}pending-reports/`;

let syncing = false;
let session = 0; // cambia al limpiar la cola (logout): aborta syncs en curso
let writeChain = Promise.resolve();
const listeners = new Set();

const emit = () => { listeners.forEach((listener) => listener()); };

export const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isSyncing = () => syncing;

const readQueue = async () => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

// Serializa cualquier read-modify-write de la cola mediante una cadena de promesas:
// un `enqueue` concurrente con el fin de un sync no se pierde ni pisa escrituras.
const mutateQueue = (mutator) => {
  const op = async () => {
    const fresh = await readQueue();
    const next = await mutator(fresh);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    emit();
    return next;
  };
  const run = writeChain.then(op, op);
  writeChain = run.then(() => undefined, () => undefined);
  return run;
};

const persistPhoto = async (localId, uri) => {
  if (!uri) return null;
  const info = await FileSystem.getInfoAsync(PHOTO_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(PHOTO_DIR, { intermediates: true });
  }
  const destination = `${PHOTO_DIR}${localId}.jpg`;
  await FileSystem.copyAsync({ from: uri, to: destination });
  return destination;
};

const removePhoto = async (uri) => {
  if (!uri) return;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // La foto ya no existe: nada que limpiar.
  }
};

const removeFromQueue = async (localId) => {
  let removed = null;
  await mutateQueue((queue) => {
    removed = queue.find((q) => q.localId === localId) ?? null;
    return queue.filter((q) => q.localId !== localId);
  });
  if (removed) await removePhoto(removed.photoUri);
};

const markFailed = (localId, reason) => mutateQueue((queue) => queue.map((q) => (
  q.localId === localId ? { ...q, failed: true, failedReason: reason } : q
)));

// Solo lo de quien tiene la sesión (y lo sin dueño de versiones anteriores): la cola puede guardar
// reportes de otra cuenta cuya sesión venció, que no se muestran ni se envían con esta.
const ownQueue = async () => {
  const [queue, userId] = await Promise.all([readQueue(), currentUserId()]);
  return queue.filter((q) => !q.ownerId || q.ownerId === userId);
};

export const getPending = () => ownQueue();

export const getPendingCount = async () => (await ownQueue()).filter((q) => !q.failed).length;

export const removeItem = (localId) => removeFromQueue(localId);

export const clearQueue = async () => {
  session += 1;
  let items = [];
  await mutateQueue((queue) => { items = queue; return []; });
  await Promise.all(items.map((q) => removePhoto(q.photoUri)));
};

// Usuario dueño de la sesión actual (null sin sesión).
const currentUserId = async () => {
  try {
    return (await AsyncStorage.getItem('userId')) || null;
  } catch {
    return null;
  }
};

// Al iniciar sesión, los reportes sin dueño (versiones anteriores) pasan a ser de quien entra. Los de
// otra cuenta cuya sesión venció (401) se conservan sin mostrarse ni enviarse: se publican cuando
// su dueño vuelva a entrar. Cerrar sesión (clearQueue) sí los borra.
export const claimQueue = async (userId) => {
  const owner = String(userId);
  await mutateQueue((queue) => queue.map((q) => (q.ownerId ? q : { ...q, ownerId: owner })));
};

// Dueño de la sesión actual, para capturarlo antes de una operación que puede cerrar la sesión (401).
export const getCurrentOwnerId = () => currentUserId();

// `ownerId` opcional: quien llama lo pasa si lo capturó antes de que la sesión se cerrara (un 401
// borra el userId guardado); si no, se usa el de la sesión actual.
export const enqueue = async ({ description, latitude, longitude, categoryId, photoUri, clientUuid, ownerId: givenOwner }) => {
  const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const uuid = clientUuid || randomUUID();
  const storedPhotoUri = await persistPhoto(localId, photoUri);
  const ownerId = givenOwner ?? await currentUserId();

  await mutateQueue((queue) => [...queue, {
    localId,
    ownerId,
    clientUuid: uuid,
    description,
    latitude,
    longitude,
    categoryId,
    photoUri: storedPhotoUri,
    createdAt: new Date().toISOString(),
  }]);

  return localId;
};

export const syncPending = async () => {
  if (syncing) return { synced: 0, remaining: await getPendingCount() };

  syncing = true;
  emit();
  const mySession = session;
  let synced = 0;
  const initial = await readQueue();
  const userId = await currentUserId();

  try {
    for (const item of initial) {
      // Logout (clearQueue) durante el sync: se aborta para no enviar con otra sesión.
      if (session !== mySession) break;
      if (item.failed) continue;
      // Solo se envía con la cuenta de quien lo creó: los de otro usuario se conservan (sin enviarse)
      // hasta que su dueño vuelva a entrar, o se borran al cerrar sesión (clearQueue).
      if (item.ownerId && item.ownerId !== userId) continue;

      // El ítem pudo haberse quitado mientras se iteraba el snapshot inicial.
      const stillQueued = (await readQueue()).some((q) => q.localId === item.localId && !q.failed);
      if (!stillQueued) continue;

      try {
        const form = new FormData();
        form.append('description', item.description);
        form.append('latitude', String(item.latitude));
        form.append('longitude', String(item.longitude));
        form.append('category_id', String(item.categoryId));
        if (item.clientUuid) {
          form.append('client_uuid', item.clientUuid);
        }
        if (item.photoUri) {
          form.append('photo', { uri: item.photoUri, type: 'image/jpeg', name: 'reporte.jpg' });
        }

        await api.post('/reports', form, {
          headers: { 'Content-Type': 'multipart/form-data' },
          timeout: UPLOAD_TIMEOUT_MS,
        });

        await removeFromQueue(item.localId);
        synced += 1;
      } catch (error) {
        if (session !== mySession) break;

        const status = error.response?.status;

        // Sin sesión válida no tiene sentido seguir intentando: se reintenta tras iniciar sesión.
        if (status === 401) break;

        // Red caída (sin respuesta), 429 o 5xx afectan a todos los ítems: se corta y se reintenta luego.
        if (!error.response || status === 429 || status >= 500) break;

        // Solo los errores de datos (400/413/422) son permanentes: reintentar no los resuelve.
        // 403/404/408/429 y los 5xx pueden ser transitorios: se reintentan.
        if (status === 400 || status === 413 || status === 422) {
          await markFailed(item.localId, error.response?.data?.message || `Error ${status}`);
        }

        // El resto (red/403/404/408/429/5xx) se deja en la cola para reintentar más tarde.
      }
    }
  } finally {
    syncing = false;
    emit();
  }

  // Solo los de la sesión actual: los de otra cuenta no se envían con esta, así que no son "pendientes" aquí.
  return { synced, remaining: await getPendingCount() };
};
