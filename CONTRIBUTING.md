# Contribuyendo a Audistickers

¡Gracias por tu interés en mejorar Audistickers! Este documento explica cómo reportar errores, pedir mejoras y enviar cambios.

## 🐛 Reportar errores

Abre una [issue](https://github.com/Pedrillo05/Audistickers/issues) con:

- **Versión de la app** (Ajustes → Acerca de).
- **Versión de Android** y modelo de dispositivo.
- **Pasos para reproducir** el problema.
- **Comportamiento esperado** vs. el comportamiento real.
- **Capturas o logs** si están disponibles.

> Nota: el envío por WhatsApp Web es **experimental** y depende de la interfaz de WhatsApp Web. Los fallos de envío deben indicar si el resto del flujo (creación y guardado del sticker) funcionó correctamente.

## 💡 Solicitudes de funcionalidad

Abre una issue describiendo:

- **Qué problema resuelve** la función propuesta.
- **Cómo la imaginas** (flujo o pantallas).
- Si aplica, **alternativas** que ya hayas considerado.

Recuerda que Audistickers prioriza el **procesamiento 100% local** y el respeto al **límite de 1 MB** de WhatsApp; las propuestas que requieran servidores o cuentas no encajan con la filosofía del proyecto.

## 🔄 Pull requests

1. Haz fork del repositorio y crea una rama desde `main`:
   ```bash
   git checkout -b mi-correccion
   ```
2. Compila y prueba antes de enviar:
   ```bash
   ./gradlew assembleDebug
   ```
3. Mantén los cambios enfocados: una PR por corrección o funcionalidad.
4. Describe **qué cambia** y **por qué**; enlaza la issue relacionada si existe.
5. No incluyas archivos generados (`app/build/`, `local.properties`, `keystore.properties`, keystores).

## 📏 Convenciones

- El proyecto está en **Java + assets HTML/CSS/JS** (creador móvil) y **Gradle** con wrapper.
- Respeta el formato y estilo del archivo que estés modificando.
- La app **no recopila datos**: no añadas analítica, cuentas ni telemetría.
- Toda la creación de stickers debe seguir siendo **local** (FFmpeg wasm).

## 📃 Licencia

Al contribuir, aceptas que tus cambios se licencien bajo la **GNU GPL v3** del proyecto (ver [LICENSE](LICENSE)).
