import { Alert, AppState } from 'react-native';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import HomeScreen from '../screens/HomeScreen';
import api, { clearAuthToken } from '../services/api';

let mockLeafletProps = {};
const mockCenterOn = jest.fn();

jest.mock('../services/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
  clearAuthToken: jest.fn(),
}));
jest.mock('@react-navigation/native', () => {
  const React = require('react');
  return { useFocusEffect: (cb) => React.useEffect(cb, [cb]) };
});
jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));
let mockIsConnected = true;
jest.mock('../hooks/useOfflineSync', () => ({
  __esModule: true,
  default: () => ({ isConnected: mockIsConnected }),
}));
jest.mock('../services/offlineQueue', () => ({
  subscribe: jest.fn(() => jest.fn()),
  getPendingCount: jest.fn(async () => 0),
  isSyncing: jest.fn(() => false),
  clearQueue: jest.fn(async () => {}),
}));
jest.mock('../components/LeafletMap', () => {
  const React = require('react');
  const { View } = require('react-native');
  const LeafletMap = React.forwardRef(function LeafletMap(props, ref) {
    mockLeafletProps = props;
    React.useImperativeHandle(ref, () => ({ centerOn: mockCenterOn }));
    return <View testID="leaflet-map" />;
  });
  return { __esModule: true, default: LeafletMap };
});

const CATEGORIES = [
  { id: 1, name: 'basura', icon: 'trash-outline' },
  { id: 2, name: 'aguas', icon: 'water-outline' },
];
const REPORTS = [
  { id: 1, description: 'Basura en la plaza', status: 'Pendiente', latitude: -41.31, longitude: -72.98, photo_url: null, category: { id: 1, name: 'basura' }, user: { name: 'Ana' } },
  { id: 2, description: 'Agua contaminada', status: 'Resuelto', latitude: -41.32, longitude: -72.99, photo_url: null, category: { id: 2, name: 'aguas' }, user: { name: 'Beto' } },
];

