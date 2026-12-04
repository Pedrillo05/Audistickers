# Audistickers Android

This app packages the mobile editor and its local FFmpeg WebAssembly engine inside an Android APK. It opens from a home-screen icon and does not require Termux, a web host, or a path typed by the user.

## Current scope

- Video and optional external audio are selected through Android's document picker.
- Sticker generation runs inside the app on the phone and produces the same WebP + Ogg/Opus pair as the mobile web editor.
- Share opens Android's system Sharesheet with both files. WhatsApp decides how to handle them and may treat them as separate attachments.
- The experimental direct sender for WhatsApp Web remains in the desktop extension and is not changed or embedded in this APK.
- The APK requests no internet permission. Web assets and the WebAssembly encoder are packaged locally.

## Build

Open this folder in a current Android Studio and build the `app` debug APK, or use the Gradle wrapper when available. The project targets Android 15 (API 35), supports Android 8 (API 26) and newer, and compiles with API 36. The `app/build/outputs/apk/debug/app-debug.apk` file is the local test build.

The APK is for personal testing and is not published or signed for public distribution. Before sharing it broadly, review the Android developer verification rules and the included FFmpeg notices and licenses.
