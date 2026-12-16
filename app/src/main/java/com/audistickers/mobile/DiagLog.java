package com.audistickers.mobile;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;

import androidx.annotation.Nullable;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Registro de diagnóstico persistente para depurar en el teléfono del usuario.
 *
 * Escribe con marcas de tiempo en {@code Descargas/audistickers-diagnostico.txt}
 * (MediaStore en Android 10+) o, en versiones antiguas, en la carpeta privada
 * de la app. El objetivo: ver exactamente en qué paso se queda una descarga
 * aunque la pantalla se apague o la actividad se destruya. También se registra
 * en logcat con el tag «Audistickers».
 */
public final class DiagLog {

    private static final String TAG = "Audistickers";
    private static final String FILE_NAME = "audistickers-diagnostico.txt";

    private static final ExecutorService IO = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "AudistickersDiag");
        thread.setDaemon(true);
        return thread;
    });

    private static final SimpleDateFormat STAMP =
            new SimpleDateFormat("HH:mm:ss.SSS", Locale.US);

    @Nullable
    private static volatile Context appContext;
    /** Uri del archivo en MediaStore (Android 10+), abierto una sola vez. */
    @Nullable
    private static volatile Uri mediaStoreUri;
    /** Archivo directo (Android 9 o anterior). */
    @Nullable
    private static volatile File fallbackFile;
    private static volatile boolean resolved;
    private static volatile boolean pendingCleared;

    private DiagLog() {
    }

    /** Llamar una vez con el contexto de la aplicación. */
    public static void init(Context context) {
        Context previous = appContext;
        appContext = context.getApplicationContext();
        if (previous == null) {
            log("=== sesión iniciada " + describeVersion(context) + " ===");
        }
    }

    private static String describeVersion(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(
                    context.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode()
                    : info.versionCode;
            return "v" + info.versionName + " (code " + code + ")";
        } catch (Exception ignored) {
            return "(versión desconocida)";
        }
    }

    /** Añade una línea con marca de tiempo (hilo seguro; la I/O va en segundo plano). */
    public static void log(String message) {
        Log.i(TAG, message);
        Context context = appContext;
        if (context == null) return;
        String stamp;
        synchronized (STAMP) {
            stamp = STAMP.format(new Date());
        }
        String line = stamp + " " + message + "\n";
        IO.execute(() -> write(context, line));
    }

    /** Escribe el error completo con traza en logcat (la UI solo muestra lo corto). */
    public static void log(String message, Throwable error) {
        log(message + ": " + error);
        // Cadena de causas al archivo: sin ella, «failed to initialize» no dice
        // qué hubo debajo (FileNotFoundException, ZipException, etc.).
        Throwable current = error;
        int depth = 0;
        while (current != null && depth < 4) {
            log("  causa[" + depth + "] " + current);
            StackTraceElement[] frames = current.getStackTrace();
            for (int i = 0; i < frames.length && i < 12; i++) {
                log("    en " + frames[i]);
            }
            Throwable next = current.getCause();
            if (next == current) break;
            current = next;
            depth++;
        }
        Log.i(TAG, message, error);
    }

    private static void write(Context context, String line) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                writeMediaStore(context, line);
            } else {
                writeFallback(context, line);
            }
        } catch (Exception error) {
            Log.w(TAG, "no se pudo escribir el diagnóstico", error);
        }
    }

    private static void writeMediaStore(Context context, String line) throws Exception {
        Uri target = mediaStoreUri;
        if (target == null) {
            if (!resolved) {
                resolved = true;
                target = findExisting(context);
                if (target == null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, FILE_NAME);
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                    values.put(MediaStore.Downloads.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    target = context.getContentResolver().insert(
                            MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                }
                mediaStoreUri = target;
            }
            if (target == null) return;
        }
        ContentResolver resolver = context.getContentResolver();
        try (OutputStream out = resolver.openOutputStream(target, "wa")) {
            if (out == null) return;
            out.write(line.getBytes(StandardCharsets.UTF_8));
            out.flush();
        }
        if (!pendingCleared) {
            pendingCleared = true;
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(target, done, null, null);
        }
    }

    /** Si ya existe un diagnóstico de una sesión anterior, se le añade (no se duplica). */
    @Nullable
    private static Uri findExisting(Context context) {
        try (android.database.Cursor cursor = context.getContentResolver().query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{MediaStore.Downloads._ID},
                MediaStore.Downloads.DISPLAY_NAME + "=?",
                new String[]{FILE_NAME}, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                long id = cursor.getLong(0);
                return Uri.withAppendedPath(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(id));
            }
        } catch (Exception ignored) {
            // Sin permiso de lectura: se crea uno nuevo.
        }
        return null;
    }

    private static void writeFallback(Context context, String line) throws Exception {
        File dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = context.getFilesDir();
        File target = fallbackFile;
        if (target == null) {
            target = new File(dir, FILE_NAME);
            fallbackFile = target;
        }
        try (FileOutputStream out = new FileOutputStream(target, true)) {
            out.write(line.getBytes(StandardCharsets.UTF_8));
        }
    }
}
