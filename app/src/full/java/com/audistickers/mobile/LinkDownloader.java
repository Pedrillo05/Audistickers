package com.audistickers.mobile;

import android.content.Context;

import androidx.annotation.Nullable;

import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import java.io.File;
import java.io.RandomAccessFile;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import kotlin.Unit;

/**
 * Flavor «full»: descarga el enlace compartido con yt-dlp (a través de
 * youtubedl-android) directamente desde el sitio de origen —sin servidor
 * intermedio— y deja el archivo en la carpeta de compartidos para que
 * MainActivity lo entregue al paso 1.
 *
 * No se empaqueta ffmpeg nativo: TikTok (mp4 con audio integrado) funciona sin
 * él; los sitios que exigen fusionar pistas separadas (p. ej. YouTube) fallan y
 * el error de yt-dlp se muestra al usuario.
 */
public final class LinkDownloader {

    /** Mismo límite que para los archivos compartidos (80 MB). */
    private static final long MAX_BYTES = 80L * 1024 * 1024;
    /** Si yt-dlp se queda colgado, el proceso se mata a los 2 minutos. */
    private static final long TIMEOUT_MS = 120_000L;

    /** Si arranca otra descarga, las llamadas de la anterior se descartan. */
    private static final AtomicInteger GENERATION = new AtomicInteger();
    /** processId de la descarga en curso, para cancelar la anterior al empezar. */
    private static volatile String previousProcessId;

    private LinkDownloader() {
    }

    /** El flavor «full» sí descarga enlaces. */
    public static boolean isAvailable() {
        return true;
    }

    public interface Listener {
        /** Texto corto para el estado de la app («Descargando el enlace… 45%»). */
        void onProgress(String message);

        /** Archivo ya en caché, listo para abrirse en el paso 1. */
        void onSuccess(File file, String name, String mime);

        /** Error visible para el usuario (en español, sin trazas). */
        void onError(String message);
    }

