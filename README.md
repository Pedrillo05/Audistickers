<p align="center">
  <img src="app/src/main/assets/audistickers-logo.jpg" alt="Audistickers" width="200">
</p>

<h1 align="center">Audistickers</h1>

<h3 align="center">Creador de stickers sonoros para Android</h3>

<p align="center">
  <a href="https://github.com/Pedrillo05/Audistickers/releases/latest"><img src="https://img.shields.io/github/v/release/Pedrillo05/Audistickers?style=flat&logo=github&label=Release&color=brightgreen" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Pedrillo05/Audistickers?style=flat&logo=gnu&label=Licencia&color=blue" alt="Licencia GPL-3.0"></a>
  <a href="https://github.com/Pedrillo05/Audistickers/stargazers"><img src="https://img.shields.io/github/stars/Pedrillo05/Audistickers?style=flat&logo=github&label=Stars" alt="Stars"></a>
  <a href="https://github.com/Pedrillo05/Audistickers"><img src="https://img.shields.io/badge/platform-Android-3DDC84?style=flat&logo=android&logoColor=white" alt="Android"></a>
  <a href="https://github.com/Pedrillo05/Audistickers"><img src="https://img.shields.io/badge/100%25_local-sin_servidores-ff69b4?style=flat" alt="Procesamiento local"></a>
</p>

---

Aplicación Android que crea **stickers animados con audio** (WebP animado + Ogg/Opus) **totalmente en el teléfono**, sin subir nada a un servidor. Incluye un asistente por pasos, biblioteca local y envío experimental por WhatsApp Web.

**Repositorio:** <https://github.com/Pedrillo05/Audistickers> · **Autor:** Who'sPedro (Pedrillo05)

## 📱 Capturas

<p align="center">
  <img src="docs/screenshots/01-fuente.jpg" alt="Paso 1 · Fuente" width="19%">
  <img src="docs/screenshots/02-audio.jpg" alt="Paso 2 · Audio" width="19%">
  <img src="docs/screenshots/03-estilo.jpg" alt="Paso 3 · Estilo" width="19%">
  <img src="docs/screenshots/04-revisar.jpg" alt="Paso 4 · Revisar" width="19%">
  <img src="docs/screenshots/05-enviar.jpg" alt="Paso 5 · Enviar" width="19%">
</p>

Así se ve el asistente por pasos, en orden de flujo:

- **1 · Fuente** — elegir el clip, encuadre 1:1 (rellenar/ajustar), línea temporal para buscar el momento y duración del sticker.
- **2 · Audio** — origen del sonido (audio original del video o archivo externo) con las opciones avanzadas de procesado y sincronía.
- **3 · Estilo** — texto opcional sobre el sticker, forma, filtro y el bloque Avanzado con los metadatos que WhatsApp muestra al tocar el sticker.
- **4 · Revisar** — vista previa del sticker terminado: reproducción del audio, descargas WebP/Ogg y biblioteca antes de enviar.
- **5 · Enviar** — envío experimental por WhatsApp Web con las fases Preparando → Enviando → Listo y confirmación en el chat «Tú».

## 📖 Características

