import { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, Text, View, ActivityIndicator,
  Alert, TouchableOpacity, FlatList, TextInput, KeyboardAvoidingView,
  Platform, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../services/api';
import { getToken } from '../services/tokenStorage';
import { REPORT_STATUSES, reportDisplayStatus, isValidated } from '../constants/reports';

// Gris del botón "Yo también lo vi" mientras espera la respuesta del servidor.
const BUSY_COLOR = '#6b7280';

const statusColor = (status) => {
  if (!status) return '#0e7490';
  const s = status.toLowerCase();
  if (s === 'resuelto')    return '#16a34a';
  if (s === 'en progreso') return '#2563eb';
  if (s === 'aprobado')    return '#0d9488';
  return '#f59e0b';
};

const formatDate = (iso) => {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-CL', { day: '2-digit', month: 'short', year: 'numeric' });
};

const validationInfo = (status) => {
  switch (status) {
    case 'valido':    return { bg: '#dcfce7', text: '#166534', label: 'Válido' };
    case 'rechazado': return { bg: '#fee2e2', text: '#991b1b', label: 'Rechazado' };
    default:          return { bg: '#fef9c3', text: '#854d0e', label: 'Pendiente de revisión' };
  }
};

// Coordenada válida: número finito; null, '' o texto no numérico no cuentan.
const DECIMAL = /^\s*[-+]?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/;
const toCoord = (value) => (typeof value === 'string' && !DECIMAL.test(value) ? NaN : Number(value ?? NaN));

// Se remonta al cambiar de reporte, así el estado (reporte, comentarios, errores,
// respuestas en vuelo) nunca se mezcla entre reportes.
export default function DetalleReporteScreen(props) {
  return <DetalleReporte key={props.route?.params?.reportId} {...props} />;
}

function DetalleReporte({ route, navigation }) {
  const { reportId } = route?.params ?? {};

  const [report, setReport]         = useState(null);
  const [loading, setLoading]       = useState(true);
  const [notFound, setNotFound]     = useState(false);
  const [comments, setComments]     = useState([]);
  const [commentsError, setCommentsError] = useState(false);
  const [newComment, setNewComment] = useState('');
  const [sending, setSending]       = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [isGuest, setIsGuest]       = useState(false);
  const [myUserId, setMyUserId]     = useState(null);
  const [isAdmin, setIsAdmin]       = useState(false);
  const [rejecting, setRejecting]   = useState(false);
  const [reason, setReason]         = useState('');
  const [savingValidation, setSavingValidation] = useState(false);
  const listRef = useRef(null);

  useEffect(() => {
    Promise.all([
      getToken().catch(() => null),
      AsyncStorage.multiGet(['userId', 'isAdmin']),
    ]).then(([token, [[, uid], [, admin]]]) => {
      setIsGuest(!token);
      setMyUserId(uid ? Number(uid) : null);
      setIsAdmin(admin === '1');
    });
  }, []);

  useEffect(() => {
    if (reportId == null) {
      setNotFound(true);
      setLoading(false);
      return undefined;
    }

    let cancelled = false;

    // Resuelve true si el reporte cargó; los comentarios solo alertan en ese caso
    // (si el reporte falla, la pantalla y su alerta ya lo informan).
    const reportLoaded = api.get(`/reports/${reportId}`)
      .then(({ data }) => {
        if (!cancelled) setReport(data);
        return true;
      })
      .catch((error) => {
        if (cancelled) return false;
        if (error.response?.status === 404) {
          setNotFound(true);
        } else {
          Alert.alert('Error', 'No se pudo cargar el detalle del reporte.');
        }
        return false;
      })
      .finally(() => { if (!cancelled) setLoading(false); });

    api.get(`/reports/${reportId}/comments`)
      .then(async ({ data }) => {
        if (cancelled) return;
        if (!Array.isArray(data)) {
          setComments([]);
          setCommentsError(true);
          if (await reportLoaded && !cancelled) Alert.alert('Error', 'No se pudieron cargar los comentarios.');
          return;
        }
        setComments(data);
      })
      .catch(async () => {
        if (cancelled) return;
        setCommentsError(true);
        if (await reportLoaded && !cancelled) Alert.alert('Error', 'No se pudieron cargar los comentarios.');
      });

    return () => { cancelled = true; };
  }, [reportId]);

  const handleConfirm = async () => {
    if (isGuest) {
      Alert.alert('Inicia sesión', 'Necesitas una cuenta para confirmar reportes.');
      return;
    }
    // El endpoint alterna: un segundo toque en vuelo desharía la confirmación recién enviada.
    if (confirming) return;

    setConfirming(true);
    try {
      const { data } = await api.post(`/reports/${reportId}/confirm`);
      setReport(prev => ({
        ...prev,
        confirmations_count: data.count,
        confirmed_by_me:     data.confirmed,
      }));
    } catch (error) {
      Alert.alert('Error', error.response?.data?.message || 'No se pudo registrar tu confirmación.');
    } finally {
      setConfirming(false);
    }
  };

  const handleSendComment = async () => {
    if (isGuest) {
      Alert.alert('Inicia sesión', 'Necesitas una cuenta para comentar.');
      return;
    }
    const body = newComment.trim();
    if (!body) return;

    setSending(true);
    try {
      const { data } = await api.post(`/reports/${reportId}/comments`, { body });
      setComments(prev => [data, ...prev]);
      setCommentsError(false);
      setNewComment('');
    } catch {
      Alert.alert('Error', 'No se pudo enviar el comentario.');
    } finally {
      setSending(false);
    }
  };

  const handleStatusChange = async (status) => {
    if (status === report.status) return;
    try {
      const { data } = await api.patch(`/reports/${reportId}/status`, { status });
      setReport(prev => ({ ...prev, status: data.status }));
    } catch {
      Alert.alert('Error', 'No se pudo actualizar el estado del reporte.');
    }
  };

  const handleValidation = async (validationStatus, rejectionReason) => {
    try {
      const { data } = await api.patch(`/admin/reports/${reportId}/validation`, {
        validation_status: validationStatus,
        expected_validation_status: report.validation_status,
        rejection_reason: rejectionReason,
      });
      setReport(prev => ({
        ...prev,
        validation_status: data.validation_status,
        rejection_reason: data.rejection_reason,
      }));
      return true;
    } catch (error) {
      if (error.response?.status === 409) {
        // Otro admin ya resolvió el reporte: se recarga para mostrar su estado actual.
        Alert.alert('Error', 'El reporte cambió mientras lo revisabas. Se recargó con su estado actual.');
        try {
          const { data } = await api.get(`/reports/${reportId}`);
          setReport(data);
        } catch {
          // Si falla la recarga se mantiene lo mostrado; el admin puede volver a abrir el reporte.
        }
      } else {
        Alert.alert('Error', 'No se pudo actualizar la validación del reporte.');
      }
      return false;
    }
  };

  const handleReject = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      Alert.alert('Falta motivo', 'Escribe el motivo del rechazo.');
      return;
    }
    setSavingValidation(true);
    try {
      const ok = await handleValidation('rechazado', trimmed);
      if (ok) {
        setRejecting(false);
        setReason('');
      }
    } finally {
      setSavingValidation(false);
    }
  };

  if (loading) {
    return <ActivityIndicator size="large" color="#0e7490" style={styles.loader} />;
  }

  if (!report) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <Text style={styles.errorText}>
          {notFound ? 'Reporte no encontrado.' : 'No se pudo cargar el reporte.'}
        </Text>
      </SafeAreaView>
    );
  }

  const confirmed  = report.confirmed_by_me;
  const lat = toCoord(report.latitude);
  const lng = toCoord(report.longitude);
  const hasLocation = Number.isFinite(lat) && Number.isFinite(lng) &&
                      Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const isOwner    = myUserId && report.user?.id === myUserId;

  const Header = (
    <View>
      {report.photo_url ? (
        <Image
          source={report.photo_url}
          style={styles.photo}
          contentFit="cover"
          cachePolicy="disk"
        />
      ) : (
        <View style={styles.photoPlaceholder}>
          <Ionicons name="image-outline" size={40} color="#d1d5db" />
        </View>
      )}

      <View style={styles.content}>
        <View style={styles.metaRow}>
          <Text style={styles.category}>
            {report.category?.name
              ? report.category.name.charAt(0).toUpperCase() + report.category.name.slice(1)
              : 'Sin categoría'}
          </Text>
          {/* El estado de gestión solo aplica a reportes aprobados; antes manda la insignia de moderación. */}
          {isValidated(report) ? (
            <View style={[styles.statusBadge, { backgroundColor: statusColor(reportDisplayStatus(report)) + '22' }]}>
              <Text style={[styles.statusText, { color: statusColor(reportDisplayStatus(report)) }]}>
                {reportDisplayStatus(report)}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={[styles.validationBadge, { backgroundColor: validationInfo(report.validation_status).bg }]}>
          <Ionicons name="shield-checkmark-outline" size={13} color={validationInfo(report.validation_status).text} />
          <Text style={[styles.validationText, { color: validationInfo(report.validation_status).text }]}>
            {validationInfo(report.validation_status).label}
          </Text>
        </View>

        <Text style={styles.description}>{report.description}</Text>

        <View style={styles.infoRow}>
          <Ionicons name="person-outline" size={14} color="#9ca3af" />
          <Text style={styles.infoText}>{report.user?.name}</Text>
          <Ionicons name="calendar-outline" size={14} color="#9ca3af" style={{ marginLeft: 12 }} />
          <Text style={styles.infoText}>{formatDate(report.created_at)}</Text>
        </View>

        {hasLocation && (
          <View style={styles.infoRow}>
            <Ionicons name="location-outline" size={14} color="#9ca3af" />
            <Text style={styles.infoText}>
              {`Lat ${lat.toFixed(5)}, Lng ${lng.toFixed(5)}`}
            </Text>
          </View>
        )}

        {hasLocation && (
          <TouchableOpacity
            style={styles.mapBtn}
            activeOpacity={0.75}
            onPress={() => navigation.popTo('Home', {
              focusReport: { id: report.id, latitude: report.latitude, longitude: report.longitude },
            }, { merge: true })}
          >
            <Ionicons name="map-outline" size={20} color="#fff" />
            <Text style={styles.mapBtnText}>Ver en el mapa</Text>
          </TouchableOpacity>
        )}

        {/* Cambio de estado — solo administradores */}
        {isAdmin && (
          <View style={styles.adminBlock}>
            <Text style={styles.adminTitle}>Estado del reporte (admin)</Text>
            {/* El backend responde 409 si el reporte no está validado. */}
            {report.validation_status === 'valido' ? (
              <View style={styles.statusOptions}>
                {REPORT_STATUSES.map(status => {
                  const active = report.status === status;
                  return (
                    <TouchableOpacity
                      key={status}
                      style={[styles.statusOption, active && { backgroundColor: statusColor(status), borderColor: statusColor(status) }]}
                      onPress={() => handleStatusChange(status)}
                    >
                      <Text style={[styles.statusOptionText, active && styles.statusOptionTextActive]}>
                        {status}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : (
              <Text style={styles.statusHint}>Valida el reporte para poder cambiar su estado.</Text>
            )}
          </View>
        )}

        {/* Validación — solo administradores */}
        {isAdmin && (
          <View style={styles.adminBlock}>
            <Text style={styles.adminTitle}>Validación (admin)</Text>
            <View style={styles.validationActions}>
              <TouchableOpacity style={[styles.validationAction, styles.validateBtn]} onPress={() => handleValidation('valido')}>
                <Ionicons name="checkmark-circle-outline" size={18} color="#166534" />
                <Text style={styles.validateText}>Validar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.validationAction, styles.rejectBtn]} onPress={() => { setRejecting(true); setReason(''); }}>
                <Ionicons name="close-circle-outline" size={18} color="#991b1b" />
                <Text style={styles.rejectText}>Rechazar</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Confirmaciones — oculto si es tu propio reporte o si aún no está validado (un admin ve
            pendientes y rechazados, pero el backend solo acepta confirmar los validados: 409) */}

        {!isOwner && report.validation_status === 'valido' && <TouchableOpacity
          style={[styles.confirmBtn, confirmed && styles.confirmBtnActive, confirming && styles.confirmBtnBusy]}
          onPress={handleConfirm}
          disabled={confirming}
          activeOpacity={0.75}
          accessibilityState={{ disabled: confirming, busy: confirming }}
        >
          {/* Mientras espera la respuesta el botón pasa a grises y el ícono se vuelve el indicador
              de carga nativo de cada plataforma (rayitas en iOS, círculo en Android) */}
          {confirming ? (
            <ActivityIndicator size="small" color={BUSY_COLOR} accessibilityLabel="Enviando confirmación" />
          ) : (
            <Ionicons
              name={confirmed ? 'checkmark-circle' : 'checkmark-circle-outline'}
              size={20}
              color={confirmed ? '#fff' : '#0e7490'}
            />
          )}
          <Text style={[styles.confirmText, confirmed && styles.confirmTextActive, confirming && styles.confirmTextBusy]}>
            {confirmed ? 'Lo confirmaste' : 'Yo también lo vi'}
          </Text>
          {report.confirmations_count > 0 && (
            <View style={[styles.confirmCount, confirmed && styles.confirmCountActive, confirming && styles.confirmCountBusy]}>
              <Text style={[styles.confirmCountText, confirmed && { color: '#0e7490' }, confirming && styles.confirmTextBusy]}>
                {report.confirmations_count}
              </Text>
            </View>
          )}
        </TouchableOpacity>}

        {isOwner && report.confirmations_count > 0 && (
          <View style={styles.ownerConfirmRow}>
            <Ionicons name="people-outline" size={16} color="#6b7280" />
            <Text style={styles.ownerConfirmText}>
              {report.confirmations_count === 1
                ? '1 persona confirmó este reporte'
                : `${report.confirmations_count} personas confirmaron este reporte`}
            </Text>
          </View>
        )}

        <Text style={styles.commentsTitle}>
          Comentarios {comments.length > 0 ? `(${comments.length})` : ''}
        </Text>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['bottom']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={90}
      >
        <FlatList
          ref={listRef}
          data={comments}
          keyExtractor={(item) => String(item.id)}
          ListHeaderComponent={Header}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <View style={styles.commentCard}>
              <View style={styles.commentHeader}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{item.user.name.charAt(0).toUpperCase()}</Text>
                </View>
                <View>
                  <Text style={styles.commentUser}>{item.user.name}</Text>
                  <Text style={styles.commentDate}>{formatDate(item.created_at)}</Text>
                </View>
              </View>
              <Text style={styles.commentBody}>{item.body}</Text>
            </View>
          )}
          ListEmptyComponent={
            <Text style={styles.emptyComments}>
              {commentsError ? 'No se pudieron cargar los comentarios.' : 'Sé el primero en comentar.'}
            </Text>
          }
        />

        <View style={styles.inputBar}>
          <TextInput
            style={styles.input}
            placeholder={isGuest ? 'Inicia sesión para comentar' : 'Escribe un comentario...'}
            placeholderTextColor="#9ca3af"
            value={newComment}
            onChangeText={setNewComment}
            editable={!isGuest}
            multiline
            maxLength={500}
          />
          <TouchableOpacity
            style={[styles.sendBtn, (!newComment.trim() || sending) && styles.sendBtnDisabled]}
            onPress={handleSendComment}
            disabled={!newComment.trim() || sending}
          >
            {sending
              ? <ActivityIndicator size="small" color="#fff" />
              : <Ionicons name="send" size={18} color="#fff" />
            }
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      <Modal
        visible={rejecting}
        transparent
        animationType="fade"
        onRequestClose={() => setRejecting(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalPanel}>
            <Text style={styles.modalTitle}>Motivo del rechazo</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Ej. No corresponde a contaminación"
              placeholderTextColor="#9ca3af"
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={500}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setRejecting(false)}>
                <Text style={styles.modalCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={handleReject} disabled={savingValidation}>
                {savingValidation ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalConfirmText}>Rechazar</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea:   { flex: 1, backgroundColor: '#f9fafb' },
  loader:     { flex: 1, justifyContent: 'center', alignItems: 'center' },
  errorText:  { fontSize: 16, color: '#6b7280', textAlign: 'center', marginTop: 40 },
  listContent: { paddingBottom: 16 },

  photo:           { width: '100%', height: 240 },
  photoPlaceholder: {
    width: '100%', height: 160, backgroundColor: '#f3f4f6',
    alignItems: 'center', justifyContent: 'center',
  },

  content:     { padding: 16 },
  metaRow:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  category:    { fontSize: 18, fontWeight: 'bold', color: '#0e7490' },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  statusText:  { fontSize: 12, fontWeight: '700' },
  description: { fontSize: 15, color: '#374151', lineHeight: 23, marginBottom: 10 },
  infoRow:     { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  infoText:    { fontSize: 12, color: '#9ca3af', marginLeft: 4 },

  adminBlock:          { marginBottom: 20 },
  adminTitle:          { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 8 },
  statusHint:          { fontSize: 12, color: '#6b7280', fontStyle: 'italic' },
  statusOptions:       { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  statusOption:        {
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20,
    borderWidth: 1, borderColor: '#d1d5db', backgroundColor: '#f9fafb',
  },
  statusOptionText:    { fontSize: 13, color: '#374151', fontWeight: '500' },
  statusOptionTextActive: { color: '#ffffff' },

  validationBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
    paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, marginBottom: 12,
  },
  validationText:  { fontSize: 12, fontWeight: '700' },
  validationActions: { flexDirection: 'row', gap: 10 },
  validationAction: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 10, borderRadius: 10, borderWidth: 1,
  },
  validateBtn:  { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  rejectBtn:    { backgroundColor: '#fef2f2', borderColor: '#fca5a5' },
  validateText: { color: '#166534', fontWeight: '600' },
  rejectText:   { color: '#991b1b', fontWeight: '600' },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 },
  modalPanel:    { backgroundColor: '#fff', borderRadius: 16, padding: 18 },
  modalTitle:    { fontSize: 17, fontWeight: 'bold', color: '#111827', marginBottom: 12 },
  modalInput: {
    borderWidth: 1, borderColor: '#d1d5db', borderRadius: 10, padding: 12,
    minHeight: 80, textAlignVertical: 'top', color: '#111827', backgroundColor: '#f9fafb',
  },
  modalActions:     { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 14 },
  modalCancel:      { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: '#d1d5db' },
  modalCancelText:  { color: '#374151', fontWeight: '600' },
  modalConfirm:     { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: '#b91c1c', minWidth: 96, alignItems: 'center' },
  modalConfirmText: { color: '#fff', fontWeight: '600' },

  mapBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: '#0e7490', borderRadius: 12, paddingVertical: 12, marginBottom: 12,
  },
  mapBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  confirmBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderWidth: 1.5, borderColor: '#0e7490', borderRadius: 24,
    paddingHorizontal: 16, paddingVertical: 10, alignSelf: 'flex-start',
    marginBottom: 24,
  },
  confirmBtnActive:   { backgroundColor: '#0e7490' },
  confirmText:        { fontSize: 14, fontWeight: '600', color: '#0e7490' },
  confirmTextActive:  { color: '#fff' },
  confirmCount: {
    backgroundColor: '#e0f2fe', borderRadius: 10,
    paddingHorizontal: 7, paddingVertical: 1,
  },
  confirmCountActive:   { backgroundColor: 'rgba(255,255,255,0.25)' },
  confirmCountText:     { fontSize: 12, fontWeight: 'bold', color: '#0e7490' },
  confirmBtnBusy:       { borderColor: '#d1d5db', backgroundColor: '#f3f4f6' },
  confirmTextBusy:      { color: BUSY_COLOR },
  confirmCountBusy:     { backgroundColor: '#e5e7eb' },

  ownerConfirmRow:  { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 24 },
  ownerConfirmText: { fontSize: 13, color: '#6b7280' },

  commentsTitle: { fontSize: 16, fontWeight: '700', color: '#111827', marginBottom: 12 },

  commentCard: {
    backgroundColor: '#fff', borderRadius: 12, padding: 12,
    marginHorizontal: 16, marginBottom: 10,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06, shadowRadius: 3, elevation: 2,
  },
  commentHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  avatar: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: '#0e7490', alignItems: 'center', justifyContent: 'center',
  },
  avatarText:   { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  commentUser:  { fontSize: 13, fontWeight: '600', color: '#111827' },
  commentDate:  { fontSize: 11, color: '#9ca3af' },
  commentBody:  { fontSize: 14, color: '#374151', lineHeight: 20 },
  emptyComments: { fontSize: 13, color: '#9ca3af', textAlign: 'center', marginTop: 8, marginBottom: 8, paddingHorizontal: 16 },

  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 10,
    paddingHorizontal: 16, paddingVertical: 10,
    borderTopWidth: 1, borderTopColor: '#e5e7eb',
    backgroundColor: '#fff',
  },
  input: {
    flex: 1, minHeight: 40, maxHeight: 100,
    borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 20,
    paddingHorizontal: 14, paddingVertical: 8,
    fontSize: 14, color: '#111827', backgroundColor: '#f9fafb',
  },
  sendBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: '#0e7490', alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { backgroundColor: '#d1d5db' },
});