    /** Descarga {@code url} en un hilo propio y avanza por el listener. */
    public static void start(Context context, String url, Listener listener) {
        final int generation = GENERATION.incrementAndGet();
        final File shareDir = new File(context.getCacheDir(), "share");
        final String processId = "audistickers-link-" + generation;
        final AtomicBoolean finished = new AtomicBoolean(false);
        final AtomicBoolean timedOut = new AtomicBoolean(false);
        final long startedAt = System.currentTimeMillis();

        DiagLog.init(context);
        DiagLog.log("LINK#" + generation + " start url=" + url);

        // Vigilante: si la descarga no termina en 2 minutos, se cancela.
        Thread watchdog = new Thread(() -> {
            try {
                Thread.sleep(TIMEOUT_MS);
            } catch (InterruptedException interrupted) {
                return;
            }
            if (!finished.get()) {
                timedOut.set(true);
                DiagLog.log("LINK#" + generation + " watchdog: "
                        + (TIMEOUT_MS / 1000) + " s sin terminar → destroy("
                        + processId + ")");
                try {
                    YoutubeDL.getInstance().destroyProcessById(processId);
                    // Si execute() no vuelve en 15 s tras el kill, se anota:
                    // así sabremos si la cancelación funciona en el dispositivo.
                    for (int i = 0; i < 30 && !finished.get(); i++) Thread.sleep(500);
                    DiagLog.log("LINK#" + generation + " watchdog: tras kill, execute() "
                            + (finished.get() ? "volvió" : "SIGUE COLGADO"));
                } catch (InterruptedException interrupted) {
                    return;
                } catch (Exception error) {
                    DiagLog.log("LINK#" + generation + " watchdog: el kill falló", error);
                }
            }
        }, "AudistickersLinkWatchdog");
        watchdog.setDaemon(true);
        watchdog.start();

        new Thread(() -> {
            try {
                if (!shareDir.exists() && !shareDir.mkdirs()) {
                    throw new IllegalStateException("no se pudo preparar la carpeta");
                }
                // Sin restos de descargas anteriores.
                File[] previous = shareDir.listFiles();
                int cleared = 0;
                if (previous != null) {
                    for (File file : previous) {
                        if (file.delete()) cleared++;
                    }
                }
                DiagLog.log("LINK#" + generation + " carpeta de compartidos lista ("
                        + cleared + " restos borrados)");
                notifyProgress(generation, listener, "Preparando el descargador…");
                long initAt = System.currentTimeMillis();
                YoutubeDL.getInstance().init(context.getApplicationContext());
                DiagLog.log("LINK#" + generation + " init() de yt-dlp OK en "
                        + (System.currentTimeMillis() - initAt) + " ms");

                // Si había otra descarga en marcha, se cancela.
                String predecessor = previousProcessId;
                if (predecessor != null) {
                    try {
                        YoutubeDL.getInstance().destroyProcessById(predecessor);
                        DiagLog.log("LINK#" + generation
                                + " cancelada descarga anterior " + predecessor);
                    } catch (Exception ignored) {
                        // Ya no existe.
                    }
                }
                previousProcessId = processId;

                YoutubeDLRequest request = new YoutubeDLRequest(url);
                request.addOption("--no-playlist");
                request.addOption("--no-warnings");
                request.addOption("--no-update");
                request.addOption("--newline");
                request.addOption("--socket-timeout", "20");
                request.addOption("--retries", "2");
                request.addOption("--max-filesize", "80M");
                request.addOption("-o",
                        new File(shareDir, "descargado.%(ext)s").getAbsolutePath());
                DiagLog.log("LINK#" + generation + " execute() inicio");

                final String[] lastMessage = {null};
                notifyProgress(generation, listener, "Descargando el enlace…");
                YoutubeDLResponse response = YoutubeDL.getInstance().execute(request,
                        processId, (Float progress, Long eta, String line) -> {
                            if (line != null && !line.trim().isEmpty()) {
                                DiagLog.log("LINK#" + generation + " salida: " + line);
                            }
                            String message = null;
                            if (progress != null && progress >= 0) {
                                message = String.format(Locale.US,
                                        "Descargando el enlace… %.0f%%", progress);
                            } else if (line != null && !line.trim().isEmpty()) {
                                // Sin porcentaje se muestra la línea cruda: sirve
                                // al usuario de estado y a nosotros de diagnóstico.
                                String trimmed = line.trim();
                                message = trimmed.length() > 90
                                        ? trimmed.substring(0, 90) + "…" : trimmed;
                            }
                            if (message != null && !message.equals(lastMessage[0])) {
                                lastMessage[0] = message;
                                notifyProgress(generation, listener, message);
                            }
                            return Unit.INSTANCE;
                        });
                finished.set(true);
                DiagLog.log("LINK#" + generation + " execute() devolvió exit="
                        + response.getExitCode() + " en "
                        + (System.currentTimeMillis() - startedAt) + " ms");

                if (response.getExitCode() != 0) {
                    String stderr = response.getErr();
                    DiagLog.log("LINK#" + generation + " stderr: "
                            + (stderr == null || stderr.trim().isEmpty()
                            ? "(vacío)" : truncate(stderr, 2000)));
                    throw new IllegalStateException(failureDetail(stderr, null));
                }
                File result = findResult(shareDir);
                if (result == null || result.length() == 0) {
                    throw new IllegalStateException("yt-dlp no produjo ningún archivo.");
                }
                if (result.length() > MAX_BYTES) {
                    result.delete();
                    throw new IllegalStateException("el video supera 80 MB");
                }
                // Solo se conserva la descarga recién terminada.
                File[] leftovers = shareDir.listFiles();
                if (leftovers != null) {
                    for (File file : leftovers) {
                        if (!file.equals(result)) file.delete();
                    }
                }
                DiagLog.log("LINK#" + generation + " ÉXITO: " + result.getName()
                        + " (" + result.length() + " bytes)");
                notifySuccess(generation, listener, result, result.getName(), mimeOf(result));
            } catch (Throwable error) {
                finished.set(true);
                // Si otra descarga la sustituyó, no se toca su carpeta ni se avisa.
                if (generation != GENERATION.get()) {
                    DiagLog.log("LINK#" + generation + " descartada (sustituida)");
                    return;
                }
                clean(shareDir);
                DiagLog.log("LINK#" + generation + " FALLO", error);
                String detail = timedOut.get()
                        ? "la descarga tardó demasiado (2 min) y se canceló"
                        : failureDetail(null, error);
                notifyError(generation, listener,
                        "No se pudo descargar el enlace: " + detail
                                + ". Prueba con otro enlace o guarda el video "
                                + "en la galería y compártelo desde ahí.");
            }
        }, "AudistickersLink").start();
    }

