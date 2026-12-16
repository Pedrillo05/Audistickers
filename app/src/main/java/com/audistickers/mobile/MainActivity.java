package com.audistickers.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 401;
    private static final int SAVE_DOCUMENT_REQUEST = 402;
    private static final String APP_HOST = "appassets.androidplatform.net";

    private WebView webView;
    private FrameLayout root;
    private FrameLayout sendOverlay;
    private TextView stagePrepare;
    private TextView stageSend;
    private TextView stageDone;
    private TextView overlayMessage;
    private Button overlayClose;
    /** El overlay nunca puede quedarse pegado: vigilante duro de 45 s y cierre automático. */
    private final Handler overlayHandler = new Handler(Looper.getMainLooper());
    private Runnable overlayWatchdog;
    private Runnable overlayAutoClose;
    private static final long SEND_OVERLAY_TIMEOUT_MS = 45_000;
    private static final long SEND_OVERLAY_AUTO_CLOSE_MS = 1_500;
    private WhatsAppWebManager.StateListener stateListener;

    private ValueCallback<Uri[]> fileChooserCallback;
    private PermissionRequest pendingMicRequest;
    private static final int MIC_PERMISSION_REQUEST = 3001;
    private byte[] pendingSaveBytes;
    private String pendingSaveMime;
    private String pendingSaveName;

    // ---- Compartir desde otras apps (menú Compartir de Android) ----
    /** Límite de tamaño de un archivo compartido (igual que el del paso 1). */
    private static final long MAX_SHARED_BYTES = 80L * 1024 * 1024;
    /** Ruta local (mismo origen que los assets) por la que la WebView lee la copia. */
    private static final String SHARE_PATH = "/share/shared";
    /** Copia temporal del archivo compartido; se sirve a la WebView y se borra con la caché. */
    private static volatile File sharedFile;
    private static volatile String sharedMime = "";
    private static volatile boolean sharedFilePending;
    private static volatile String sharedName = "";
    /** Aviso pendiente (enlace compartido o error de copia) hasta que la página esté lista. */
    private static volatile String pendingShareNotice;
    private final Handler shareHandler = new Handler(Looper.getMainLooper());
    /**
     * Actividad viva. El estado de arriba es estático a propósito: si Android
     * destruye la actividad a mitad de una descarga (pantalla apagada, cambio
     * de memoria), la nueva instancia recupera el aviso o el archivo pendiente
     * en onCreate() en lugar de perderlos en silencio.
     */
    private static volatile MainActivity current;

    /** Entrega lo pendiente a la actividad viva (si la hay) en el hilo principal. */
    private static void dispatchToCurrent() {
        new Handler(Looper.getMainLooper()).post(() -> {
            MainActivity activity = current;
            if (activity != null) activity.dispatchShareToWeb(0);
        });
    }

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        DiagLog.init(getApplicationContext());
        current = this;
        DiagLog.log("MainActivity onCreate (restaurada="
                + (savedInstanceState != null) + ", avisoPendiente="
                + (pendingShareNotice != null) + ", archivoPendiente="
                + sharedFilePending + ")");
        getWindow().setStatusBarColor(android.graphics.Color.rgb(7, 16, 36));
        getWindow().setNavigationBarColor(android.graphics.Color.rgb(7, 16, 36));

        root = new FrameLayout(this);
        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(false);

        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        webView.setWebViewClient(new WebViewClientCompat() {
            @Nullable
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    @NonNull WebView view, @NonNull WebResourceRequest request) {
                Uri uri = request.getUrl();
                // Copia local del archivo compartido desde otra app (mismo origen).
                if (APP_HOST.equals(uri.getHost()) && SHARE_PATH.equals(uri.getPath())) {
                    return serveSharedFile();
                }
                return assetLoader.shouldInterceptRequest(uri);
            }

            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view,
                                                     @NonNull WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme())) {
                    if (APP_HOST.equals(uri.getHost())) return false;
                    // Enlaces externos (GitHub, licencias): se abren en el navegador
                    // del sistema; dentro del WebView solo vive la app.
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception error) {
                        toast("No se pudo abrir el enlace.");
                    }
                    return true;
                }
                // Cualquier otro esquema (http, javascript, intent…) queda bloqueado.
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                syncWhatsAppStateToMobile();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception error) {
                    fileChooserCallback = null;
                    callback.onReceiveValue(null);
                    toast("No se pudo abrir el selector de archivos.");
                    return false;
                }
            }

            /** Permite grabar audio desde la página (getUserMedia del creador móvil). */
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    String[] resources = request.getResources();
                    boolean onlyMic = resources != null && resources.length == 1
                            && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]);
                    if (!onlyMic) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                            == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        pendingMicRequest = request;
                        requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},
                                MIC_PERMISSION_REQUEST);
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (pendingMicRequest == request) pendingMicRequest = null;
                });
            }

            /** Errores y avisos de la página (mobile.js) al registro de diagnóstico. */
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage consoleMessage) {
                android.webkit.ConsoleMessage.MessageLevel level =
                        consoleMessage.messageLevel();
                if (level == android.webkit.ConsoleMessage.MessageLevel.ERROR
                        || level == android.webkit.ConsoleMessage.MessageLevel.WARNING) {
                    DiagLog.log("página [" + level + "] " + consoleMessage.message()
                            + " (" + consoleMessage.sourceId() + ":"
                            + consoleMessage.lineNumber() + ")");
                }
                return super.onConsoleMessage(consoleMessage);
            }
        });
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        WhatsAppWebManager manager = WhatsAppWebManager.get();
        manager.attachHidden(root);
        stateListener = this::onWhatsAppStateChanged;
        manager.addListener(stateListener);

        sendOverlay = buildSendOverlay();
        root.addView(sendOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView.loadUrl("https://" + APP_HOST + "/assets/mobile.html");
        // Compartir con la app cerrada: el intent de llegada se procesa aquí y,
        // si la página aún no está lista, se espera en dispatchShareToWeb().
        handleShareIntent(getIntent());
        // Si la actividad fue destruida a mitad de una descarga, el estado
        // pendiente (aviso o archivo) sobrevive en campos estáticos: se reentrega.
        dispatchShareToWeb(0);
    }

    /** Entrega de la actividad existente cuando el usuario comparte con la app abierta. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    /**
     * Compartir desde otras apps: un archivo (en cualquier campo por el que lo
     * envíe el emisor) se copia a la caché y se abre en el paso 1 como si lo
     * hubiera elegido el usuario; un enlace de texto muestra un aviso amable
     * (esta app no descarga videos). Se consume el intent aquí para que
     * onResume/onNewIntent no lo procesen dos veces.
     */
    private void handleShareIntent(@Nullable Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        boolean isSend = Intent.ACTION_SEND.equals(action);
        boolean isSendMultiple = Intent.ACTION_SEND_MULTIPLE.equals(action);
        boolean isView = Intent.ACTION_VIEW.equals(action);
        if (!isSend && !isSendMultiple && !isView) return;
        String originalAction = action; // se guarda antes de consumir el intent
        intent.setAction(Intent.ACTION_MAIN);
        DiagLog.log("share intent recibido: " + action);

        Uri stream = extractSharedStream(intent);
        if (stream != null) {
            DiagLog.log("share: archivo detectado " + stream);
            // Feedback inmediato: el usuario ve que algo llega (antes: silencio).
            Toast.makeText(this, "Recibiendo el archivo compartido…",
                    Toast.LENGTH_SHORT).show();
            pendingShareNotice = "Recibiendo el archivo compartido…";
            dispatchShareToWeb(0);
            copySharedFile(stream);
            return;
        }
        String text = extractSharedText(intent);
        if (text != null && !text.trim().isEmpty()) {
            String preview = text.replaceAll("\\s+", " ").trim();
            if (preview.length() > 150) preview = preview.substring(0, 150) + "…";
            DiagLog.log("share: texto=\"" + preview + "\"");
            String url = findHttpUrl(text);
            DiagLog.log("share: url=" + url + ", descargador disponible="
                    + LinkDownloader.isAvailable());
            if (url != null && LinkDownloader.isAvailable()) {
                // Flavor «full»: el enlace se descarga y se abre en el paso 1.
                startLinkDownload(url);
                return;
            }
            pendingShareNotice = "Audistickers no descarga videos de otras apps. "
                    + "Descarga el video con tu app favorita y compártelo aquí.";
            dispatchShareToWeb(0);
            return;
        }
        // Nada legible: antes esto quedaba en silencio; ahora se avisa con detalle.
        DiagLog.log("share: sin texto ni archivo legible");
        pendingShareNotice = "No se pudo leer lo que compartiste ("
                + describeIntent(intent, originalAction) + "). "
                + "Prueba a guardar el video en la galería y compartirlo desde ahí.";
        dispatchShareToWeb(0);
    }

    /** Busca el archivo compartido en todos los campos que usan las apps. */
    @Nullable
    private Uri extractSharedStream(Intent intent) {
        try {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) return single;
        } catch (Exception ignored) {
            // Tipo inesperado: se sigue con los demás campos.
        }
        try {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null && !streams.isEmpty()) return streams.get(0);
        } catch (Exception ignored) {
            // Algunas apps meten la lista en un extra no estándar.
        }
        Uri data = intent.getData();
        if (data != null) {
            String scheme = data.getScheme();
            // Un enlace http(s) no es un archivo: se trata como texto (más abajo).
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
                return data;
            }
        }
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) {
                    String scheme = uri.getScheme();
                    if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
                        return uri;
                    }
                }
            }
        }
        return null;
    }

    /** Texto o enlace compartido, venga por donde venga. */
    @Nullable
    private String extractSharedText(Intent intent) {
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text == null) text = intent.getCharSequenceExtra(Intent.EXTRA_HTML_TEXT);
        if (text == null) text = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        if (text != null && !text.toString().trim().isEmpty()) return text.toString();
        Uri data = intent.getData();
        if (data != null && data.toString().startsWith("http")) return data.toString();
        return null;
    }

    /** Primer enlace http(s) de un texto compartido (así lo envía TikTok). */
    @Nullable
    private static String findHttpUrl(String text) {
        Matcher matcher = URL_PATTERN.matcher(text);
        if (!matcher.find()) return null;
        // Signos de puntuación finales que no forman parte del enlace.
        return matcher.group().replaceAll("[.,!?;:'\"…]+$", "");
    }

    private static final Pattern URL_PATTERN = Pattern.compile("https?://[^\\s<>\"']+");

    /**
     * Flavor «full»: descarga el enlace compartido con yt-dlp y, al terminar,
     * entrega el archivo al paso 1 por el mismo conducto que un archivo
     * compartido. El estado («Descargando… 45%») se muestra mientras tanto.
     */
    private void startLinkDownload(String url) {
        DiagLog.log("startLinkDownload: " + url);
        Toast.makeText(this, "Descargando el enlace compartido…",
                Toast.LENGTH_SHORT).show();
        pendingShareNotice = "Preparando la descarga…";
        dispatchShareToWeb(0);
        LinkDownloader.start(getApplicationContext(), url, new LinkDownloader.Listener() {
            @Override
            public void onProgress(String message) {
                // Estado estático + entrega a la actividad viva: aunque la
                // actividad se recicle a mitad de descarga, el aviso no se pierde.
                pendingShareNotice = message;
                dispatchToCurrent();
            }

            @Override
            public void onSuccess(File file, String name, String mime) {
                DiagLog.log("listener onSuccess: " + name + " (" + file.length()
                        + " bytes, " + mime + ")");
                sharedName = name;
                sharedMime = mime;
                sharedFile = file;
                sharedFilePending = true;
                pendingShareNotice = null; // el archivo sustituye al aviso
                dispatchToCurrent();
            }

            @Override
            public void onError(String message) {
                DiagLog.log("listener onError: " + message);
                pendingShareNotice = message;
                dispatchToCurrent();
            }
        });
    }

    /** Resumen corto de lo que traía el intent (solo nombres de extras, sin valores). */
    private static String describeIntent(Intent intent, @Nullable String action) {
        StringBuilder info = new StringBuilder();
        if (action != null) {
            int dot = action.lastIndexOf('.');
            info.append(dot >= 0 ? action.substring(dot + 1) : action);
        }
        try {
            if (intent.getExtras() != null) {
                for (String key : intent.getExtras().keySet()) {
                    info.append(" · ").append(key);
                }
            }
        } catch (Exception ignored) {
            // Sin lista de extras: se queda con la acción.
        }
        return info.length() == 0 ? "sin datos" : info.toString();
    }

    /** Copia el archivo compartido a la caché respetando el límite de 80 MB. */
    private void copySharedFile(Uri uri) {
        new Thread(() -> {
            File destination = null;
            try {
                String name = resolveSharedName(uri);
                String mime = resolveSharedMime(uri, name);
                File dir = new File(getCacheDir(), "share");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("cache");
                File[] previous = dir.listFiles();
                String fileName = safeName(name);
                if (fileName.length() > 80) {
                    int dot = fileName.lastIndexOf('.');
                    String extension = dot > 0 && fileName.length() - dot <= 12
                            ? fileName.substring(dot) : "";
                    fileName = fileName.substring(0, 80 - extension.length()) + extension;
                }
                destination = new File(dir, fileName);
                long copied = 0;
                try (InputStream input = getContentResolver().openInputStream(uri)) {
                    if (input == null) throw new IllegalStateException("unreadable");
                    try (OutputStream output = new FileOutputStream(destination)) {
                        byte[] buffer = new byte[64 * 1024];
                        int read;
                        while ((read = input.read(buffer)) > 0) {
                            copied += read;
                            if (copied > MAX_SHARED_BYTES) {
                                destination.delete();
                                pendingShareNotice = "Este archivo supera 80 MB. Usa uno "
                                        + "más pequeño para evitar que el teléfono se quede "
                                        + "sin memoria.";
                                runOnUiThread(() -> dispatchShareToWeb(0));
                                return;
                            }
                            output.write(buffer, 0, read);
                        }
                    }
                }
                if (copied == 0) {
                    destination.delete();
                    pendingShareNotice = "No se pudo leer el archivo que compartiste.";
                    runOnUiThread(() -> dispatchShareToWeb(0));
                    return;
                }
                // Solo se conserva la copia más reciente (no acumular caché).
                if (previous != null) {
                    for (File file : previous) {
                        if (!file.equals(destination)) file.delete();
                    }
                }
                sharedName = name;
                sharedMime = mime;
                sharedFile = destination;
                sharedFilePending = true;
                runOnUiThread(() -> dispatchShareToWeb(0));
            } catch (Exception error) {
                if (destination != null) destination.delete();
                pendingShareNotice = "No se pudo abrir el archivo que compartiste.";
                runOnUiThread(() -> dispatchShareToWeb(0));
            }
        }, "AudistickersShare").start();
    }

    /** Nombre visible del archivo compartido (o un nombre con extensión de respaldo). */
    private String resolveSharedName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri,
                new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    if (name != null && !name.trim().isEmpty()) return name.trim();
                }
            }
        } catch (Exception ignored) {
            // Sin nombre: se usa el de respaldo calculado con el MIME.
        }
        return "compartido" + extensionForMime(resolveSharedMime(uri, null));
    }

    /** MIME del contenido; si el proveedor no lo da, se deduce del nombre. */
    private String resolveSharedMime(Uri uri, @Nullable String name) {
        try {
            String mime = getContentResolver().getType(uri);
            if (mime != null && !mime.isEmpty() && !"application/octet-stream".equals(mime)) {
                return mime;
            }
        } catch (Exception ignored) {
            // Se sigue con la deducción por extensión.
        }
        return guessMime(name);
    }

    private static String guessMime(@Nullable String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".3gp")) return "video/3gpp";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".ogg") || lower.endsWith(".oga")) return "audio/ogg";
        return "application/octet-stream";
    }

    private static String extensionForMime(String mime) {
        if ("video/mp4".equals(mime)) return ".mp4";
        if ("video/webm".equals(mime)) return ".webm";
        if ("video/quicktime".equals(mime)) return ".mov";
        if ("video/3gpp".equals(mime)) return ".3gp";
        if ("image/jpeg".equals(mime)) return ".jpg";
        if ("image/png".equals(mime)) return ".png";
        if ("image/gif".equals(mime)) return ".gif";
        if ("image/webp".equals(mime)) return ".webp";
        if ("audio/mpeg".equals(mime)) return ".mp3";
        if ("audio/mp4".equals(mime)) return ".m4a";
        if ("audio/wav".equals(mime)) return ".wav";
        if ("audio/ogg".equals(mime)) return ".ogg";
        return ".bin";
    }

    /**
     * Entrega el archivo o el aviso pendiente a la página (con reintentos hasta
     * 15 s por si la WebView aún está cargando) y consume el intent para que una
     * reactivación de la actividad no vuelva a procesarlo.
     */
    private void dispatchShareToWeb(int attempt) {
        if (webView == null || isFinishing() || isDestroyed()) {
            if (attempt == 0 && pendingShareNotice != null) {
                DiagLog.log("dispatch descartado: webView="
                        + (webView != null) + ", finishing=" + isFinishing()
                        + ", destroyed=" + isDestroyed() + " (aviso sigue pendiente)");
            }
            return;
        }
        if (!sharedFilePending && pendingShareNotice == null) return;
        if (attempt > 240) {
            // 60 s sin que la página respondiera: avisar en nativo para no quedarse mudo.
            DiagLog.log("dispatch: la página no respondió en 60 s (aviso perdido)");
            Toast.makeText(this, "No se pudo entregar el archivo compartido a la pantalla.",
                    Toast.LENGTH_LONG).show();
            return;
        }
        String probe = "(function(){return typeof window.AudistickersSharedFile==='function'"
                + "&&typeof window.AudistickersSharedNotice==='function';})()";
        webView.evaluateJavascript(probe, ready -> {
            if (!"true".equals(ready)) {
                shareHandler.postDelayed(() -> dispatchShareToWeb(attempt + 1), 250);
                return;
            }
            consumeShareIntent();
            if (sharedFilePending && sharedFile != null) {
                sharedFilePending = false;
                pendingShareNotice = null; // el archivo sustituye al aviso de carga
                DiagLog.log("dispatch: archivo entregado a la página ("
                        + sharedName + ")");
                webView.evaluateJavascript("window.AudistickersSharedFile&&window.AudistickersSharedFile("
                        + JSONObject.quote("https://" + APP_HOST + SHARE_PATH) + ","
                        + JSONObject.quote(sharedName == null ? "" : sharedName) + ","
                        + JSONObject.quote(sharedMime == null ? "" : sharedMime) + ");", null);
            } else if (pendingShareNotice != null) {
                String notice = pendingShareNotice;
                pendingShareNotice = null;
                DiagLog.log("dispatch: aviso entregado \"" + notice + "\"");
                webView.evaluateJavascript("window.AudistickersSharedNotice&&window.AudistickersSharedNotice("
                        + JSONObject.quote(notice) + ");", null);
            }
        });
    }

    /** El intent ya fue entregado: reactivar la actividad no debe recargar el archivo. */
    private void consumeShareIntent() {
        Intent intent = getIntent();
        if (intent != null) intent.setAction(Intent.ACTION_MAIN);
    }

    /** Sirve a la WebView la copia local del archivo compartido (mismo origen, sin red). */
    @Nullable
    private WebResourceResponse serveSharedFile() {
        File file = sharedFile;
        if (file == null || !file.exists()) {
            return new WebResourceResponse("text/plain", "UTF-8",
                    new ByteArrayInputStream(new byte[0]));
        }
        String mime = sharedMime == null || sharedMime.isEmpty()
                ? "application/octet-stream" : sharedMime;
        try {
            return new WebResourceResponse(mime, null, new FileInputStream(file));
        } catch (FileNotFoundException error) {
            return null;
        }
    }

    private final class AndroidBridge {
        @JavascriptInterface
        public void shareFiles(String webpBase64, String oggBase64) {
            final byte[] webp = decode(webpBase64);
            final byte[] ogg = decode(oggBase64);
            if (webp == null || ogg == null) {
                toast("No se pudieron preparar los archivos.");
                return;
            }
            runOnUiThread(() -> shareFilesOnAndroid(webp, ogg));
        }

        @JavascriptInterface
        public void saveBase64(String name, String mime, String encoded) {
            final byte[] bytes = decode(encoded);
            if (bytes == null) {
                toast("No se pudo preparar el archivo.");
                return;
            }
            runOnUiThread(() -> requestSave(name, mime, bytes));
        }

        @JavascriptInterface
        public void openWhatsApp() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(MainActivity.this, WhatsAppActivity.class));
                } catch (Exception error) {
                    toast("No se pudo abrir la pantalla de vinculación.");
                }
            });
        }

        @JavascriptInterface
        public void diagnoseWhatsApp() {
            runOnUiThread(MainActivity.this::startDiagnosis);
        }

        /**
         * Borra la caché de la WebView y los archivos de caché temporal.
         * No toca la sesión de WhatsApp (cookies y datos de la WebView) ni la
         * biblioteca guardada: eso vive en data/, no en cache/.
         */
        @JavascriptInterface
        public void clearCache() {
            runOnUiThread(() -> {
                try {
                    webView.clearCache(true);
                    File[] cached = getCacheDir() != null ? getCacheDir().listFiles() : null;
                    int removed = 0;
                    if (cached != null) {
                        for (File file : cached) {
                            try {
                                if (deleteRecursively(file)) removed++;
                            } catch (Exception ignored) {
                                // Un archivo no borro no debe romper la operación.
                            }
                        }
                    }
                    toast(removed > 0 ? "Caché borrada." : "No había caché que borrar.");
                } catch (Exception error) {
                    toast("No se pudo borrar la caché.");
                }
            });
        }

        private boolean deleteRecursively(File file) {
            if (file.isDirectory()) {
                File[] children = file.listFiles();
                if (children != null) {
                    for (File child : children) deleteRecursively(child);
                }
            }
            return file.delete();
        }

        /** Abre la app de WhatsApp instalada en el teléfono (com.whatsapp / w4b). */
        @JavascriptInterface
        public void openWhatsAppApp() {
            runOnUiThread(() -> {
                try {
                    Intent intent = getPackageManager().getLaunchIntentForPackage("com.whatsapp");
                    if (intent == null) {
                        intent = getPackageManager().getLaunchIntentForPackage("com.whatsapp.w4b");
                    }
                    if (intent == null) {
                        toast("No tienes WhatsApp instalado en este teléfono.");
                        return;
                    }
                    startActivity(intent);
                } catch (Exception error) {
                    toast("No se pudo abrir WhatsApp.");
                }
            });
        }

        // ---- Biblioteca local de stickers (almacenamiento interno de la app) ----

        /** Guarda WebP + Ogg + duración y devuelve el ID (vacío si falla). */
        @JavascriptInterface
        public String saveStickerToLibrary(String webpBase64, String oggBase64,
                                           int seconds, String name) {
            byte[] webp = decode(webpBase64);
            byte[] ogg = decode(oggBase64);
            if (webp == null || ogg == null || webp.length == 0 || ogg.length == 0) return "";
            try {
                String id = "stk-" + System.currentTimeMillis() + "-"
                        + Integer.toHexString((int) (Math.random() * 0xfffff));
                File dir = libraryDir();
                File webpFile = new File(dir, id + ".webp");
                File oggFile = new File(dir, id + ".ogg");
                File metaFile = new File(dir, id + ".json");
                write(webpFile, webp);
                write(oggFile, ogg);
                JSONObject meta = new JSONObject()
                        .put("id", id)
                        .put("name", name == null || name.trim().isEmpty() ? "Audistickers" : name)
                        .put("seconds", Math.max(1, seconds))
                        .put("created", new SimpleDateFormat("dd/MM/yyyy HH:mm",
                                Locale.getDefault()).format(new Date()))
                        .put("thumb", libraryThumbnail(webp));
                write(metaFile, meta.toString().getBytes(StandardCharsets.UTF_8));
                return id;
            } catch (Exception error) {
                return "";
            }
        }

        /** Lista JSON de los stickers guardados (más recientes primero). */
        @JavascriptInterface
        public String listStickersFromLibrary() {
            try {
                File[] files = libraryDir().listFiles((dir, n) -> n != null && n.endsWith(".json"));
                if (files == null || files.length == 0) return "[]";
                java.util.Arrays.sort(files,
                        (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                JSONArray array = new JSONArray();
                for (File file : files) {
                    try {
                        array.put(new JSONObject(new String(readFile(file), StandardCharsets.UTF_8)));
                    } catch (Exception ignored) {
                        // Un metadato corrupto no debe romper toda la lista.
                    }
                }
                return array.toString();
            } catch (Exception error) {
                return "[]";
            }
        }

        /** Devuelve los bytes de un sticker guardado en JSON con base64. */
        @JavascriptInterface
        public String loadStickerFromLibrary(String id) {
            String safe = safeLibraryId(id);
            if (safe.isEmpty()) return "";
            try {
                File dir = libraryDir();
                File webpFile = new File(dir, safe + ".webp");
                File oggFile = new File(dir, safe + ".ogg");
                if (!webpFile.exists() || !oggFile.exists()) return "";
                File metaFile = new File(dir, safe + ".json");
                JSONObject meta = metaFile.exists()
                        ? new JSONObject(new String(readFile(metaFile), StandardCharsets.UTF_8))
                        : new JSONObject();
                JSONObject out = new JSONObject()
                        .put("webp", Base64.encodeToString(readFile(webpFile), Base64.NO_WRAP))
                        .put("ogg", Base64.encodeToString(readFile(oggFile), Base64.NO_WRAP))
                        .put("seconds", meta.optInt("seconds", 5))
                        .put("name", meta.optString("name", "Audistickers"));
                return out.toString();
            } catch (Exception error) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean deleteStickerFromLibrary(String id) {
            String safe = safeLibraryId(id);
            if (safe.isEmpty()) return false;
            File dir = libraryDir();
            boolean ok = true;
            for (String suffix : new String[]{".webp", ".ogg", ".json"}) {
                File file = new File(dir, safe + suffix);
                if (file.exists() && !file.delete()) ok = false;
            }
            return ok;
        }

        @JavascriptInterface
        public void sendStickerToWhatsApp(String webpBase64, String oggBase64,
                                          int seconds, boolean unlockFlags) {
            DiagLog.log("send bridge: webp=" + (webpBase64 == null ? -1 : webpBase64.length())
                    + " ogg=" + (oggBase64 == null ? -1 : oggBase64.length())
                    + " s=" + seconds + " unlock=" + unlockFlags);
            if (webpBase64 == null || oggBase64 == null
                    || webpBase64.isEmpty() || oggBase64.isEmpty()
                    || webpBase64.length() > 8_000_000 || oggBase64.length() > 8_000_000) {
                DiagLog.log("send bridge: datos inválidos → toast de error");
                toast("No se pudieron preparar los archivos para WhatsApp.");
                return;
            }
            final int safeSeconds = Math.max(1, seconds);
            runOnUiThread(() -> startSend(webpBase64, oggBase64, safeSeconds, unlockFlags));
        }
    }

    private void startDiagnosis() {
        DiagLog.log("diagnóstico WhatsApp Web: iniciado");
        WhatsAppWebManager.get().diagnose((ok, result) -> runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            String report = result.optString("text", "");
            if (report.isEmpty()) report = result.optString("message", "Sin informe.");
            DiagLog.log("diagnóstico WhatsApp Web: ok=" + ok + " informe="
                    + report.replaceAll("\\s+", " "));
            showTextDialog(ok ? "Diagnóstico de WhatsApp Web" : "Diagnóstico fallido",
                    report, true);
        }));
    }

    private void startSend(String webpBase64, String oggBase64, int seconds,
                           boolean unlockFlags) {
        if (sendOverlay != null && sendOverlay.getVisibility() == View.VISIBLE) {
            DiagLog.log("startSend: ya hay un envío en curso → ignorado");
            toast("Ya hay un envío en curso.");
            return;
        }
        WhatsAppWebManager manager = WhatsAppWebManager.get();
        DiagLog.log("startSend: estado de WhatsApp Web = " + manager.getState());
        if (WhatsAppWebManager.STATE_DISCONNECTED.equals(manager.getState())) {
            DiagLog.log("startSend: DESCONECTADO → diálogo «no vinculado»");
            notifyWebSendFinished(false, "WhatsApp Web no está vinculado.");
            showNotLinkedDialog();
            return;
        }
        showSendOverlay(WhatsAppWebManager.STATE_LOADING.equals(manager.getState())
                ? "Esperando la conexión con WhatsApp Web…"
                : "Preparando los archivos…");
        DiagLog.log("startSend: overlay visible, llamando a manager.send()");
        manager.send(new WhatsAppWebManager.SendPayload(
                webpBase64, oggBase64, seconds, unlockFlags),
                new WhatsAppWebManager.SendCallback() {
                    @Override
                    public void onStage(String stage) {
                        DiagLog.log("send etapa: " + stage);
                        runOnUiThread(() -> updateSendOverlay(stage, null));
                    }

                    @Override
                    public void onResult(boolean ok, JSONObject result) {
                        DiagLog.log("send resultado: ok=" + ok + " result=" + result);
                        runOnUiThread(() -> finishSendOverlay(ok, result));
                    }
                });
    }

    private void onWhatsAppStateChanged(String state) {
        DiagLog.log("estado WhatsApp Web → " + state);
        if (webView == null || isFinishing()) return;
        webView.evaluateJavascript(
                "window.AudistickersWhatsAppState&&window.AudistickersWhatsAppState('"
                        + state + "');", null);
    }

    private void syncWhatsAppStateToMobile() {
        onWhatsAppStateChanged(WhatsAppWebManager.get().getState());
    }

    private FrameLayout buildSendOverlay() {
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(android.graphics.Color.argb(210, 7, 16, 36));
        overlay.setVisibility(View.GONE);
        // Tocar fuera del panel cierra el overlay (el panel consume los toques).
        overlay.setOnClickListener((view) -> closeSendOverlay());

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(20), dp(18), dp(20), dp(16));
        GradientDrawable background = new GradientDrawable();
        background.setColor(android.graphics.Color.rgb(16, 27, 50));
        background.setCornerRadius(dp(18));
        background.setStroke(dp(1), android.graphics.Color.rgb(36, 61, 96));
        panel.setBackground(background);

        TextView title = new TextView(this);
        title.setText("Envío a WhatsApp");
        title.setTextColor(android.graphics.Color.WHITE);
        title.setTextSize(16);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        panel.addView(title);

        stagePrepare = new TextView(this);
        stageSend = new TextView(this);
        stageDone = new TextView(this);
        panel.addView(stagePrepare);
        panel.addView(stageSend);
        panel.addView(stageDone);

        overlayMessage = new TextView(this);
        overlayMessage.setTextColor(android.graphics.Color.rgb(163, 187, 214));
        overlayMessage.setTextSize(12);
        overlayMessage.setPadding(0, dp(10), 0, dp(4));
        panel.addView(overlayMessage);

        overlayClose = new Button(this);
        overlayClose.setText("Cerrar");
        overlayClose.setBackgroundColor(android.graphics.Color.rgb(17, 33, 58));
        overlayClose.setTextColor(android.graphics.Color.rgb(212, 231, 250));
        overlayClose.setPadding(dp(14), dp(10), dp(14), dp(10));
        overlayClose.setOnClickListener((view) -> closeSendOverlay());
        panel.addView(overlayClose, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        // El panel absorbe los toques para que no cierren el overlay al pulsar dentro.
        panel.setOnClickListener((view) -> { });

        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.leftMargin = dp(24);
        params.rightMargin = dp(24);
        params.gravity = Gravity.CENTER;
        overlay.addView(panel, params);
        return overlay;
    }

    private void showSendOverlay(String message) {
        if (sendOverlay == null) return;
        cancelOverlayTimers();
        setStage(stagePrepare, "Preparando", 1);
        setStage(stageSend, "Enviando", 0);
        setStage(stageDone, "Listo", 0);
        overlayMessage.setText(message);
        overlayClose.setVisibility(View.VISIBLE);
        sendOverlay.setVisibility(View.VISIBLE);
        // Red de seguridad: pase lo que pase, a los 45 s se cierra con error.
        overlayWatchdog = () -> {
            overlayWatchdog = null;
            if (sendOverlay == null
                    || sendOverlay.getVisibility() != View.VISIBLE) return;
            DiagLog.log("send watchdog: 45 s sin respuesta de WhatsApp Web");
            setStage(stagePrepare, "Preparando", 3);
            setStage(stageSend, "Enviando", 3);
            setStage(stageDone, "Error", 3);
            overlayMessage.setText("Tiempo agotado (45 s) sin respuesta de WhatsApp Web.\n"
                    + "El envío puede haberse completado: revisa tu chat «Tú» en WhatsApp. "
                    + "Puedes cerrar y volver a intentarlo.");
            overlayClose.setVisibility(View.VISIBLE);
            notifyWebSendFinished(false, "Tiempo de espera agotado (45 s). Revisa tu chat «Tú».");
        };
        overlayHandler.postDelayed(overlayWatchdog, SEND_OVERLAY_TIMEOUT_MS);
    }

    private void updateSendOverlay(String stage, @Nullable String message) {
        if (sendOverlay == null) return;
        if ("conectando".equals(stage) || "preparando".equals(stage)) {
            setStage(stagePrepare, "Preparando", 1);
            setStage(stageSend, "Enviando", 0);
            setStage(stageDone, "Listo", 0);
            overlayMessage.setText(message == null
                    ? ("conectando".equals(stage)
                    ? "Conectando a WhatsApp Web…"
                    : "Preparando los archivos y el audio…")
                    : message);
            return;
        }
        if ("enviando".equals(stage)) {
            setStage(stagePrepare, "Preparando", 2);
            setStage(stageSend, "Enviando", 1);
            setStage(stageDone, "Listo", 0);
            overlayMessage.setText(message == null
                    ? "Enviando a tu chat «Tú»…" : message);
        }
    }

    private void finishSendOverlay(boolean ok, JSONObject result) {
        cancelOverlayTimers();
        String message = result.optString("message",
                ok ? "Envío completado." : "Error desconocido.");
        DiagLog.log("finishSend: ok=" + ok + " mensaje=\"" + message + "\"");
        notifyWebSendFinished(ok, message);
        if (sendOverlay == null) return;
        if (sendOverlay.getVisibility() != View.VISIBLE) {
            // El usuario cerró el overlay a mano: no lo reabrimos, solo informamos.
            Toast.makeText(this, ok ? "Sticker guardado en tu chat «Tú»."
                    : "Envío fallido: " + message, Toast.LENGTH_LONG).show();
            return;
        }
        String body;
        if (ok) {
            body = message + "\n\n" + formatAudioVerification(result);
        } else {
            String stage = extractStage(message);
            body = stage.isEmpty() ? message : "Etapa: " + stage + "\n\n" + message;
        }
        setStage(stagePrepare, "Preparando", 2);
        setStage(stageSend, "Enviando", ok ? 2 : 3);
        setStage(stageDone, ok ? "Listo" : "Error", ok ? 2 : 3);
        overlayMessage.setText(body);
        overlayClose.setVisibility(View.VISIBLE);
        if (ok) {
            // Éxito: se cierra solo a los ~1.5 s con «Listo» visible.
            overlayAutoClose = () -> {
                overlayAutoClose = null;
                closeSendOverlay();
            };
            overlayHandler.postDelayed(overlayAutoClose, SEND_OVERLAY_AUTO_CLOSE_MS);
        }
        if (!isFinishing()) {
            Toast.makeText(this, ok ? "Sticker guardado en tu chat «Tú»."
                    : "Envío fallido.", Toast.LENGTH_LONG).show();
        }
    }

    private void closeSendOverlay() {
        cancelOverlayTimers();
        if (sendOverlay != null) sendOverlay.setVisibility(View.GONE);
    }

    private void cancelOverlayTimers() {
        if (overlayWatchdog != null) {
            overlayHandler.removeCallbacks(overlayWatchdog);
            overlayWatchdog = null;
        }
        if (overlayAutoClose != null) {
            overlayHandler.removeCallbacks(overlayAutoClose);
            overlayAutoClose = null;
        }
    }

    /** Devuelve el resultado a la página para que actualice el estado y reactive el botón. */
    private void notifyWebSendFinished(boolean ok, String message) {
        if (webView == null) return;
        String script = "window.AudistickersSendFinished&&window.AudistickersSendFinished("
                + ok + "," + JSONObject.quote(message == null ? "" : message) + ");";
        webView.evaluateJavascript(script, null);
    }

    private void setStage(TextView view, String label, int state) {
        if (view == null) return;
        String prefix;
        int color;
        switch (state) {
            case 1:
                prefix = "● ";
                color = android.graphics.Color.rgb(18, 216, 255);
                break;
            case 2:
                prefix = "✓ ";
                color = android.graphics.Color.rgb(188, 250, 50);
                break;
            case 3:
                prefix = "✕ ";
                color = android.graphics.Color.rgb(255, 178, 203);
                break;
            default:
                prefix = "○ ";
                color = android.graphics.Color.rgb(95, 117, 145);
                break;
        }
        view.setText(prefix + label);
        view.setTextColor(color);
        view.setTextSize(13);
        view.setPadding(0, dp(3), 0, dp(3));
    }

    private static String formatAudioVerification(JSONObject result) {
        boolean metadataAccepted = result.optBoolean("audioMetadataAccepted", false);
        boolean registered = result.optBoolean("audioRegistered", false);
        String detail = result.optString("audioDetail", "");
        String exifDetail = result.optString("exifDetail", "");
        String audioText;
        if (registered) {
            audioText = "Audio verificado: el mensaje devuelto contiene datos de sticker con audio. "
                    + detail;
        } else if (metadataAccepted) {
            audioText = "Audio: los metadatos fueron aceptados antes de enviar; WhatsApp no expuso "
                    + "la propiedad en el mensaje devuelto. " + detail;
        } else if (result.has("audioMetadataAccepted") && !result.isNull("audioMetadataAccepted")) {
            audioText = "Audio: WhatsApp rechazó los metadatos del audio.";
        } else {
            audioText = "Audio: no determinado. " + detail;
        }
        return exifDetail.isEmpty() ? audioText : audioText + "\n" + exifDetail;
    }

    private static String extractStage(String message) {
        if (message == null || !message.startsWith("[")) return "";
        int end = message.indexOf(']');
        return end > 1 ? message.substring(1, end) : "";
    }

    private void showNotLinkedDialog() {
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this)
                .setTitle("WhatsApp Web no está vinculado")
                .setMessage("Vincula este dispositivo desde WhatsApp en tu teléfono: "
                        + "«Dispositivos vinculados» → «Vincular un dispositivo».\n\n"
                        + "Usa el botón «Vincular WhatsApp» de la tarjeta cuando quieras "
                        + "abrir el código. El envío no navega a esa pantalla.")
                .setPositiveButton("Entendido", null)
                .show();
    }

    private void showTextDialog(String title, String text, boolean allowCopy) {
        if (isFinishing() || isDestroyed()) return;
        TextView body = new TextView(this);
        body.setText(text);
        body.setTextSize(12);
        body.setTypeface(Typeface.MONOSPACE);
        body.setTextIsSelectable(true);
        body.setPadding(dp(16), dp(8), dp(16), dp(8));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(body);

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(title)
                .setView(scroll)
                .setNegativeButton("Cerrar", null);
        if (allowCopy) {
            builder.setPositiveButton("Copiar", (dialog, which) -> {
                ClipboardManager clipboard =
                        (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard == null) return;
                clipboard.setPrimaryClip(ClipData.newPlainText("Audistickers", text));
                Toast.makeText(MainActivity.this, "Informe copiado.",
                        Toast.LENGTH_SHORT).show();
            });
        }
        builder.show();
    }

    @Nullable
    private byte[] decode(@Nullable String encoded) {
        if (encoded == null || encoded.length() > 8_000_000) return null;
        try {
            return Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    private void shareFilesOnAndroid(byte[] webp, byte[] ogg) {
        try {
            File directory = new File(getCacheDir(), "shared");
            if (!directory.exists() && !directory.mkdirs()) throw new IllegalStateException("cache");
            File webpFile = new File(directory, "audistickers.webp");
            File oggFile = new File(directory, "audistickers.ogg");
            write(webpFile, webp);
            write(oggFile, ogg);
            Uri webpUri = FileProvider.getUriForFile(this, getPackageName() + ".files", webpFile);
            Uri oggUri = FileProvider.getUriForFile(this, getPackageName() + ".files", oggFile);

            ArrayList<Uri> files = new ArrayList<>();
            files.add(webpUri);
            files.add(oggUri);
            Intent send = new Intent(Intent.ACTION_SEND_MULTIPLE);
            send.setType("*/*");
            send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, files);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ClipData clip = ClipData.newUri(getContentResolver(), "Audistickers", webpUri);
            clip.addItem(new ClipData.Item(oggUri));
            send.setClipData(clip);
            startActivity(Intent.createChooser(send, "Compartir archivos de Audistickers"));
        } catch (Exception error) {
            toast("No se pudo abrir el menú Compartir.");
        }
    }

    private void requestSave(String name, String mime, byte[] bytes) {
        pendingSaveName = safeName(name);
        pendingSaveMime = mime == null ? "application/octet-stream" : mime;
        pendingSaveBytes = bytes;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(pendingSaveMime);
        intent.putExtra(Intent.EXTRA_TITLE, pendingSaveName);
        try {
            startActivityForResult(intent, SAVE_DOCUMENT_REQUEST);
        } catch (Exception error) {
            pendingSaveBytes = null;
            toast("No se pudo abrir la carpeta para guardar.");
        }
    }

    private String safeName(@Nullable String name) {
        if (name == null) return "audistickers.bin";
        return name.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    private void write(File file, byte[] bytes) throws Exception {
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(bytes);
            output.flush();
        }
    }

    private byte[] readFile(File file) throws Exception {
        try (java.io.FileInputStream input = new java.io.FileInputStream(file)) {
            java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
            byte[] chunk = new byte[16384];
            int read;
            while ((read = input.read(chunk)) > 0) buffer.write(chunk, 0, read);
            return buffer.toByteArray();
        }
    }

    /** Carpeta interna donde viven los stickers guardados (.webp + .ogg + .json). */
    private File libraryDir() {
        File dir = new File(getFilesDir(), "stickers");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static String safeLibraryId(@Nullable String id) {
        if (id == null) return "";
        return id.replaceAll("[^A-Za-z0-9._-]", "");
    }

    /** Miniatura PNG pequeña (108 px) para la lista de la biblioteca. */
    private String libraryThumbnail(byte[] webp) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(webp, 0, webp.length, bounds);
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            int sample = 1;
            while (longest / (sample * 2) >= 108) sample *= 2;
            BitmapFactory.Options decode = new BitmapFactory.Options();
            decode.inSampleSize = sample;
            Bitmap bitmap = BitmapFactory.decodeByteArray(webp, 0, webp.length, decode);
            if (bitmap == null) return "";
            Bitmap small = Bitmap.createScaledBitmap(bitmap, 108, 108, true);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.PNG, 100, out);
            if (small != bitmap) bitmap.recycle();
            small.recycle();
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception error) {
            return "";
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions,
                                           @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != MIC_PERMISSION_REQUEST) return;
        boolean granted = grantResults.length > 0
                && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
        PermissionRequest request = pendingMicRequest;
        pendingMicRequest = null;
        if (request != null) {
            if (granted) request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else request.deny();
        }
        if (!granted) toast("Permiso de micrófono denegado: la grabación no funcionará.");
    }

    private void toast(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (root != null) WhatsAppWebManager.get().attachHidden(root);
        syncWhatsAppStateToMobile();
        // Red de seguridad: si el intent no se procesó en onCreate/onNewIntent
        // (arranques raros de ciertos fabricantes), se intenta aquí; como el
        // intent se consume al manejarlo, esto no duplica nada.
        handleShareIntent(getIntent());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (fileChooserCallback != null) {
                Uri[] results = resultCode == Activity.RESULT_OK && data != null
                        ? WebChromeClient.FileChooserParams.parseResult(resultCode, data) : null;
                fileChooserCallback.onReceiveValue(results);
                fileChooserCallback = null;
            }
            return;
        }
        if (requestCode == SAVE_DOCUMENT_REQUEST) {
            Uri destination = resultCode == Activity.RESULT_OK && data != null ? data.getData() : null;
            final byte[] bytesToSave = pendingSaveBytes;
            pendingSaveBytes = null;
            if (destination != null && bytesToSave != null) {
                new Thread(() -> {
                    try (OutputStream output = getContentResolver().openOutputStream(destination)) {
                        if (output == null) throw new IllegalStateException("No se pudo abrir el destino.");
                        output.write(bytesToSave);
                        output.flush();
                        toast("Archivo guardado.");
                    } catch (Exception error) {
                        toast("No se pudo guardar el archivo.");
                    }
                }, "AudistickersSave").start();
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        DiagLog.log("MainActivity onDestroy (era la actividad viva="
                + (current == this) + ")");
        if (current == this) current = null;
        cancelOverlayTimers();
        if (stateListener != null) WhatsAppWebManager.get().removeListener(stateListener);
        if (root != null) WhatsAppWebManager.get().clearHiddenParent(root);
        if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
        if (pendingMicRequest != null) {
            pendingMicRequest.deny();
            pendingMicRequest = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidBridge");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