const mockApi = ({ mine = [] } = {}) => {
  api.get.mockImplementation((url) => {
    if (url === '/categories') return Promise.resolve({ data: CATEGORIES });
    if (url === '/reports') return Promise.resolve({ data: REPORTS });
    if (url === '/reports/heatmap') return Promise.resolve({ data: [
      { latitude: '-41.31', longitude: '-72.98', zone: { id: 5, name: 'Puerto Varas' } },
      { latitude: '-41.33', longitude: '-73.00', zone: { id: 5, name: 'Puerto Varas' } },
      { latitude: '-41.35', longitude: '-73.02', zone: { id: 5, name: 'Puerto Varas' } },
      { latitude: '-33.45', longitude: '-70.65', zone: null },
    ] });
    if (url === '/user/reports') return Promise.resolve({ data: mine });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
};

const setup = async ({ guest = false, params = {} } = {}) => {
  const navigation = { navigate: jest.fn(), reset: jest.fn(), setParams: jest.fn() };
  const route = { params: { ...(guest ? { guest: true } : {}), ...params } };
  await render(<HomeScreen navigation={navigation} route={route} />);
  await waitFor(() => expect(mockLeafletProps.reports?.length).toBeGreaterThan(0));
  return navigation;
};

describe('HomeScreen', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied' });
    mockIsConnected = true;
    mockLeafletProps = {};
    await AsyncStorage.clear();
    mockApi();
  });

  it('carga reportes y categorías', async () => {
    await setup();

    expect(mockLeafletProps.reports.map(r => r.id)).toEqual(expect.arrayContaining([1, 2]));
    expect(screen.getByText('Todos')).toBeTruthy();
    expect(screen.getByText('Basura')).toBeTruthy();
    expect(screen.getByText('Aguas')).toBeTruthy();
  });

  it('incluye el ícono (Ionicons) de la categoría en cada reporte', async () => {
    await setup();

    expect(mockLeafletProps.reports[0].iconCode).toBe((62966).toString(16));
    expect(mockLeafletProps.reports[1].iconCode).toBe((63023).toString(16));
  });

  it('agrupa los puntos del heatmap por zona (centroide + peso) y deja "Sin zona" individuales', async () => {
    await setup();

    await waitFor(() => expect(mockLeafletProps.heat).toHaveLength(2));

    const [zoned, unzoned] = mockLeafletProps.heat;
    expect(zoned).toMatchObject({ weight: 3, count: 3, zoneName: 'Puerto Varas' });
    expect(zoned.latitude).toBeCloseTo(-41.33, 5);
    expect(zoned.longitude).toBeCloseTo(-73, 5);
    expect(unzoned).toMatchObject({ latitude: -33.45, longitude: -70.65, weight: 1, zoneName: 'Sin zona', count: 1 });

    expect(api.get).toHaveBeenCalledWith('/reports/heatmap', expect.any(Object));
  });

  it('el modo "Foco" usa los reportes individuales como heatmap', async () => {
    await setup();

    await fireEvent.press(screen.getByText('Foco'));

    await waitFor(() => expect(mockLeafletProps.heat).toHaveLength(2));
    expect(mockLeafletProps.heat[0]).toEqual(expect.objectContaining({ reportId: 1, weight: 1 }));
    expect(mockLeafletProps.heat[1]).toEqual(expect.objectContaining({ reportId: 2, weight: 1 }));
  });

  it('el modo "Foco" no cuenta los reportes propios aún pendientes de validación', async () => {
    mockApi();
    const ok = api.get.getMockImplementation();
    api.get.mockImplementation((url) => (url === '/reports'
      ? Promise.resolve({ data: [...REPORTS, { ...REPORTS[0], id: 3, validation_status: 'pendiente' }] })
      : ok(url)));
    await setup();

    await fireEvent.press(screen.getByText('Foco'));

    await waitFor(() => expect(mockLeafletProps.heat).toHaveLength(2));
    expect(mockLeafletProps.heat.map(p => p.reportId)).toEqual([1, 2]);
    // El marcador sí se muestra (solo al autor), para que vea el reporte que envió.
    expect(mockLeafletProps.reports.map(r => r.id)).toContain(3);
  });

  it('el modo "Zona" vuelve a usar los centroides por zona', async () => {
    await setup();
    await fireEvent.press(screen.getByText('Foco'));
    await fireEvent.press(screen.getByText('Zona'));

    await waitFor(() => expect(mockLeafletProps.heat).toHaveLength(2));
    expect(mockLeafletProps.heat[0]).toMatchObject({ weight: 3, zoneName: 'Puerto Varas', count: 3 });
  });

  it('el control "Ver" cambia qué capas muestra el mapa', async () => {
    await setup();
    expect(mockLeafletProps.showMarkers).toBe(true);
    expect(mockLeafletProps.showHeat).toBe(true);

    await fireEvent.press(screen.getByText('Calor'));
    await waitFor(() => expect(mockLeafletProps.showMarkers).toBe(false));
    expect(mockLeafletProps.showHeat).toBe(true);

    await fireEvent.press(screen.getByText('Marcadores'));
    await waitFor(() => expect(mockLeafletProps.showMarkers).toBe(true));
    expect(mockLeafletProps.showHeat).toBe(false);
  });

  it('el filtro por categoría limita los reportes del mapa', async () => {
    await setup();

    await fireEvent.press(screen.getByText('Aguas'));
    await waitFor(() => expect(mockLeafletProps.reports).toHaveLength(1));
    expect(mockLeafletProps.reports[0].category.name).toBe('aguas');

    await fireEvent.press(screen.getByText('Aguas'));
    await waitFor(() => expect(mockLeafletProps.reports).toHaveLength(2));
  });

  it('"Todos" quita el filtro', async () => {
    await setup();
    await fireEvent.press(screen.getByText('Aguas'));
    await waitFor(() => expect(mockLeafletProps.reports).toHaveLength(1));

    await fireEvent.press(screen.getByText('Todos'));
    await waitFor(() => expect(mockLeafletProps.reports).toHaveLength(2));
  });

  it('tocar un marcador del mapa navega al detalle', async () => {
    const navigation = await setup();
    mockLeafletProps.onSelectReport(2);
    expect(navigation.navigate).toHaveBeenCalledWith('DetalleReporte', { reportId: 2 });
  });

  it('saluda al usuario por su primer nombre', async () => {
    await AsyncStorage.setItem('userName', 'María José Pérez');
    await setup();
    expect(await screen.findByText('¡Bienvenido, María!')).toBeTruthy();
  });

  it('muestra el conteo de reportes propios pendientes y resueltos', async () => {
    mockApi({ mine: [{ id: 1, status: 'Pendiente' }, { id: 3, status: 'Pendiente' }, { id: 2, status: 'Resuelto' }] });
    await setup();

    expect(await screen.findByText('2 en curso')).toBeTruthy();
    expect(screen.getByText('1 resuelto')).toBeTruthy();
  });

  it('el conteo ignora los rechazados y separa los que esperan moderación', async () => {
    mockApi({ mine: [
      { id: 1, status: 'Pendiente', validation_status: 'valido' },
      { id: 2, status: 'Pendiente', validation_status: 'pendiente' },
      { id: 3, status: 'Pendiente', validation_status: 'rechazado' },
      { id: 4, status: 'Resuelto', validation_status: 'rechazado' },
    ] });
    await setup();

    expect(await screen.findByText('1 en curso')).toBeTruthy();
    expect(screen.getByText('0 resueltos')).toBeTruthy();
    expect(screen.getByText('1 en revisión')).toBeTruthy();
  });

  it('un usuario con sesión navega a Mis Reportes y Nuevo Reporte', async () => {
    const navigation = await setup();

    await fireEvent.press(screen.getByText('Mis Reportes'));
    expect(navigation.navigate).toHaveBeenCalledWith('MyReports');
    await fireEvent.press(screen.getByText('icon:add'));
    expect(navigation.navigate).toHaveBeenCalledWith('NewReport');
  });

  it('el botón de ayuda navega a Ayuda', async () => {
    const navigation = await setup();

    await fireEvent.press(screen.getByTestId('help-button'));
    expect(navigation.navigate).toHaveBeenCalledWith('Ayuda');
  });

  it('un invitado no pide /user/reports', async () => {
    await setup({ guest: true });
    expect(api.get).not.toHaveBeenCalledWith('/user/reports');
  });

  it('un invitado ve el saludo de invitado y las acciones quedan bloqueadas', async () => {
    const navigation = await setup({ guest: true });

    expect(screen.getByText('Inicia sesión para reportar →')).toBeTruthy();
    await fireEvent.press(screen.getByText('Mis Reportes'));
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Inicia sesión', 'Para ver tus reportes necesitas una cuenta.', expect.any(Array)
    );
    await fireEvent.press(screen.getByText('icon:add'));
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Inicia sesión', 'Para crear un reporte necesitas una cuenta.', expect.any(Array)
    );
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it('el botón "Iniciar sesión" de la alerta de invitado va a Login', async () => {
    const navigation = await setup({ guest: true });
    await fireEvent.press(screen.getByText('Mis Reportes'));

    const buttons = Alert.alert.mock.calls.at(-1)[2];
    buttons.find((b) => b.text === 'Iniciar sesión').onPress();
    expect(navigation.navigate).toHaveBeenCalledWith('Login');
  });

  it('"Ingresar" como invitado va directo a Login sin confirmar', async () => {
    const navigation = await setup({ guest: true });
    await fireEvent.press(screen.getByText('Ingresar'));

    expect(navigation.navigate).toHaveBeenCalledWith('Login');
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('cerrar sesión pide confirmación, llama a /logout y limpia la sesión', async () => {
    await AsyncStorage.multiSet([['token', 't'], ['userName', 'Ana'], ['userId', '1']]);
    api.post.mockResolvedValue({});
    const navigation = await setup();

    await fireEvent.press(screen.getByText('Salir'));
    expect(Alert.alert).toHaveBeenLastCalledWith('Cerrar sesión', '¿Seguro que quieres salir?', expect.any(Array));

    const buttons = Alert.alert.mock.calls.at(-1)[2];
    await buttons.find((b) => b.text === 'Salir').onPress();

    expect(api.post).toHaveBeenCalledWith('/logout', null, { timeout: 3000 });
    expect(await AsyncStorage.getItem('token')).toBeNull();
    expect(await AsyncStorage.getItem('userId')).toBeNull();
    expect(clearAuthToken).toHaveBeenCalled();
    expect(navigation.reset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Home', params: { guest: true } }] });
  });

  it('no espera al POST /logout: si queda colgado igual limpia la sesión y vuelve al mapa', async () => {
    await AsyncStorage.setItem('token', 't');
    api.post.mockReturnValue(new Promise(() => {}));
    const navigation = await setup();

    await fireEvent.press(screen.getByText('Salir'));
    const buttons = Alert.alert.mock.calls.at(-1)[2];
    await act(async () => { buttons.find((b) => b.text === 'Salir').onPress(); });

    await waitFor(() =>
      expect(navigation.reset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Home', params: { guest: true } }] })
    , { timeout: 500 });
    expect(clearAuthToken).toHaveBeenCalled();
    // El POST se lanza antes de borrar el header de autenticación
    expect(api.post.mock.invocationCallOrder[0]).toBeLessThan(clearAuthToken.mock.invocationCallOrder[0]);
  });

  it('los botones de solo ícono tienen rol y etiqueta accesibles', async () => {
    await AsyncStorage.setItem('isAdmin', '1');
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
    Location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: -41.3, longitude: -72.9 } });
    await setup();
    await screen.findByText('icon:locate');

    for (const label of ['Notificaciones', 'Panel de administración', 'Crear reporte', 'Centrar en mi ubicación']) {
      expect(screen.getByLabelText(label).props.accessibilityRole).toBe('button');
    }
  });

  it('cierra la sesión localmente aunque /logout falle', async () => {
    await AsyncStorage.setItem('token', 't');
    api.post.mockRejectedValue(new Error('offline'));
    const navigation = await setup();

    await fireEvent.press(screen.getByText('Salir'));
    const buttons = Alert.alert.mock.calls.at(-1)[2];
    await buttons.find((b) => b.text === 'Salir').onPress();

    expect(await AsyncStorage.getItem('token')).toBeNull();
    expect(navigation.reset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Home', params: { guest: true } }] });
  });

  it('al cerrar sesión limpia las notificaciones guardadas', async () => {
    await AsyncStorage.setItem('token', 't');
    await AsyncStorage.setItem('notifications', JSON.stringify([{ id: 'n1', message: 'x', read: false }]));
    api.post.mockResolvedValue({});
    await setup();

    await fireEvent.press(screen.getByText('Salir'));
    const buttons = Alert.alert.mock.calls.at(-1)[2];
    await buttons.find((b) => b.text === 'Salir').onPress();

    expect(JSON.parse(await AsyncStorage.getItem('notifications'))).toEqual([]);
  });

  it('con permiso de ubicación centra el mapa y muestra el botón de ubicación', async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
    Location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: -41.3, longitude: -72.9 } });
    await setup();

    await waitFor(() => expect(mockCenterOn).toHaveBeenCalledWith(-41.3, -72.9, 14));
    await fireEvent.press(await screen.findByText('icon:locate'));
    expect(mockCenterOn).toHaveBeenLastCalledWith(-41.3, -72.9, 15);
  });

  it('si no se puede obtener la ubicación el mapa queda en su vista por defecto, sin error sin manejar', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
    Location.getCurrentPositionAsync.mockRejectedValue(new Error('Cannot obtain current location'));
    await setup();

    await waitFor(() => expect(warn).toHaveBeenCalledWith(
      'No se pudo obtener la ubicación para centrar el mapa:', 'Cannot obtain current location',
    ));
    expect(mockCenterOn).not.toHaveBeenCalled();
    expect(screen.queryByText('icon:locate')).toBeNull();
    warn.mockRestore();
  });

  it('sin permiso de ubicación no centra el mapa ni muestra el botón', async () => {
    await setup();
    expect(mockCenterOn).not.toHaveBeenCalled();
    expect(screen.queryByText('icon:locate')).toBeNull();
  });

  it('un reporte nuevo recibido por parámetro se agrega al mapa y se limpia el parámetro', async () => {
    // /reports queda pendiente: solo se ve lo que agrega la actualización optimista
    api.get.mockImplementation((url) => {
      if (url === '/reports') return new Promise(() => {});
      return Promise.resolve({ data: url === '/categories' ? CATEGORIES : [] });
    });
    const newReport = { id: 99, description: 'Recién creado', status: 'Pendiente', latitude: -41.3, longitude: -72.9, photo_url: null, category: { id: 1, name: 'basura' }, user: { name: 'Yo' } };
    const navigation = { navigate: jest.fn(), reset: jest.fn(), setParams: jest.fn() };
    await render(<HomeScreen navigation={navigation} route={{ params: { newReport } }} />);

    await waitFor(() => expect(mockLeafletProps.reports?.some(r => r.id === 99)).toBe(true));
    expect(navigation.setParams).toHaveBeenCalledWith({ newReport: undefined });
  });

  describe('refresco periódico', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    // Deja que termine la primera carga (y se programe el siguiente refresco)
    const advance = (ms) => act(() => jest.advanceTimersByTimeAsync(ms));
    const settle = () => advance(0);

    const failReports = () => {
      const ok = api.get.getMockImplementation();
      api.get.mockImplementation((url) =>
        url === '/reports' ? Promise.reject(new Error('network')) : ok(url)
      );
    };

    // Responde la huella indicada en /reports/version y lo demás como mockApi.
    const withVersion = (getVersion) => {
      const ok = api.get.getMockImplementation();
      api.get.mockImplementation((url) =>
        url === '/reports/version' ? Promise.resolve({ data: { version: getVersion() } }) : ok(url)
      );
    };
    const listCalls = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;

    it('si la huella no cambia no vuelve a bajar los listados en cada tick', async () => {
      let version = 'v1';
      withVersion(() => version);
      await setup();
      await settle();
      const initial = listCalls();

      await advance(5000);
      await advance(5000);
      expect(listCalls()).toBe(initial);

      version = 'v2';
      await advance(5000);
      expect(listCalls()).toBe(initial + 1);
    });

    it('con la huella igual los baja completos igual cada minuto y al recargar a mano', async () => {
      withVersion(() => 'v1');
      await setup();
      await settle();
      const initial = listCalls();

      await fireEvent.press(screen.getByTestId('refresh-button'));
      await settle();
      expect(listCalls()).toBe(initial + 1);

      await advance(61000);
      expect(listCalls()).toBeGreaterThanOrEqual(initial + 2);
    });

    it('si el servidor no tiene /reports/version (404) deja de pedirla', async () => {
      const ok = api.get.getMockImplementation();
      api.get.mockImplementation((url) =>
        url === '/reports/version' ? Promise.reject({ response: { status: 404 } }) : ok(url)
      );
      await setup();
      await settle();
      await advance(5000);
      await advance(5000);

      const versionCalls = api.get.mock.calls.filter(([u]) => u === '/reports/version').length;
      expect(versionCalls).toBe(1);
      // Sin huella se siguen bajando los listados en cada tick.
      expect(listCalls()).toBeGreaterThanOrEqual(3);
    });

    it('un fallo aislado no muestra el aviso de conexión', async () => {
      await setup();
      await settle();
      failReports();
      await advance(5000);

      expect(screen.queryByText(/Sin conexión/)).toBeNull();
    });

    it('dos fallos seguidos muestran el aviso y al recuperarse desaparece', async () => {
      await setup();
      await settle();
      const ok = api.get.getMockImplementation();
      failReports();
      await advance(5000);
      await advance(5000);

      expect(await screen.findByText(/Sin conexión/)).toBeTruthy();

      api.get.mockImplementation(ok);
      await advance(5000);

      await waitFor(() => expect(screen.queryByText(/Sin conexión/)).toBeNull());
    });

    it('no lanza una nueva petición mientras la anterior sigue en curso', async () => {
      await setup();
      await settle();
      const ok = api.get.getMockImplementation();
      api.get.mockImplementation((url) => (url === '/reports' ? new Promise(() => {}) : ok(url)));
      await advance(5000);
      const callsAfterHang = api.get.mock.calls.filter(([u]) => u === '/reports').length;
      await advance(30000);

      expect(api.get.mock.calls.filter(([u]) => u === '/reports').length).toBe(callsAfterHang);
    });

    it('el botón "Recargar mapa" pide los reportes al instante, sin esperar al intervalo', async () => {
      await setup();
      await settle();
      const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;
      const initial = count();

      await fireEvent.press(screen.getByTestId('refresh-button'));
      await settle();

      expect(count()).toBe(initial + 1);
      expect(api.get.mock.calls.filter(([u]) => u === '/reports/heatmap').length).toBeGreaterThan(1);
    });

    it('tras una recarga manual el polling no repite la consulta enseguida', async () => {
      await setup();
      await settle();
      const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;
      const initial = count();

      await advance(4000);
      await fireEvent.press(screen.getByTestId('refresh-button'));
      await settle();
      await advance(1000);

      expect(count()).toBe(initial + 1);
    });

    it('si la recarga manual falla muestra el aviso de conexión al instante', async () => {
      await setup();
      await settle();
      failReports();

      await fireEvent.press(screen.getByTestId('refresh-button'));
      await settle();

      expect(await screen.findByText(/Sin conexión/)).toBeTruthy();
    });

    it('vuelve a pedir /reports cada 5 segundos', async () => {
      await setup();
      await settle();
      const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;
      const initial = count();

      await advance(5000);
      expect(count()).toBe(initial + 1);

      await advance(5000);
      expect(count()).toBe(initial + 2);
    });

    it('limpia el intervalo al desmontar y no vuelve a pedir', async () => {
      const navigation = { navigate: jest.fn(), reset: jest.fn(), setParams: jest.fn() };
      const view = await render(<HomeScreen navigation={navigation} route={{ params: {} }} />);
      await waitFor(() => expect(mockLeafletProps.reports?.length).toBeGreaterThan(0));
      await settle();

      await advance(5000);
      const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;
      const beforeUnmount = count();

      await view.unmount();
      await advance(10000);

      expect(count()).toBe(beforeUnmount);
    });

    it('pausa el polling en segundo plano y lo reanuda al volver', async () => {
      const listeners = [];
      const addSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, cb) => {
        if (event === 'change') listeners.push(cb);
        return { remove: jest.fn() };
      });

      try {
        await setup();
        await settle();
        const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;
        const beforeBackground = count();

        await act(async () => { listeners.forEach((cb) => cb('background')); });
        await advance(10000);
        expect(count()).toBe(beforeBackground);

        await act(async () => { listeners.forEach((cb) => cb('active')); });
        await settle();
        expect(count()).toBe(beforeBackground + 1);
      } finally {
        addSpy.mockRestore();
      }
    });

    it('envía timeout y señal de cancelación en las peticiones del polling', async () => {
      await setup();
      await settle();

      const call = api.get.mock.calls.find(([u]) => u === '/reports');
      expect(call[1].timeout).toBeGreaterThan(0);
      expect(call[1].signal).toBeDefined();
    });

    it('cancela las peticiones en vuelo y descarta su respuesta al pausar', async () => {
      const listeners = [];
      const addSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, cb) => {
        if (event === 'change') listeners.push(cb);
        return { remove: jest.fn() };
      });

      try {
        await setup();
        await settle();
        const ok = api.get.getMockImplementation();
        let resolveLate;
        api.get.mockImplementation((url) => (url === '/reports'
          ? new Promise((resolve) => { resolveLate = resolve; })
          : ok(url)));
        await advance(5000);
        const signal = api.get.mock.calls.filter(([u]) => u === '/reports').pop()[1].signal;

        await act(async () => { listeners.forEach((cb) => cb('background')); });
        expect(signal.aborted).toBe(true);

        const before = mockLeafletProps.reports.map(r => r.id);
        await act(async () => { resolveLate({ data: [] }); });
        expect(mockLeafletProps.reports.map(r => r.id)).toEqual(before);
      } finally {
        addSpy.mockRestore();
      }
    });

    it('tras reanudar, una petición colgada previa no bloquea el refresco', async () => {
      const listeners = [];
      const addSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, cb) => {
        if (event === 'change') listeners.push(cb);
        return { remove: jest.fn() };
      });

      try {
        await setup();
        await settle();
        const ok = api.get.getMockImplementation();
        api.get.mockImplementation((url) => (url === '/reports' ? new Promise(() => {}) : ok(url)));
        await advance(5000);
        const count = () => api.get.mock.calls.filter(([u]) => u === '/reports').length;

        await act(async () => { listeners.forEach((cb) => cb('background')); });
        await act(async () => { listeners.forEach((cb) => cb('active')); });
        const before = count();
        await settle();

        expect(count()).toBe(before);
        api.get.mockImplementation(ok);
        await act(async () => { listeners.forEach((cb) => cb('background')); });
        await act(async () => { listeners.forEach((cb) => cb('active')); });
        await settle();
        expect(count()).toBe(before + 1);
      } finally {
        addSpy.mockRestore();
      }
    });

    it('un fallo antes de pausar no se suma a uno posterior a la reanudación', async () => {
      const listeners = [];
      const addSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, cb) => {
        if (event === 'change') listeners.push(cb);
        return { remove: jest.fn() };
      });

      try {
        await setup();
        await settle();
        const ok = api.get.getMockImplementation();
        failReports();
        await advance(5000);

        await act(async () => { listeners.forEach((cb) => cb('background')); });
        await act(async () => { listeners.forEach((cb) => cb('active')); });
        await settle();

        expect(screen.queryByText(/Sin conexión/)).toBeNull();
        api.get.mockImplementation(ok);
      } finally {
        addSpy.mockRestore();
      }
    });

    it('mantiene el filtro de categoría tras el refresco', async () => {
      await setup();
      await settle();

      await fireEvent.press(screen.getByText('Basura'));
      await settle();
      expect(mockLeafletProps.reports.map(r => r.id)).toEqual([1]);

      await advance(5000);
      expect(mockLeafletProps.reports.map(r => r.id)).toEqual([1]);
    });

    it('no recentra el mapa en cada refresco', async () => {
      await setup();
      await settle();
      mockCenterOn.mockClear();

      await advance(5000);
      await advance(5000);

      expect(mockCenterOn).not.toHaveBeenCalled();
    });
  });

  describe('modo offline', () => {
    it('muestra el aviso sin conexión', async () => {
      mockIsConnected = false;
      await setup();

      expect(await screen.findByText('Sin conexión: los datos pueden estar desactualizados')).toBeTruthy();
    });

    it('al cerrar sesión con reportes sin enviar avisa que se descartarán', async () => {
      const { getPendingCount } = require('../services/offlineQueue');
      getPendingCount.mockResolvedValue(2);
      await AsyncStorage.multiSet([['token', 't'], ['userName', 'Ana'], ['userId', '1']]);

      await setup();
      await screen.findByText('2 reportes pendientes de sincronizar');
      await fireEvent.press(screen.getByText('Salir'));

      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Cerrar sesión',
        expect.stringContaining('Tienes 2 reportes sin enviar en este teléfono. Si sales ahora se descartarán.'),
        expect.any(Array)
      );
    });

    it('muestra la cantidad de reportes pendientes de sincronizar', async () => {
      const { getPendingCount } = require('../services/offlineQueue');
      getPendingCount.mockResolvedValue(2);

      await setup();

      expect(await screen.findByText('2 reportes pendientes de sincronizar')).toBeTruthy();
    });
  });

  describe('novedades', () => {
    it('muestra la campana con no leídas y abre la lista', async () => {
      await AsyncStorage.setItem('notifications', JSON.stringify([
        {
          id: 'n1',
          type: 'status',
          reportId: 1,
          message: 'Tu reporte pasó a "Resuelto".',
          createdAt: '2026-10-06T12:00:00.000Z',
          read: false,
        },
      ]));

      await setup();

      expect(await screen.findByTestId('notifications-badge')).toBeTruthy();
      await fireEvent.press(screen.getByTestId('notifications-button'));
      expect(await screen.findByText('Tu reporte pasó a "Resuelto".')).toBeTruthy();
    });
  });

  describe('admin', () => {
    it('muestra el botón de admin solo para administradores', async () => {
      await AsyncStorage.setItem('isAdmin', '1');
      await setup();

      expect(screen.getByTestId('admin-button')).toBeTruthy();
    });

    it('no muestra el botón de admin para usuarios normales', async () => {
      await setup();

      expect(screen.queryByTestId('admin-button')).toBeNull();
    });
  });

  it('permite combinar varias categorías a la vez', async () => {
    // Se usa una tercera categoría para comprobar que la selección múltiple
    // excluye lo que no está seleccionado.
    const extra = {
      id: 3, description: 'Escombros en la calle', status: 'Pendiente',
      latitude: -41.33, longitude: -73.0, photo_url: null,
      category: { id: 3, name: 'escombros' }, user: { name: 'Caro' },
    };
    api.get.mockImplementation((url) => {
      if (url === '/categories') return Promise.resolve({ data: [...CATEGORIES, { id: 3, name: 'escombros' }] });
      if (url === '/reports') return Promise.resolve({ data: [...REPORTS, extra] });
      if (url === '/reports/heatmap') return Promise.resolve({ data: [] });
      if (url === '/user/reports') return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    await setup();

    // Seleccionar Basura y Aguas: el mapa recibe ambas y no la de escombros
    await fireEvent.press(screen.getByText('Basura'));
    await fireEvent.press(screen.getByText('Aguas'));
    expect(mockLeafletProps.reports.map(r => r.id).sort()).toEqual([1, 2]);

    // Quitar Basura: queda solo Aguas
    await fireEvent.press(screen.getByText('Basura'));
    expect(mockLeafletProps.reports.map(r => r.id)).toEqual([2]);

    // "Todos" limpia la selección y vuelven a verse todos
    await fireEvent.press(screen.getByText('Todos'));
    expect(mockLeafletProps.reports.map(r => r.id).sort()).toEqual([1, 2, 3]);
  });
});