    /** Texto a lo más {@code max} caracteres (para el registro). */
    private static String truncate(String text, int max) {
        String flat = text.replaceAll("\\s+", " ").trim();
        return flat.length() <= max ? flat : flat.substring(0, max) + "…";
    }

    // ---- utilidades ----

    private static void notifyProgress(int generation, Listener listener, String message) {
        if (generation == GENERATION.get()) listener.onProgress(message);
    }

    private static void notifySuccess(int generation, Listener listener,
                                      File file, String name, String mime) {
        if (generation == GENERATION.get()) listener.onSuccess(file, name, mime);
    }

    private static void notifyError(int generation, Listener listener, String message) {
        if (generation == GENERATION.get()) listener.onError(message);
    }

    /** Primera descarga utilizable que quedó en la carpeta (ignora .part/.ytdl). */
    @Nullable
    private static File findResult(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return null;
        File newest = null;
        for (File file : files) {
            String name = file.getName().toLowerCase(Locale.US);
            if (name.endsWith(".part") || name.endsWith(".ytdl") || name.endsWith(".temp")) {
                continue;
            }
            if (!file.isFile() || file.length() == 0) continue;
            if (newest == null || file.lastModified() >= newest.lastModified()) newest = file;
        }
        return newest;
    }

    private static void clean(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) file.delete();
    }

    /**
     * Motivo breve del fallo: la primera línea «ERROR:» de yt-dlp si existe;
     * si no, el mensaje de la excepción. Nunca más de 160 caracteres.
     */
    private static String failureDetail(@Nullable String stderr, @Nullable Throwable error) {
        StringBuilder all = new StringBuilder();
        if (stderr != null) all.append(stderr).append('\n');
        if (error != null && error.getMessage() != null) all.append(error.getMessage());
        String text = all.toString();
        int at = text.indexOf("ERROR:");
        if (at >= 0) text = text.substring(at + "ERROR:".length());
        int end = text.indexOf('\n');
        if (end >= 0) text = text.substring(0, end);
        text = text.replaceAll("\\s+", " ").trim();
        if (text.isEmpty()) text = "error desconocido";
        if (text.length() > 160) text = text.substring(0, 160) + "…";
        return text;
    }

    /** MIME por extensión; si es dudoso, se miran los primeros bytes. */
    private static String mimeOf(File file) {
        String name = file.getName().toLowerCase(Locale.US);
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1) : "";
        switch (ext) {
            case "mp4":
            case "m4v":
                return "video/mp4";
            case "webm":
                return "video/webm";
            case "mkv":
                return "video/x-matroska";
            case "mov":
                return "video/quicktime";
            case "ts":
                return "video/mp2t";
            case "jpg":
            case "jpeg":
                return "image/jpeg";
            case "png":
                return "image/png";
            case "gif":
                return "image/gif";
            case "webp":
                return "image/webp";
            case "m4a":
                return "audio/mp4";
            case "mp3":
                return "audio/mpeg";
            case "aac":
                return "audio/aac";
            case "ogg":
            case "opus":
                return "audio/ogg";
            case "wav":
                return "audio/wav";
            case "flac":
                return "audio/flac";
            default:
                return sniffMime(file);
        }
    }

    private static String sniffMime(File file) {
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            byte[] head = new byte[12];
            int read = input.read(head);
            if (read >= 8 && head[4] == 'f' && head[5] == 't'
                    && head[6] == 'y' && head[7] == 'p') {
                return "video/mp4";
            }
            if (read >= 4 && (head[0] & 0xFF) == 0x1A && (head[1] & 0xFF) == 0x45
                    && (head[2] & 0xFF) == 0xDF && (head[3] & 0xFF) == 0xA3) {
                return "video/x-matroska";
            }
        } catch (Exception ignored) {
            // Sin cabecera legible: se usa el tipo genérico.
        }
        return "application/octet-stream";
    }
}
