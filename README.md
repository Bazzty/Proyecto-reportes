<div align="center">

# 🌊 Lago en Línea

**Reportes ambientales ciudadanos con foto, GPS y mapa de calor.**

Si ves basura, escombros o aguas contaminadas, lo fotografías, la app toma la ubicación<br>
y el reporte llega al mapa una vez validado por un administrador.

![Laravel](https://img.shields.io/badge/Laravel-12-FF2D20?logo=laravel&logoColor=white)
![React Native](https://img.shields.io/badge/React_Native-Expo_SDK_58-000020?logo=expo&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-4479A1?logo=mysql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)

</div>

## 📱 La app

| Mapa y marcadores | Mapa de calor | Nuevo reporte | Mis reportes |
|:---:|:---:|:---:|:---:|
| <img src="docs/img/mapa.jpg" width="200" alt="Mapa con marcadores y filtros"> | <img src="docs/img/calor.jpg" width="200" alt="Mapa de calor"> | <img src="docs/img/nuevo-reporte.jpg" width="200" alt="Formulario de nuevo reporte"> | <img src="docs/img/mis-reportes.jpg" width="200" alt="Lista de mis reportes"> |
| **Inicio de sesión** | **Detalle** | **Panel de administración** | **Ayuda** |
| <img src="docs/img/login.jpg" width="200" alt="Inicio de sesión"> | <img src="docs/img/detalle.jpg" width="200" alt="Detalle de un reporte"> | <img src="docs/img/admin.jpg" width="200" alt="Revisión de reportes"> | <img src="docs/img/ayuda.jpg" width="200" alt="Pantalla de ayuda"> |

## ✨ Funcionalidades

**Ciudadanos**
- Reportes con foto (cámara o galería), ubicación GPS o elegida en el mapa, categoría y descripción
- Categorías: basura, escombros, aguas y otro
- Mapa con marcadores, mapa de calor por foco o por zona y filtros por categoría
- Botón "Yo también lo vi" y comentarios en cada reporte
- Modo sin conexión: el reporte se guarda en el teléfono y se envía al volver la señal
- Avisos cuando cambia el estado de tus reportes
- Modo invitado de solo lectura

**Administradores**
- Validar o rechazar (con motivo) los reportes recibidos
- Cambiar el estado: Pendiente, En Progreso o Resuelto
- Buscar, filtrar y revisar el historial

## 🏗️ Arquitectura

```
App React Native (Expo)  ──HTTP(S)──▶  Nginx  ──▶  Laravel 12 (PHP-FPM)  ──▶  MySQL
```

La API es JSON puro con autenticación por token (Sanctum). El mapa usa Leaflet con tiles de Esri, así que **no requiere API key de Google Maps**.

| Carpeta | Contenido |
|---|---|
| `backend/` | API REST en Laravel 12 y Docker Compose |
| `frontend/` | App móvil React Native (Expo) |
| `docs/` | [Contrato de la API](docs/API.md) y [guía de despliegue](docs/DEPLOY.md) |

## 🚀 Puesta en marcha

**Requisitos:** [Docker Desktop](https://www.docker.com/), [Node.js 22.13+](https://nodejs.org/) y [Expo Go](https://expo.dev/go) (SDK 58) en el teléfono.

### 1. Backend

```bash
cp backend/.env.example backend/.env
```

Completa `DB_PASSWORD` y `DB_ROOT_PASSWORD` en `backend/.env` y luego:

```bash
cd backend
docker compose up -d --build
docker compose exec app composer install
docker compose exec app php artisan key:generate
docker compose exec app php artisan migrate
docker compose exec app php artisan storage:link
docker compose exec app php artisan db:seed
```

`db:seed` carga categorías y zonas; fuera de producción agrega además usuarios y reportes de demo.

| Servicio | URL |
|---|---|
| API | http://localhost:8000/api |
| phpMyAdmin | http://localhost:8080 |

### 2. App móvil

Crea `frontend/.env` con la IP local de tu computador:

```env
EXPO_PUBLIC_API_URL=http://192.168.X.X:8000/api
```

```bash
cd frontend
npm install
npx expo start
```

Escanea el QR con Expo Go, con el teléfono y el computador en la misma red.

| Comando | Backend que usa |
|---|---|
| `npx expo start` | El de `frontend/.env` (desarrollo) |
| `npm run start:azure` | El servidor desplegado (URL de `eas.json`); los datos quedan en producción |
| `npx eas-cli build -p android --profile preview` | Genera el APK contra el servidor desplegado |

### Usuarios de demo

Todos usan la contraseña `password` y solo existen fuera de producción.

| Email | Rol |
|---|---|
| bastian@demo.cl | Administrador |
| catalina@demo.cl · oskar@demo.cl · alonso@demo.cl | Usuario |

Para dar (o quitar con `--revoke`) el rol de administrador a un usuario registrado:

```bash
docker compose exec app php artisan user:admin correo@ejemplo.cl
```

## ♻️ Reutilizar en tu ciudad

| Qué cambiar | Dónde |
|---|---|
| Centro inicial del mapa | `frontend/src/components/leafletMapHtml.js` |
| Zonas del mapa de calor (GeoJSON) | `backend/database/data/zones.geojson`, luego `php artisan db:seed --class=ZoneSeeder` |
| Categorías | `backend/database/seeders/CategorySeeder.php` |
| Correo de soporte | `frontend/src/screens/AyudaScreen.js` |
| Nombre, íconos y proyecto de Expo/EAS | `frontend/app.json` |
| URL del backend para el APK | `frontend/eas.json` |
| Dominio de producción | `APP_DOMAIN` en `backend/.env` ([guía](docs/DEPLOY.md)) |

## 🧪 Pruebas y estilo

```bash
cd backend
docker compose exec app php artisan test
docker compose exec app vendor/bin/pint --test
```

```bash
cd frontend
npm run lint
npm test
```

## 🤝 Contribuir

`main` ← `develop` ← `feat/*`. Cada cambio entra por Pull Request hacia `develop`, con commits prefijados (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`, `style:`, `ci:`).

## 👥 Equipo principal

<table>
  <tr>
    <td align="center" width="200"><a href="https://github.com/Bazzty"><img src="https://github.com/Bazzty.png" width="100" alt=""><br><b>Bastian Contreras</b></a><br>Líder · Backend y arquitectura</td>
    <td align="center" width="200"><a href="https://github.com/OskarRehbein"><img src="https://github.com/OskarRehbein.png" width="100" alt=""><br><b>Oskar Rehbein</b></a><br>Nuevo reporte, cámara y GPS</td>
    <td align="center" width="200"><a href="https://github.com/matiasmoraga337-bit"><img src="https://github.com/matiasmoraga337-bit.png" width="100" alt=""><br><b>Matías Moraga</b></a><br>Mapa, heatmap y administración</td>
    <td align="center" width="200"><a href="https://github.com/Newt90xz"><img src="https://github.com/Newt90xz.png" width="100" alt=""><br><b>Alonso Cárdenas</b></a><br>Sesión, Expo y despliegue</td>
  </tr>
</table>
