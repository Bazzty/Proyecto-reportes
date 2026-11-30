// Publica una actualización OTA (EAS Update) para los APK instalados del canal `preview`.
// Uso: npm run update:preview -- --message "descripción"
//
// EXPO_PUBLIC_* se incrusta en el bundle al publicar: si se publicara sin la variable, Expo usaría
// la IP de tu .env y todos los APK quedarían apuntando a tu computador. Por eso la URL se toma
// siempre del perfil `preview` de eas.json, la misma con la que se compiló el APK.
//
// La OTA llega a todos los APK instalados, así que solo se publica desde `develop` (la rama
// desplegada, ver docs/DEPLOY.md) y sin cambios sin commitear. Para una excepción puntual:
// UPDATE_ANY_BRANCH=1 npm run update:preview -- --message "..."
const { spawnSync, execFileSync } = require('child_process');
const eas = require('../eas.json');

const PUBLISH_BRANCH = 'develop';

const args = process.argv.slice(2);
if (!args.includes('--message') && !args.some((a) => a.startsWith('--message='))) {
  console.error('Falta el mensaje. Uso: npm run update:preview -- --message "descripción"');
  process.exit(1);
}

const git = (...gitArgs) => execFileSync('git', gitArgs, { encoding: 'utf8' }).trim();

if (process.env.UPDATE_ANY_BRANCH !== '1') {
  let branch;
  let dirty;
  try {
    branch = git('rev-parse', '--abbrev-ref', 'HEAD');
    dirty = git('status', '--porcelain', '--untracked-files=no');
  } catch {
    console.error('No se pudo leer el estado de git; corre el script dentro del repositorio.');
    process.exit(1);
  }
  if (branch !== PUBLISH_BRANCH) {
    console.error(`Estás en "${branch}". Las OTA solo se publican desde "${PUBLISH_BRANCH}" (llegan a todos los APK).`);
    process.exit(1);
  }
  if (dirty) {
    console.error('Hay cambios sin commitear: se publicarían en la OTA sin estar en el repositorio.\n' + dirty);
    process.exit(1);
  }
}

const apiUrl = eas.build.preview.env.EXPO_PUBLIC_API_URL;
console.log(`\n→ Publicando en el canal preview con backend: ${apiUrl}\n`);

// En Windows `npx` es un .cmd y solo se puede lanzar a través de cmd.exe (shell). Node junta los
// argumentos con espacios sin comillas, así que se citan aquí: si no, "--message arreglo login" llega
// partido y un `&` en el mensaje ejecutaría otro comando. Dentro de comillas, & | < > ^ son texto
// literal para cmd; una comilla doble cerraría la cita, así que se cambia por una simple.
const isWindows = process.platform === 'win32';
const quoteForCmd = (arg) => {
  if (/^[\w\-.=:/@]+$/.test(arg)) return arg;
  // Una barra invertida final escaparía la comilla de cierre: se duplica.
  return `"${arg.replace(/"/g, "'").replace(/(\\+)$/, '$1$1')}"`;
};

const easArgs = ['eas-cli', 'update', '--channel', 'preview', '--environment', 'preview', '--platform', 'android', ...args];

// Solo hay APK (Android); los iPhone usan Expo Go y no reciben estas actualizaciones.
const result = spawnSync(
  'npx',
  isWindows ? easArgs.map(quoteForCmd) : easArgs,
  {
    stdio: 'inherit',
    env: { ...process.env, EXPO_PUBLIC_API_URL: apiUrl },
    shell: isWindows,
  },
);
process.exit(result.status ?? 1);
