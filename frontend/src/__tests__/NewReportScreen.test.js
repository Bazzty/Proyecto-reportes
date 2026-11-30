import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CATEGORIES_CACHE_KEY } from '../hooks/useCategories';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import NewReportScreen from '../screens/NewReportScreen';
import api from '../services/api';
import { enqueue } from '../services/offlineQueue';

jest.mock('../services/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('../services/offlineQueue', () => ({
  enqueue: jest.fn(),
  getCurrentOwnerId: jest.fn(async () => '7'),
}));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(),
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async () => ({ uri: 'file:///resized.jpg' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  Accuracy: { High: 4 },
}));

let mockLeafletProps = {};
const mockCenterOn = jest.fn();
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
  { id: 1, name: 'basura', description: 'Residuos sólidos', icon: 'trash-outline' },
  { id: 2, name: 'aguas', description: 'Vertidos líquidos', icon: 'water-outline' },
];

const COORDS_TEXT = 'Lat: -41.31980, Lng: -72.98330';

const grantLocation = () => {
  Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted', canAskAgain: true });
  Location.hasServicesEnabledAsync.mockResolvedValue(true);
  Location.getLastKnownPositionAsync.mockResolvedValue(null);
  Location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: -41.3198, longitude: -72.9833 } });
};

const setup = async () => {
  api.get.mockResolvedValue({ data: CATEGORIES });
  const navigation = { navigate: jest.fn() };
  await render(<NewReportScreen navigation={navigation} />);
  await screen.findByText('basura');
  return navigation;
};

const takePhoto = async () => {
  ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ status: 'granted' });
  ImagePicker.launchCameraAsync.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///photo.jpg' }] });
  await fireEvent.press(screen.getByText('Tomar Foto'));
  await waitFor(() => expect(screen.queryByText('Ninguna imagen seleccionada')).toBeNull());
};

