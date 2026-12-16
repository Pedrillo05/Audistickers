package com.audistickers.mobile;

import android.content.Context;

import java.io.File;

/**
 * Flavor «lite»: sin descargador de enlaces. Los enlaces compartidos muestran
 * el aviso de siempre (misma interfaz que el flavor «full» para que
 * MainActivity compile igual en ambos).
 */
public final class LinkDownloader {

    private LinkDownloader() {
    }

    /** La versión ligera no descarga enlaces. */
    public static boolean isAvailable() {
        return false;
    }

    public interface Listener {
        /** Texto corto para el estado de la app. */
        void onProgress(String message);

        /** Archivo ya en caché, listo para abrirse en el paso 1. */
        void onSuccess(File file, String name, String mime);

        /** Error visible para el usuario. */
        void onError(String message);
    }

    /** Nunca se invoca: MainActivity solo llama si {@link #isAvailable()} es true. */
    @SuppressWarnings("unused")
    public static void start(Context context, String url, Listener listener) {
        listener.onError("Esta versión no descarga enlaces.");
    }
}
