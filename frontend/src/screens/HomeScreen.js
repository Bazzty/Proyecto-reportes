import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Modal, FlatList, AppState, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../services/api';
import { clearSession } from '../services/session';
import LeafletMap from '../components/LeafletMap';
import useOfflineSync from '../hooks/useOfflineSync';
import useNotifications from '../hooks/useNotifications';
import useCategories from '../hooks/useCategories';
import { subscribe as subscribeQueue, getPendingCount, isSyncing } from '../services/offlineQueue';
import confirmAction from '../utils/confirmAction';
import { isValidated } from '../constants/reports';
import { syncStatusNotifications, markAllRead } from '../services/notifications';

// Tiempo máximo por petición del polling: una petición colgada no debe bloquear los refrescos.
const POLL_TIMEOUT_MS = 10000;
const POLL_INTERVAL_MS = 5000;
// Aunque la huella no cambie, los listados se vuelven a bajar completos cada minuto (red de seguridad).
const FULL_REFRESH_MS = 60000;

// El endpoint /reports/heatmap devuelve un punto por reporte (con su zona).
// Para el heat "por zona" agrupamos los reportes con zona en su centroide; los
// que no caen en ninguna zona se muestran individuales (no hay centroide representativo).
const groupHeatByZone = (points) => {
  const zones = new Map();
  const unzoned = [];

  points.forEach((p) => {
    const latitude = parseFloat(p.latitude);
    const longitude = parseFloat(p.longitude);

    if (p.zone?.id != null) {
      const group = zones.get(p.zone.id) ?? { name: p.zone.name, lat: 0, lng: 0, count: 0 };
      group.lat += latitude;
      group.lng += longitude;
      group.count += 1;
      zones.set(p.zone.id, group);
    } else {
      unzoned.push({ latitude, longitude, weight: 1, zoneName: 'Sin zona', count: 1 });
    }
  });

  const zoned = Array.from(zones.values()).map((g) => ({
    latitude: g.lat / g.count,
    longitude: g.lng / g.count,
    weight: g.count,
    zoneName: g.name,
    count: g.count,
  }));

  return [...zoned, ...unzoned];
};