describe('NewReportScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // useCategories guarda las categorías en caché: cada test parte sin la copia del anterior.
    AsyncStorage.removeItem(CATEGORIES_CACHE_KEY);
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    grantLocation();
    Network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
    mockLeafletProps = {};
  });

  const fillForm = async () => {
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Basura en la vereda');
    await fireEvent.press(screen.getByText('aguas'));
  };

  it('carga y muestra las categorías', async () => {
    await setup();
    expect(api.get).toHaveBeenCalledWith('/categories');
    expect(screen.getByText('aguas')).toBeTruthy();
  });

  it('captura la ubicación automáticamente al montar', async () => {
    await setup();
    expect(await screen.findByText(COORDS_TEXT)).toBeTruthy();
    expect(Location.getCurrentPositionAsync).toHaveBeenCalled();
  });

  it('muestra el ícono de cada categoría', async () => {
    await setup();
    expect(screen.getByText('icon:trash-outline')).toBeTruthy();
    expect(screen.getByText('icon:water-outline')).toBeTruthy();
  });

  it('al seleccionar una categoría muestra su descripción', async () => {
    await setup();
    expect(screen.queryByText('Residuos sólidos')).toBeNull();

    await fireEvent.press(screen.getByText('basura'));
    expect(screen.getByText('Residuos sólidos')).toBeTruthy();
  });

  it('sin descripción no muestra la guía y usa un ícono por defecto', async () => {
    api.get.mockResolvedValue({ data: [{ id: 3, name: 'otro', description: null, icon: null }] });
    await render(<NewReportScreen navigation={{ navigate: jest.fn() }} />);
    await screen.findByText('otro');

    await fireEvent.press(screen.getByText('otro'));
    expect(screen.getByText('icon:pricetag-outline')).toBeTruthy();
    expect(screen.queryByText('Residuos sólidos')).toBeNull();
  });

  it('si falla la carga de categorías muestra el error', async () => {
    api.get.mockRejectedValue(new Error('network'));
    await render(<NewReportScreen navigation={{ navigate: jest.fn() }} />);

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith('Error', expect.stringContaining('No se pudieron cargar las categorías'))
    );
  });

  it('valida en orden: foto, descripción y categoría', async () => {
    await setup();
    const submit = () => fireEvent.press(screen.getByText('Enviar Reporte'));

    await submit();
    expect(Alert.alert).toHaveBeenLastCalledWith('Falta foto', 'Debes adjuntar una foto.');

    await takePhoto();
    await submit();
    expect(Alert.alert).toHaveBeenLastCalledWith('Falta descripción', 'Escribe una descripción.');

    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Basura');
    await submit();
    expect(Alert.alert).toHaveBeenLastCalledWith('Falta categoría', 'Selecciona una categoría.');

    expect(api.post).not.toHaveBeenCalled();
  });

  it('bloquea el envío si no hay ubicación', async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: true });
    await setup();
    await takePhoto();
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    expect(Alert.alert).toHaveBeenLastCalledWith('Falta ubicación', 'Espera a que se detecte tu ubicación o elige un punto en el mapa.');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('si el permiso de ubicación se deniega muestra el mensaje y permite reintentar', async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: true });
    await setup();

    expect(await screen.findByText('Permiso de ubicación denegado. Actívalo para continuar.')).toBeTruthy();
    expect(screen.getByText('Reintentar GPS')).toBeTruthy();
  });

  it('si el permiso está denegado permanentemente ofrece abrir Ajustes', async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
    await setup();

    expect(await screen.findByText('Abrir Ajustes')).toBeTruthy();
  });

  it('si el GPS está apagado muestra el mensaje correspondiente', async () => {
    Location.hasServicesEnabledAsync.mockResolvedValue(false);
    await setup();

    expect(await screen.findByText('Activa el GPS de tu dispositivo para continuar.')).toBeTruthy();
  });

  it('permiso de cámara denegado muestra la alerta y no abre la cámara', async () => {
    await setup();
    ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ status: 'denied' });
    await fireEvent.press(screen.getByText('Tomar Foto'));

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith('Permiso denegado', 'Se necesita acceso a la cámara.')
    );
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('permiso de cámara denegado permanentemente indica activar el acceso en Configuración', async () => {
    await setup();
    ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ status: 'denied', canAskAgain: false });
    await fireEvent.press(screen.getByText('Tomar Foto'));

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        'Permiso denegado',
        'Ve a Configuración > Lago en línea y activa el acceso a la cámara.'
      )
    );
  });

  it('si falla el procesamiento de la foto de la cámara avisa en vez de romperse', async () => {
    await setup();
    ImagePicker.requestCameraPermissionsAsync.mockResolvedValue({ status: 'granted' });
    ImagePicker.launchCameraAsync.mockRejectedValue(new Error('boom'));
    await fireEvent.press(screen.getByText('Tomar Foto'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Error', 'No se pudo procesar la foto.'));
  });

  it('si falla la galería avisa en vez de romperse', async () => {
    await setup();
    ImagePicker.requestMediaLibraryPermissionsAsync.mockResolvedValue({ status: 'granted' });
    ImagePicker.launchImageLibraryAsync.mockRejectedValue(new Error('boom'));
    await fireEvent.press(screen.getByText('Galería'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Error', 'No se pudo procesar la foto.'));
  });

  it('envía la descripción sin espacios sobrantes (online y en la cola offline)', async () => {
    api.post.mockResolvedValue({ data: { id: 10 } });
    await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), '  Basura en la vereda  ');
    await fireEvent.press(screen.getByText('aguas'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1].get('description')).toBe('Basura en la vereda');
  });

  it('sin conexión encola la descripción recortada', async () => {
    Network.getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), '  Basura en la vereda  ');
    await fireEvent.press(screen.getByText('aguas'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(enqueue.mock.calls[0][0].description).toBe('Basura en la vereda');
  });

  it('con todo completo envía el reporte como multipart y navega a Home', async () => {
    api.post.mockResolvedValue({ data: { id: 10 } });
    const navigation = await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Basura en la vereda');
    await fireEvent.press(screen.getByText('aguas'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const [url, form, config] = api.post.mock.calls[0];
    expect(url).toBe('/reports');
    expect(config.headers['Content-Type']).toBe('multipart/form-data');

    expect(form.get('description')).toBe('Basura en la vereda');
    expect(form.get('latitude')).toBe('-41.3198');
    expect(form.get('longitude')).toBe('-72.9833');
    expect(form.get('category_id')).toBe('2');
    expect(form.get('photo')).toBeTruthy();

    // El botón "OK" de la alerta de éxito navega a Home con el reporte nuevo
    const [title, , buttons] = Alert.alert.mock.calls.at(-1);
    expect(title).toBe('¡Éxito!');
    buttons[0].onPress();
    expect(navigation.navigate).toHaveBeenCalledWith('Home', { newReport: { id: 10 } });
  });

  it('si el reporte queda pendiente avisa que aparecerá en el mapa al validarse', async () => {
    api.post.mockResolvedValue({ data: { id: 11, validation_status: 'pendiente' } });
    await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Basura en la vereda');
    await fireEvent.press(screen.getByText('aguas'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const [title, message] = Alert.alert.mock.calls.at(-1);
    expect(title).toBe('¡Éxito!');
    expect(message).toMatch(/cuando un administrador lo valide/);
  });

  it('si el backend devuelve un 422 muestra el primer error de validación', async () => {
    api.post.mockRejectedValue({ response: { data: { errors: { photo: ['La foto es muy pesada.'] } } } });
    await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);
    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Algo');
    await fireEvent.press(screen.getByText('basura'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Error', 'La foto es muy pesada.'));
  });

  it('sin conexión guarda el reporte en la cola y navega a Home', async () => {
    Network.getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    const navigation = await setup();
    await fillForm();
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(api.post).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
      description: 'Basura en la vereda',
      categoryId: 2,
      photoUri: 'file:///resized.jpg',
    }));

    const [title, , buttons] = Alert.alert.mock.calls.at(-1);
    expect(title).toBe('Guardado sin conexión');
    buttons[0].onPress();
    expect(navigation.navigate).toHaveBeenCalledWith('Home');
  });

  it('dos toques seguidos sin conexión encolan una sola vez', async () => {
    Network.getNetworkStateAsync.mockResolvedValue({ isConnected: false, isInternetReachable: false });
    enqueue.mockImplementationOnce(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
    await setup();
    await fillForm();
    const button = screen.getByText('Enviar Reporte');
    await fireEvent.press(button);
    await fireEvent.press(button);

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Guardado sin conexión', expect.any(String), expect.any(Array)));
    expect(enqueue).toHaveBeenCalledTimes(1);
    // Espera a que el botón se libere para no dejar estado pendiente entre tests.
    await screen.findByText('Enviar Reporte');
  });

  it('si el envío falla por red guarda el reporte en la cola', async () => {
    api.post.mockRejectedValue(new Error('Network Error'));
    await setup();
    await fillForm();
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(Alert.alert).toHaveBeenCalledWith('Guardado sin conexión', expect.any(String), expect.any(Array));
  });

  it('si la sesión venció al enviar (401) guarda el reporte en la cola a nombre de quien lo creó', async () => {
    api.post.mockRejectedValue({ response: { status: 401, data: { message: 'No autenticado.' } } });
    await setup();
    await fillForm();
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ ownerId: '7', description: 'Basura en la vereda' }));
    expect(Alert.alert).toHaveBeenCalledWith('Sesión vencida', expect.any(String), expect.any(Array));
  });

  it('sin conexión usa las categorías guardadas y no avisa error', async () => {
    await AsyncStorage.setItem(CATEGORIES_CACHE_KEY, JSON.stringify(CATEGORIES));
    api.get.mockRejectedValue(new Error('network'));
    await render(<NewReportScreen navigation={{ navigate: jest.fn() }} />);

    expect(await screen.findByText('aguas')).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('al cargar categorías del servidor las guarda para usarlas sin conexión', async () => {
    await setup();
    await waitFor(async () =>
      expect(JSON.parse(await AsyncStorage.getItem(CATEGORIES_CACHE_KEY))).toEqual(CATEGORIES)
    );
  });

  it('asigna la foto recuperada tras reiniciar la app aunque se limpie el parámetro', async () => {
    api.get.mockResolvedValue({ data: CATEGORIES });
    // La conversión a JPEG termina después del nuevo render que provoca setParams (como en el teléfono).
    require('expo-image-manipulator').manipulateAsync.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({ uri: 'file:///resized.jpg' }), 50))
    );
    const navigation = { navigate: jest.fn(), setParams: jest.fn() };
    const view = await render(
      <NewReportScreen navigation={navigation} route={{ params: { pendingPhoto: { uri: 'file:///recuperada.jpg' } } }} />
    );
    // Como React Navigation tras setParams: la pantalla vuelve a renderizar ya sin pendingPhoto.
    await view.rerender(<NewReportScreen navigation={navigation} route={{ params: {} }} />);

    await waitFor(() => expect(screen.queryByText('Ninguna imagen seleccionada')).toBeNull());
    expect(navigation.setParams).toHaveBeenCalledWith({ pendingPhoto: undefined });
  });

  it('permite elegir la ubicación en el mapa y usa esas coordenadas', async () => {
    api.post.mockResolvedValue({ data: { id: 20 } });
    await setup();
    await takePhoto();
    await screen.findByText(COORDS_TEXT);

    await fireEvent.press(screen.getByText('Elegir ubicación en el mapa'));
    mockLeafletProps.onPick({ latitude: -41.5, longitude: -73.1 });
    await fireEvent.press(screen.getByText('Confirmar'));

    await fireEvent.changeText(screen.getByPlaceholderText('Ej. Basura acumulada en la esquina...'), 'Manual');
    await fireEvent.press(screen.getByText('aguas'));
    await fireEvent.press(screen.getByText('Enviar Reporte'));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const [, form] = api.post.mock.calls[0];
    expect(form.get('latitude')).toBe('-41.5');
    expect(form.get('longitude')).toBe('-73.1');
  });
});
