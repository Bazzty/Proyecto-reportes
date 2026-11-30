import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../services/api';
import useNetworkStatus from './useNetworkStatus';

export const CATEGORIES_CACHE_KEY = 'categoriesCache';

const readCache = async () => {
  try {
    const parsed = JSON.parse((await AsyncStorage.getItem(CATEGORIES_CACHE_KEY)) || 'null');
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

// Categorías para los formularios y filtros. Se guardan en caché para poder crear un reporte sin
// conexión (el caso de la cola offline): primero se muestra la copia guardada y luego se refresca.
// Si no hay red ni copia, se reintenta al volver la conexión. onError solo se llama cuando no hay
// ninguna categoría que mostrar; debe ser estable (definido fuera del componente).
export default function useCategories(onError) {
  const [categories, setCategories] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const { isConnected } = useNetworkStatus();

  useEffect(() => {
    // Ya hay datos frescos del servidor: no se vuelve a pedir en cada cambio de red.
    if (loaded) return undefined;
    let cancelled = false;

    (async () => {
      const cached = await readCache();
      if (!cancelled && cached) setCategories((prev) => (prev.length ? prev : cached));

      try {
        const res = await api.get('/categories');
        if (cancelled || !Array.isArray(res.data)) return;
        setCategories(res.data);
        setLoaded(true);
        AsyncStorage.setItem(CATEGORIES_CACHE_KEY, JSON.stringify(res.data)).catch(() => {});
      } catch {
        if (!cancelled && !cached) onError?.();
      }
    })();

    return () => { cancelled = true; };
  }, [onError, isConnected, loaded]);

  return categories;
}