export default function HomeScreen({ navigation, route }) {
  const isGuest = route.params?.guest === true;

  const leafletRef = useRef(null);
  // Recarga manual: apunta a la consulta del polling activo (null mientras está pausado).
  const refreshRef = useRef(null);
  const [refreshing, setRefreshing] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [appState, setAppState] = useState(() => {
    // Al montar, "unknown"/null se trata como activo: solo pausamos si sabemos
    // que la app está en segundo plano/inactiva.
    const current = AppState.currentState;
    return current === 'background' || current === 'inactive' ? current : 'active';
  });
  const [userLocation, setUserLocation]   = useState(null);
  const [userName, setUserName]           = useState('');
  // Alto que ocupan la tarjeta de saludo y los controles sobre el mapa (para que los popups no queden debajo).
  const [overlayBottom, setOverlayBottom] = useState(0);
  const [isAdmin, setIsAdmin]             = useState(false);
  const [reports, setReports]             = useState([]);
  const [myReports, setMyReports]         = useState([]);
  const [activeFilters, setActiveFilters] = useState([]); // ids de categoría; vacío = "Todos"
  const categories = useCategories();
  const [zoneHeatPoints, setZoneHeatPoints] = useState([]);
  const [heatMode, setHeatMode]         = useState('zona');
  const [mapView, setMapView]           = useState('ambos');
  const [offline, setOffline]           = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing]           = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);

  const { isConnected } = useOfflineSync();
  const { notifications, unreadCount } = useNotifications();

  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription?.remove?.();
  }, []);

  useEffect(() => {
    AsyncStorage.multiGet(['userName', 'isAdmin', 'heatMode', 'mapView']).then(([[, name], [, admin], [, mode], [, view]]) => {
      if (name) setUserName(name);
      setIsAdmin(admin === '1');
      if (mode === 'foco' || mode === 'zona') setHeatMode(mode);
      if (view === 'marcadores' || view === 'calor' || view === 'ambos') setMapView(view);
    });
  }, []);

  const changeHeatMode = (mode) => {
    setHeatMode(mode);
    AsyncStorage.setItem('heatMode', mode).catch(() => {});
  };

  const changeMapView = (view) => {
    setMapView(view);
    AsyncStorage.setItem('mapView', view).catch(() => {});
  };

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!active) return;
      setPendingCount(await getPendingCount());
      setSyncing(isSyncing());
    };
    refresh();
    const unsubscribe = subscribeQueue(refresh);
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    (async () => {
      // Centrar el mapa en el usuario es opcional: sin permiso, sin GPS o sin señal (interiores, el
      // simulador sin ubicación) el mapa se queda en su vista por defecto en vez de lanzar un error.
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return;
        const loc = await Location.getCurrentPositionAsync({});
        setUserLocation(loc.coords);
        leafletRef.current?.centerOn(loc.coords.latitude, loc.coords.longitude, 14);
      } catch (error) {
        console.warn('No se pudo obtener la ubicación para centrar el mapa:', error?.message ?? error);
      }
    })();
  }, []);

  // Optimistic UI: nuevo reporte desde NewReportScreen
  useEffect(() => {
    const newReport = route.params?.newReport;
    if (!newReport) return;
    setReports(prev =>
      prev.some(r => r.id === newReport.id) ? prev : [newReport, ...prev]
    );
    setMyReports(prev =>
      prev.some(r => r.id === newReport.id) ? prev : [newReport, ...prev]
    );
    navigation.setParams({ newReport: undefined });
  }, [route.params?.newReport]);

  useEffect(() => {
    const focus = route.params?.focusReport;
    if (!focus) return;
    const latitude = parseFloat(focus.latitude);
    const longitude = parseFloat(focus.longitude);
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      setActiveFilters([]);
      leafletRef.current?.centerOn(latitude, longitude, 16);
    }
    navigation.setParams({ focusReport: undefined });
  }, [route.params?.focusReport]);

  const shouldPoll = isFocused && appState === 'active';

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, [])
  );

  // Polling cada 5s mientras la pantalla está enfocada y la app en primer plano.
  // Cada ejecución del efecto tiene su propio AbortController y guard de "en vuelo":
  // al pausar/desmontar/cambiar isGuest se cancelan las peticiones y se descartan sus
  // respuestas; el timeout evita que una petición colgada bloquee el polling.
  useEffect(() => {
    if (!shouldPoll) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const opts = { signal, timeout: POLL_TIMEOUT_MS };
    let inFlight = null;
    let lastStart = 0;
    let failures = 0;
    // Huella de los datos ya mostrados y cuándo se bajaron completos por última vez.
    let lastVersion = null;
    let lastFull = 0;
    // Servidor sin /reports/version (404): no se vuelve a pedir en cada tick.
    let versionMissing = false;

    // Devuelve true si la consulta salió bien (la recarga manual lo usa para avisar del fallo).
    // Cada tick pide primero /reports/version (dos conteos): los tres listados solo se descargan si
    // cambió, si se forzó (recarga manual) o si pasó FULL_REFRESH_MS desde la última descarga.
    const runFetch = async (force = false) => {
      try {
        // Sin huella (servidor anterior o fallo puntual) se descargan los listados como antes.
        const versionRes = versionMissing ? null : await api.get('/reports/version', opts).catch((err) => {
          if (err?.response?.status === 404) versionMissing = true;
          return null;
        });
        if (signal.aborted) return false;
        const version = versionRes?.data?.version ?? null;
        const fresh = Date.now() - lastFull < FULL_REFRESH_MS;
        if (!force && fresh && version !== null && version === lastVersion) {
          failures = 0;
          setOffline(false);
          return true;
        }

        const requests = [api.get('/reports', opts), api.get('/reports/heatmap', opts)];
        if (!isGuest) requests.push(api.get('/user/reports', opts));

        const [allRes, heatRes, myRes] = await Promise.all(requests);
        if (signal.aborted) return;

        setReports(prev => {
          const next = allRes.data;
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });
        setZoneHeatPoints(prev => {
          const next = groupHeatByZone(heatRes.data);
          return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        });
        if (!isGuest && myRes) {
          setMyReports(prev => {
            const next = myRes.data;
            return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
          });
          syncStatusNotifications(myRes.data).catch(() => {});
        }
        lastVersion = version;
        lastFull = Date.now();
        failures = 0;
        setOffline(false);
        return true;
      } catch {
        // Un fallo aislado se ignora; dos seguidos indican que los datos mostrados están desactualizados
        if (signal.aborted) return false;
        failures += 1;
        if (failures >= 2) setOffline(true);
        return false;
      }
    };

    // Si ya hay una consulta en vuelo se devuelve esa misma promesa: la recarga manual espera
    // a que termine en vez de lanzar otra en paralelo.
    const fetchReports = (force = false) => {
      if (!inFlight) {
        lastStart = Date.now();
        inFlight = runFetch(force).finally(() => { inFlight = null; });
      }
      return inFlight;
    };

    // Recarga manual: siempre baja los listados y, si falla, el aviso de conexión aparece de
    // inmediato (no espera un 2º fallo).
    refreshRef.current = async () => {
      const ok = await fetchReports(true);
      if (!ok && !signal.aborted) setOffline(true);
    };
    fetchReports();
    // El tick se salta si hubo una consulta hace poco (p. ej. una recarga manual recién hecha).
    const interval = setInterval(() => {
      if (Date.now() - lastStart >= POLL_INTERVAL_MS - 1000) fetchReports();
    }, POLL_INTERVAL_MS);
    return () => {
      refreshRef.current = null;
      controller.abort();
      clearInterval(interval);
    };
  }, [shouldPoll, isGuest]);

  const handleRefresh = async () => {
    if (refreshing || !refreshRef.current) return;
    setRefreshing(true);
    try {
      await refreshRef.current();
    } finally {
      setRefreshing(false);
    }
  };

  const handleLogout = () => {
    if (isGuest) {
      navigation.navigate('Login');
      return;
    }
    confirmAction({
      title: 'Cerrar sesión',
      // Cerrar sesión vacía la cola offline (es por usuario): si quedan reportes sin enviar, se avisa.
      message: pendingCount > 0
        ? `Tienes ${pendingCount} reporte${pendingCount !== 1 ? 's' : ''} sin enviar en este teléfono. Si sales ahora se descartará${pendingCount !== 1 ? 'n' : ''}. ¿Seguro que quieres salir?`
        : '¿Seguro que quieres salir?',
      confirmText: 'Salir',
      destructive: true,
      onConfirm: async () => {
        // Se lanza primero y sin esperar: axios toma el header de auth al construir la petición,
        // antes de que clearSession lo borre, y un servidor lento no retrasa la salida.
        api.post('/logout', null, { timeout: 3000 }).catch(() => {});
        // La cola, el snapshot y las notificaciones son por usuario: no deben sobrevivir
        // al cierre de sesión (si no, un segundo usuario vería datos del anterior).
        await clearSession();
        navigation.reset({ index: 0, routes: [{ name: 'Home', params: { guest: true } }] });
      },
    });
  };

  const handleGuestBlock = (action) => {
    confirmAction({
      title: 'Inicia sesión',
      message: `Para ${action} necesitas una cuenta.`,
      confirmText: 'Iniciar sesión',
      onConfirm: () => navigation.navigate('Login'),
    });
  };

  // Solo los aprobados tienen estado de gestión; los que esperan moderación se cuentan aparte
  // y los rechazados no cuentan.
  const validated  = myReports.filter(isValidated);
  const resueltos  = validated.filter(r => r.status?.toLowerCase() === 'resuelto').length;
  const enCurso    = validated.length - resueltos;
  const enRevision = myReports.filter(r => r.validation_status === 'pendiente').length;

  const toggleFilter = (id) =>
    setActiveFilters(prev =>
      prev.includes(id) ? prev.filter(n => n !== id) : [...prev, id]
    );

  // Sin filtros se muestran todos los reportes; con filtros, solo los de las
  // categorías seleccionadas.
  const visibleReports = useMemo(
    () => (activeFilters.length > 0
      ? reports.filter(r => activeFilters.includes(r.category?.id))
      : reports),
    [reports, activeFilters]
  );

  // Se memoizan para no reenviar datos idénticos al mapa en cada render/poll (evita parpadeos).
  const mapReports = useMemo(
    () => visibleReports.map((r) => {
      const cat = categories.find(c => c.name === r.category?.name);
      const code = Ionicons.glyphMap?.[cat?.icon || 'ellipsis-horizontal'];
      return { ...r, iconCode: code ? code.toString(16) : null };
    }),
    [visibleReports, categories]
  );

  // El heat es público: igual que /reports/heatmap, solo cuenta reportes validados (no los
  // pendientes propios que /reports le devuelve al autor).
  const focusHeatPoints = useMemo(
    () => visibleReports.filter(r => r.validation_status !== 'pendiente').map(r => ({
      latitude: r.latitude,
      longitude: r.longitude,
      weight: 1,
      reportId: r.id,
      description: r.description,
      category: r.category?.name ?? null,
      user: r.user?.name ?? null,
      photo_url: r.photo_url ?? null,
    })),
    [visibleReports]
  );

  const heatPoints = useMemo(
    () => (heatMode === 'foco' ? focusHeatPoints : zoneHeatPoints),
    [heatMode, focusHeatPoints, zoneHeatPoints]
  );
  const showMarkers = mapView !== 'calor';
  const showHeat = mapView !== 'marcadores';

  const offlineBanner = !isConnected
    ? { icon: 'cloud-offline-outline', text: 'Sin conexión: los datos pueden estar desactualizados' }
    : syncing
      ? { icon: 'cloud-upload-outline', text: 'Sincronizando reportes pendientes…' }
      : pendingCount > 0
        ? { icon: 'cloud-upload-outline', text: `${pendingCount} reporte${pendingCount !== 1 ? 's' : ''} pendiente${pendingCount !== 1 ? 's' : ''} de sincronizar` }
        : offline
          ? { icon: 'cloud-offline-outline', text: 'Sin conexión: los datos pueden estar desactualizados' }
          : null;

  return (
    <View style={styles.container}>
      {offlineBanner && (
        <View style={styles.offlineBanner}>
          <Ionicons name={offlineBanner.icon} size={16} color="#fff" />
          <Text style={styles.offlineText}>{offlineBanner.text}</Text>
        </View>
      )}
      <LeafletMap
        ref={leafletRef}
        reports={mapReports}
        heat={heatPoints}
        userLocation={userLocation}
        showMarkers={showMarkers}
        showHeat={showHeat}
        topInset={overlayBottom}
        onSelectReport={(reportId) => navigation.navigate('DetalleReporte', { reportId })}
      />

      {/* Tarjeta de saludo y filtros en un mismo bloque: los filtros siempre quedan debajo de la
          tarjeta, aunque el título se parta en varias líneas en pantallas angostas. */}
      <View
        style={styles.topOverlay}
        pointerEvents="box-none"
        onLayout={(e) => {
          const { y, height } = e.nativeEvent.layout;
          setOverlayBottom(Math.round(y + height));
        }}
      >
      {/* Greeting card */}
      <View style={styles.greetingCard}>
        <View style={styles.greetingBody}>
          <Text style={styles.greetingTitle}>
            {isGuest ? '¡Bienvenido!' : (userName ? `¡Bienvenido, ${userName.split(' ')[0]}!` : '¡Bienvenido!')}
          </Text>
          {isGuest ? (
            <TouchableOpacity onPress={() => navigation.navigate('Login')}>
              <Text style={styles.greetingGuestLink}>Inicia sesión para reportar →</Text>
            </TouchableOpacity>
          ) : myReports.length > 0 ? (
            <View style={styles.badgeRow}>
              <View style={styles.badge}>
                <View style={[styles.badgeDot, { backgroundColor: '#f59e0b' }]} />
                <Text style={styles.badgeText}>{enCurso} en curso</Text>
              </View>
              <Text style={styles.badgeSep}>·</Text>
              <View style={styles.badge}>
                <View style={[styles.badgeDot, { backgroundColor: '#16a34a' }]} />
                <Text style={styles.badgeText}>{resueltos} resuelto{resueltos !== 1 ? 's' : ''}</Text>
              </View>
              {enRevision > 0 ? (
                <>
                  <Text style={styles.badgeSep}>·</Text>
                  <View style={styles.badge}>
                    <View style={[styles.badgeDot, { backgroundColor: '#9ca3af' }]} />
                    <Text style={styles.badgeText}>{enRevision} en revisión</Text>
                  </View>
                </>
              ) : null}
            </View>
          ) : (
            <Text style={styles.greetingSubtitle}>Reporta incidencias ambientales en tu zona</Text>
          )}
        </View>
        <TouchableOpacity
          style={styles.bell}
          testID="help-button"
          accessibilityRole="button"
          accessibilityLabel="Ayuda"
          onPress={() => navigation.navigate('Ayuda')}
        >
          <Ionicons name="help-circle-outline" size={22} color="#0e7490" />
        </TouchableOpacity>
        {isAdmin && !isGuest && (
          <TouchableOpacity
            style={styles.bell}
            testID="admin-button"
            accessibilityRole="button"
            accessibilityLabel="Panel de administración"
            onPress={() => navigation.navigate('AdminReports')}
          >
            <Ionicons name="shield-checkmark-outline" size={22} color="#0e7490" />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.bell}
          testID="notifications-button"
          accessibilityRole="button"
          accessibilityLabel="Notificaciones"
          onPress={() => { markAllRead(); setShowNotifications(true); }}
        >
          <Ionicons name="notifications-outline" size={22} color="#0e7490" />
          {unreadCount > 0 && (
            <View style={styles.bellBadge} testID="notifications-badge">
              <Text style={styles.bellBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      {/* Filtros de categoría */}
      <View style={styles.filtersWrapper}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filtersContent}>
          <TouchableOpacity
            style={[styles.chip, activeFilters.length === 0 && styles.chipActive]}
            onPress={() => setActiveFilters([])}
          >
            <Text style={[styles.chipText, activeFilters.length === 0 && styles.chipTextActive]}>Todos</Text>
          </TouchableOpacity>
          {categories.map(cat => {
            const selected = activeFilters.includes(cat.id);
            return (
              <TouchableOpacity
                key={cat.id}
                style={[styles.chip, selected && styles.chipActive]}
                onPress={() => toggleFilter(cat.id)}
              >
                <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                  {cat.name.charAt(0).toUpperCase() + cat.name.slice(1)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Controles del mapa: qué ver y cómo ver el heat */}
        <View style={styles.mapControls}>
          <View style={styles.controlRow}>
            <Text style={styles.controlLabel}>Ver</Text>
            <View style={styles.segmented}>
              {[
                { key: 'marcadores', label: 'Marcadores' },
                { key: 'calor', label: 'Calor' },
                { key: 'ambos', label: 'Ambos' },
              ].map(opt => (
                <TouchableOpacity
                  key={opt.key}
                  style={[styles.segOption, mapView === opt.key && styles.segOptionActive]}
                  onPress={() => changeMapView(opt.key)}
                >
                  <Text style={[styles.segOptionText, mapView === opt.key && styles.segOptionTextActive]}>{opt.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          {mapView !== 'marcadores' && (
            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>Heat</Text>
              <View style={styles.segmented}>
                {[
                  { key: 'zona', label: 'Zona' },
                  { key: 'foco', label: 'Foco' },
                ].map(opt => (
                  <TouchableOpacity
                    key={opt.key}
                    style={[styles.segOption, heatMode === opt.key && styles.segOptionActive]}
                    onPress={() => changeHeatMode(opt.key)}
                  >
                    <Text style={[styles.segOptionText, heatMode === opt.key && styles.segOptionTextActive]}>{opt.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}
        </View>
      </View>
      </View>

      <TouchableOpacity
        style={[styles.locationButton, styles.refreshButton]}
        testID="refresh-button"
        accessibilityRole="button"
        accessibilityLabel="Recargar mapa"
        onPress={handleRefresh}
        disabled={refreshing}
      >
        {refreshing
          ? <ActivityIndicator size="small" color="#0e7490" testID="refresh-spinner" />
          : <Ionicons name="refresh" size={22} color="#0e7490" />}
      </TouchableOpacity>

      {userLocation && (
        <TouchableOpacity
          style={styles.locationButton}
          accessibilityRole="button"
          accessibilityLabel="Centrar en mi ubicación"
          onPress={() => leafletRef.current?.centerOn(userLocation.latitude, userLocation.longitude, 15)}
        >
          <Ionicons name="locate" size={22} color="#0e7490" />
        </TouchableOpacity>
      )}

      <View style={styles.bottomBar}>
        <TouchableOpacity
          style={styles.barButton}
          onPress={() => isGuest ? handleGuestBlock('ver tus reportes') : navigation.navigate('MyReports')}
        >
          <Ionicons name="document-text-outline" size={24} color={isGuest ? '#d1d5db' : '#6b7280'} />
          <Text style={[styles.barLabel, isGuest && { color: '#d1d5db' }]}>Mis Reportes</Text>
        </TouchableOpacity>

        <View style={styles.fabWrapper}>
          <TouchableOpacity
            style={styles.fab}
            accessibilityRole="button"
            accessibilityLabel="Crear reporte"
            onPress={() => isGuest ? handleGuestBlock('crear un reporte') : navigation.navigate('NewReport')}
          >
            <Ionicons name="add" size={36} color="white" />
          </TouchableOpacity>
          <Text style={styles.fabLabel}>Crear Reporte</Text>
        </View>

        <TouchableOpacity style={styles.barButton} onPress={handleLogout}>
          <Ionicons name="log-out-outline" size={24} color="#6b7280" />
          <Text style={styles.barLabel}>{isGuest ? 'Ingresar' : 'Salir'}</Text>
        </TouchableOpacity>
      </View>

      <Modal
        visible={showNotifications}
        transparent
        animationType="fade"
        onRequestClose={() => setShowNotifications(false)}
      >
        <View style={styles.notifBackdrop}>
          <View style={styles.notifPanel}>
            <Text style={styles.notifPanelTitle}>Novedades</Text>
            <FlatList
              data={notifications}
              keyExtractor={(item) => item.id}
              style={styles.notifList}
              renderItem={({ item }) => (
                <View style={styles.notifItem}>
                  <Ionicons name="notifications-outline" size={16} color="#0e7490" />
                  <Text style={styles.notifText}>{item.message}</Text>
                </View>
              )}
              ListEmptyComponent={<Text style={styles.notifEmpty}>No tienes novedades.</Text>}
            />
            <TouchableOpacity style={styles.notifClose} onPress={() => setShowNotifications(false)}>
              <Text style={styles.notifCloseText}>Cerrar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  offlineBanner: {
    position: 'absolute', top: 50, left: 16, right: 16, zIndex: 10,
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#b91c1c', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
  },
  offlineText: { color: '#fff', fontSize: 12, fontWeight: '600', flexShrink: 1 },

  container: { flex: 1 },
  map: { flex: 1 },

  topOverlay: { position: 'absolute', top: 56, left: 0, right: 0 },
  greetingCard: {
    marginHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: 'rgba(255,255,255,0.93)',
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 4,
  },
  greetingBody:      { flex: 1 },
  greetingTitle:     { fontSize: 16, fontWeight: 'bold', color: '#0e7490' },
  greetingSubtitle:  { fontSize: 12, color: '#6b7280', marginTop: 2 },
  greetingGuestLink: { fontSize: 12, color: '#0e7490', marginTop: 2, fontWeight: '500' },
  bell:              { padding: 6 },
  bellBadge: {
    position: 'absolute', top: 0, right: 0, minWidth: 16, height: 16, borderRadius: 8,
    backgroundColor: '#dc2626', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3,
  },
  bellBadgeText:     { color: '#ffffff', fontSize: 10, fontWeight: 'bold' },
  badgeRow:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 4, gap: 6 },
  badge:     { flexDirection: 'row', alignItems: 'center', gap: 4 },
  badgeDot:  { width: 7, height: 7, borderRadius: 4 },
  badgeText: { fontSize: 12, color: '#6b7280' },
  badgeSep:  { fontSize: 12, color: '#d1d5db' },

  filtersWrapper: { marginTop: 10 },
  filtersContent:   { paddingHorizontal: 16, gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.93)',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  chipActive:     { backgroundColor: '#0e7490', borderColor: '#0e7490' },
  chipText:       { fontSize: 12, color: '#6b7280', fontWeight: '500' },
  chipTextActive: { color: 'white' },

  mapControls:  { alignItems: 'flex-end', paddingHorizontal: 16, marginTop: 8, gap: 6 },
  controlRow:   { flexDirection: 'row', alignItems: 'center', gap: 8 },
  controlLabel: { fontSize: 11, color: '#6b7280', fontWeight: '600' },
  segmented: {
    flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.93)',
    borderRadius: 20, borderWidth: 1, borderColor: '#e5e7eb', overflow: 'hidden',
  },
  segOption:           { paddingHorizontal: 12, paddingVertical: 5 },
  segOptionActive:     { backgroundColor: '#0e7490' },
  segOptionText:       { fontSize: 12, color: '#6b7280', fontWeight: '500' },
  segOptionTextActive: { color: 'white' },

  locationButton: {
    position: 'absolute',
    left: 16, bottom: 160,
    backgroundColor: 'white',
    width: 44, height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 4,
  },
  // Encima del botón de ubicación, con la misma forma.
  refreshButton: { bottom: 212 },

  bottomBar: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    backgroundColor: 'white',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingBottom: 32,
    paddingTop: 20,
    paddingHorizontal: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 12,
  },
  barButton:  { width: 90, alignItems: 'center', gap: 4, marginTop: -20 },
  barLabel:   { fontSize: 11, color: '#6b7280', fontWeight: '500' },
  fabWrapper: { width: 90, alignItems: 'center', gap: 6, marginTop: -36 },
  fab: {
    width: 64, height: 64,
    borderRadius: 32,
    backgroundColor: '#0e7490',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0e7490',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 8,
  },
  fabLabel: { fontSize: 11, color: '#0e7490', fontWeight: '600' },

  markerWrapper:     { alignItems: 'center' },
  markerBubble: {
    width: 40,
    height: 40,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 2.5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  markerImage:       { width: '100%', height: '100%' },
  markerPlaceholder: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  markerArrow: {
    width: 0, height: 0,
    borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 8,
    borderLeftColor: 'transparent', borderRightColor: 'transparent',
    marginTop: -1,
  },

  callout: {
    backgroundColor: 'white',
    borderRadius: 12,
    width: 200,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 6,
  },
  calloutImage:       { width: '100%', height: 120 },
  calloutBody:        { padding: 10, gap: 3 },
  calloutHeader:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  calloutCategory:    { fontSize: 13, fontWeight: 'bold', color: '#0e7490' },
  statusDot:          { width: 8, height: 8, borderRadius: 4 },
  calloutDescription: { fontSize: 12, color: '#374151', lineHeight: 17 },
  calloutUser:        { fontSize: 11, color: '#9ca3af', marginTop: 2 },
  calloutLink:        { fontSize: 11, color: '#0e7490', fontWeight: '600', marginTop: 6 },

  notifBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 },
  notifPanel: {
    backgroundColor: '#ffffff', borderRadius: 16, padding: 16, maxHeight: '70%',
  },
  notifPanelTitle: { fontSize: 18, fontWeight: 'bold', color: '#0e7490', marginBottom: 12 },
  notifList:       { flexGrow: 0 },
  notifItem: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 8,
    paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#f3f4f6',
  },
  notifText:       { flex: 1, fontSize: 13, color: '#374151', lineHeight: 18 },
  notifEmpty:      { fontSize: 13, color: '#9ca3af', textAlign: 'center', paddingVertical: 16 },
  notifClose: {
    marginTop: 12, alignSelf: 'center',
    backgroundColor: '#0e7490', borderRadius: 20, paddingHorizontal: 24, paddingVertical: 10,
  },
  notifCloseText:  { color: '#ffffff', fontWeight: '600' },
});