- **Asistente de 5 pasos:** Fuente → Audio → Estilo → Revisar → Enviar.
- **Fuente:** video (MP4/WebM/MOV) o imagen (JPG/PNG/GIF), encuadre 1:1 con pellizco y arrastre, línea temporal y duración de 1 a 10 s.
- **Audio:** pista original del video, archivo de audio (MP3/M4A/WAV/OGG) o grabación con el micrófono; volumen, normalización, fades y sincronía.
- **Estilo:** texto sobre el sticker, forma (cuadrado/redondeado/circular), filtro, y metadatos EXIF del paquete (App · Creador · Nota) que aparecen al tocar el sticker en WhatsApp.
- **Creación local:** FFmpeg compilado a WebAssembly corre dentro de la app; el WebP se ajusta solo hasta caber en el límite de 1 MB de WhatsApp.
- **Biblioteca local:** guardar, ver, reenviar y borrar stickers en el almacenamiento interno.
- **Envío experimental:** guarda el sticker en tu chat «Tú» mediante WhatsApp Web en segundo plano (sin teclado y sin navegar a otras páginas). También hay descarga directa y compartir por otras apps.
- **Compartir desde otras apps:** Aparece en el menú **Compartir** de Android (TikTok, galería, gestor de archivos…): el video, la imagen o el audio compartido se abre en el paso 1 (hasta 80 MB, sin permisos nuevos). Un enlace compartido se **descarga en el flavor full** (TikTok y sitios compatibles con yt-dlp); en el flavor lite muestra un aviso.
- **Ajustes:** paquete por defecto, calidad y tamaño máximo de salida, vinculación de WhatsApp, borrado de biblioteca/caché, licencias y política de privacidad.
- **Sin cuentas, sin analítica, sin telemetría:** todo el procesamiento ocurre en tu dispositivo.

## 🚀 Instalación rápida

