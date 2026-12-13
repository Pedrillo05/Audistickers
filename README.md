# Audistickers · Creador de stickers sonoros para Android

Aplicación Android que crea **stickers animados con audio** (WebP animado +
Ogg/Opus) **totalmente en el teléfono**, sin subir nada a un servidor. Incluye
un asistente por pasos, biblioteca local y envío experimental por WhatsApp Web.

**Repositorio:** <https://github.com/Pedrillo05/Audistickers>

**Autor:** Who'sPedro (Pedrillo05) · <https://github.com/Pedrillo05>

> **Aviso importante:** Audistickers **no está afiliada, asociada ni respaldada
> por WhatsApp LLC ni por Meta Platforms, Inc.** «WhatsApp» es una marca de sus
> respectivos propietarios. Las funciones de envío son experimentales y pueden
> dejar de funcionar cuando WhatsApp cambie su interfaz.

---

## Características

- **Asistente de 5 pasos:** Fuente → Audio → Estilo → Revisar → Enviar.
- **Fuente:** video (MP4/WebM/MOV) o imagen (JPG/PNG/GIF), encuadre 1:1 con
  pellizco y arrastre, línea temporal y duración de 1 a 10 s.
- **Audio:** pista original del video, archivo de audio (MP3/M4A/WAV/OGG) o
  grabación con el micrófono; volumen, normalización, fades y sincronía.
- **Estilo:** texto sobre el sticker, forma (cuadrado/redondeado/circular),
  filtro, y metadatos EXIF del paquete (App · Creador · Nota) que aparecen al
  tocar el sticker en WhatsApp. **El sticker no lleva texto dibujado por la
  app más allá del texto que tú escribes.**
- **Creación local:** FFmpeg compilado a WebAssembly corre dentro de la app;
  el WebP se ajusta solo hasta caber en el límite de 1 MB de WhatsApp.
- **Biblioteca local:** guardar, ver, reenviar y borrar stickers en el
  almacenamiento interno.
- **Envío experimental:** guarda el sticker en tu chat «Tú» mediante WhatsApp
  Web en segundo plano (sin teclado y sin navegar a otras páginas). También
  hay descarga directa y compartir por otras apps.
- **Ajustes:** paquete por defecto, calidad y tamaño máximo de salida,
  vinculación de WhatsApp, borrado de biblioteca/caché, licencias y política
  de privacidad.

## Capturas

Así se ve el asistente por pasos, en orden de flujo:

**1 · Fuente** — elegir el clip, encuadre 1:1 (rellenar/ajustar), línea
temporal para buscar el momento y duración del sticker.

![Paso 1 · Fuente: elegir el clip con encuadre 1:1, línea temporal para buscar el momento y duración del sticker](docs/screenshots/01-fuente.jpg)

**2 · Audio** — origen del sonido (audio original del video o archivo
externo) con las opciones avanzadas de procesado y sincronía.

![Paso 2 · Audio: selector de sonido del sticker con audio original del video y bloque avanzado de procesado y sincronía](docs/screenshots/02-audio.jpg)

**3 · Estilo** — texto opcional sobre el sticker, forma, filtro y el bloque
Avanzado con los metadatos que WhatsApp muestra al tocar el sticker.

![Paso 3 · Estilo: texto sobre el sticker, forma y filtro, y metadatos del sticker en el bloque Avanzado](docs/screenshots/03-estilo.jpg)

## Compilación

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

La firma **no** vive en el repositorio. Crea una vez `keystore.properties`
en la raíz del proyecto (está en `.gitignore`) con:

```properties
storeFile=keystore/audistickers-release.jks
storePassword=TU_CONTRASEÑA
keyAlias=audistickers
keyPassword=TU_CONTRASEÑA
```

Genera el keystore (guárdalo y respáldalo fuera del repo; **si lo pierdes no
podrás actualizar la app en Play Store**):

```bash
keytool -genkeypair -v -keystore keystore/audistickers-release.jks \
  -alias audistickers -keyalg RSA -keysize 2048 -validity 10000
```

Si `keystore.properties` no existe, `assembleRelease` compila sin firmar.

## Estructura

```
app/src/main/assets/        Creador móvil (HTML/CSS/JS) + motor FFmpeg wasm
  mobile.html / .css / .js  Asistente por pasos
  webp-exif.js              Lectura/escritura de metadatos EXIF del WebP
  wa-bridge.js              Inserción del sticker en WhatsApp Web
  vendor/ffmpeg/            @ffmpeg/ffmpeg + @ffmpeg/core (wasm)
app/src/main/java/.../      MainActivity, WhatsAppActivity, WhatsAppWebManager
app/src/main/res/           Icono adaptativo y estilos
```

## Privacidad

- Todo el procesamiento de video y audio es **local**; no hay servidores,
  analítica, cuentas ni telemetría.
- La única conexión de red de la interfaz del creador es con el propio
  WebView local; WhatsApp Web (pantalla de vinculación/envío) se conecta a
  `web.whatsapp.com` con tu propia sesión.
- Ajustes → Almacenamiento permite borrar la biblioteca y la caché.

Detalle completo en **Ajustes → Acerca de → Política de privacidad**.

## Agradecimientos

- **Who'sPedro** — idea, dirección, pruebas y decisiones de producto.
- **ChatGPT** — idea inicial y logo.
- **Manus** — código base de la extensión original.
- **Antigravity** — firma en metadatos del sticker.
- **Claude** — planificación, revisión de diseño, auditoría y redacción de prompts.
- **OpenCode** — versión móvil y auditoría.

## Licencia

Código original: **GNU GPL v3** (ver [LICENSE](LICENSE)).

Los componentes de terceros y sus licencias (FFmpeg GPL-2.0-or-later,
@ffmpeg/ffmpeg MIT, AndroidX Apache-2.0, etc.) están en [NOTICE](NOTICE).

## Limitaciones conocidas

- El envío por WhatsApp Web es **experimental**: depende de la interfaz de
  WhatsApp Web y puede romperse sin aviso.
- El límite de 1 MB por sticker es una restricción de WhatsApp.
- No hay verificación automática en dispositivo emulado; las pruebas reales
  se hacen en un teléfono físico.