Hay dos versiones en la sección *Activos* del
[release v0.5.2](https://github.com/Pedrillo05/Audistickers/releases/tag/v0.5.2):

- **`Audistickers-v0.5.2-lite.apk`** (≈ 13 MB) — la app ligera de siempre:
  los enlaces compartidos solo muestran un aviso.
- **`Audistickers-v0.5.2-full.apk`** (≈ 32 MB, solo **arm64-v8a**) — añade el
  **descargador de enlaces** (yt-dlp): al compartir un enlace de TikTok (u
  otro sitio compatible) el video se descarga y se abre en el paso 1.

1. Descarga el APK que prefieras desde la sección *Activos* del release.
2. Transfiérelo al teléfono (o ábrelo desde el navegador del dispositivo).
3. Si Android lo pide, permite la **instalación de aplicaciones de orígenes
   desconocidos** para el gestor que lo abra.
4. Confirma. La app no pide cuenta; solo pide micrófono (si grabas audio) e
   internet (motor FFmpeg local, WhatsApp Web y, en full, el descargador).

| Archivo | SHA-256 |
|---|---|
| `Audistickers-v0.5.2-lite.apk` | `f00a810679fdfc277e565a245513a072d37bb23b422b3f8e80d27b95990dcbe1` |
| `Audistickers-v0.5.2-full.apk` | `7040b9541ded19f581a0b975dd938af51ca579f583f0809d68b0cfed949c45a7` |

## ⚠️ Aviso

> Audistickers **no está afiliada, asociada ni respaldada por WhatsApp LLC ni por Meta Platforms, Inc.** «WhatsApp» es una marca de sus respectivos propietarios. Las funciones de envío son experimentales y pueden dejar de funcionar cuando WhatsApp cambie su interfaz.

## 🔒 Privacidad

- Todo el procesamiento de video y audio es **local**; no hay servidores, analítica, cuentas ni telemetría.
- La única conexión de red de la interfaz del creador es con el propio WebView local; WhatsApp Web (pantalla de vinculación/envío) se conecta a `web.whatsapp.com` con tu propia sesión.
- Un archivo que compartes desde otra app se copia **temporalmente a la caché** de la app para abrirlo en el paso 1 y no sale del teléfono. Los enlaces compartidos **solo muestran un aviso** en el flavor lite; en el flavor full se **descargan directamente desde el sitio de origen** (sin servidores intermedios de Audistickers, máximo 80 MB) y la copia se borra igual con Ajustes → Almacenamiento.
- Ajustes → Almacenamiento permite borrar la biblioteca y la caché.

Detalle completo en **Ajustes → Acerca de → Política de privacidad**.

## 🛠️ Compilación

Requisitos:

- JDK 17 (`JAVA_HOME` apuntando a un JDK 17)
- Android SDK con `build-tools` y platform android-36
- Gradle se usa desde el wrapper incluido (`./gradlew`)

```bash
# APK de depuración (para probar en el teléfono)
./gradlew assembleDebug
# Salida: app/build/outputs/apk/debug/app-debug.apk

# APK de release firmado
./gradlew assembleRelease
# Salida: app/build/outputs/apk/release/app-release.apk
```

### Firma de release (keystore)

La firma **no** vive en el repositorio. Crea una vez `keystore.properties` en la raíz del proyecto (está en `.gitignore`) con:

```properties
storeFile=keystore/audistickers-release.jks
storePassword=TU_CONTRASEÑA
keyAlias=audistickers
keyPassword=TU_CONTRASEÑA
```

Genera el keystore (guárdalo y respáldalo fuera del repo; **si lo pierdes no podrás actualizar la app en Play Store**):

```bash
keytool -genkeypair -v -keystore keystore/audistickers-release.jks \
  -alias audistickers -keyalg RSA -keysize 2048 -validity 10000
```

Si `keystore.properties` no existe, `assembleRelease` compila sin firmar.

## 📂 Estructura

```
app/src/main/assets/        Creador móvil (HTML/CSS/JS) + motor FFmpeg wasm
  mobile.html / .css / .js  Asistente por pasos
  webp-exif.js              Lectura/escritura de metadatos EXIF del WebP
  wa-bridge.js              Inserción del sticker en WhatsApp Web
  vendor/ffmpeg/            @ffmpeg/ffmpeg + @ffmpeg/core (wasm)
app/src/main/java/.../      MainActivity, WhatsAppActivity, WhatsAppWebManager, DiagLog
app/src/full/java/.../      LinkDownloader real (yt-dlp vía youtubedl-android)
app/src/lite/java/.../      LinkDownloader aviso (sin descarga)
app/src/main/res/           Icono adaptativo y estilos
```

## 🤝 Contribuir

¡Las contribuciones son bienvenidas! Antes de enviar una issue o pull request, lee [CONTRIBUTING.md](CONTRIBUTING.md) para las instrucciones y directrices, y nuestro [Código de Conducta](CODE_OF_CONDUCT.md).

Los cambios se documentan en [CHANGELOG.md](CHANGELOG.md).

## ⭐️ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Pedrillo05/Audistickers&type=Date)](https://star-history.com/#Pedrillo05/Audistickers&Date)

## 🧱 Créditos

Audistickers fue creada por **Who'sPedro** (Pedrillo05) — idea, dirección, pruebas y decisiones de producto.

Contribuciones:

- **ChatGPT** — idea inicial y logo.
- **Manus** — código base de la extensión original.
- **OpenCode** — versión móvil y auditoría.
- **Claude** — planificación, revisión de diseño, auditoría y redacción de prompts.

## 📃 Licencia

[![GitHub](https://img.shields.io/github/license/Pedrillo05/Audistickers?style=for-the-badge&logo=gnu&label=GPL-3.0)](LICENSE)

Código original: **GNU GPL v3** (ver [LICENSE](LICENSE)).

Los componentes de terceros y sus licencias (FFmpeg GPL-2.0-or-later, @ffmpeg/ffmpeg MIT, AndroidX Apache-2.0, etc.) están en [NOTICE](NOTICE).

## 🐛 Limitaciones conocidas

- El envío por WhatsApp Web es **experimental**: depende de la interfaz de WhatsApp Web y puede romperse sin aviso.
- El límite de 1 MB por sticker es una restricción de WhatsApp.
- **Compartir desde otras apps** abre archivos (video/imagen/audio) hasta 80 MB. En el flavor **full**, compartir un **enlace** (TikTok, etc.) lo descarga con yt-dlp y lo abre en el paso 1; en el flavor **lite** solo se muestra un aviso. El flavor full solo existe para **arm64-v8a** y no incluye ffmpeg nativo: los sitios que exigen fusionar pistas separadas (p. ej. YouTube) fallan con el error de yt-dlp. Si prefieres el archivo directo, guarda el video en la galería y compártelo desde ahí (funciona en ambos flavors).
- No hay verificación automática en dispositivo emulado; las pruebas reales se hacen en un teléfono físico.
