package com.audistickers.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Dueño de la única instancia de WebView para WhatsApp Web.
 *
 * El WebView vive en segundo plano con tamano 1x1 y View.INVISIBLE mientras la
 * app principal esta en primer plano. Solo se muestra en la pantalla de
 * vinculacion. No usa addJavascriptInterface; la comunicacion es con
 * evaluateJavascript.
 */
public final class WhatsAppWebManager {
    public static final String STATE_LOADING = "loading";
    public static final String STATE_CONNECTED = "connected";
    public static final String STATE_DISCONNECTED = "disconnected";

    public interface StateListener {
        void onStateChanged(String state);
    }

    public interface CommandCallback {
        void onResult(boolean ok, JSONObject result);
    }

    public interface SendCallback {
        void onStage(String stage);
        void onResult(boolean ok, JSONObject result);
    }

    public static final class SendPayload {
        final String webpBase64;
        final String oggBase64;
        final int seconds;
        final boolean unlockFlags;

        SendPayload(String webpBase64, String oggBase64, int seconds, boolean unlockFlags) {
            this.webpBase64 = webpBase64;
            this.oggBase64 = oggBase64;
            this.seconds = seconds;
            this.unlockFlags = unlockFlags;
        }
    }

    private static final WhatsAppWebManager INSTANCE = new WhatsAppWebManager();

    public static WhatsAppWebManager get() {
        return INSTANCE;
    }

    private static final String START_URL = "https://web.whatsapp.com/";
    private static final String WHATSAPP_HOST = "web.whatsapp.com";
    /** Límite duro de cada comando: 168 intentos x 250 ms = 42 s (el overlay corta a 45 s). */
    private static final int MAX_POLL_ATTEMPTS = 168;
    private static final String DESKTOP_USER_AGENT =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

    private static final String PROBE_JS =
            "(function(){"
                    + "function visible(el){return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);}"
                    + "var chatList=document.querySelector('#pane-side')"
                    + "||document.querySelector('[data-testid=\"chat-list\"]')"
                    + "||document.querySelector('[aria-label=\"Chat list\"],[aria-label=\"Lista de chats\"]');"
                    + "var qr=document.querySelector('canvas[aria-label*=\"QR\" i],canvas[aria-label*=\"código\" i],[data-testid=\"qrcode\"],[data-testid=\"link-device-qr-code\"]');"
                    + "var ref=document.querySelector('[data-ref]');"
                    + "var link=document.querySelector('[data-testid=\"link-with-phone-number\"],[data-testid=\"link-device-phone-number\"]');"
                    + "var qrVisible=visible(qr)||visible(ref);"
                    + "return {linked:visible(chatList)&&!qrVisible,qr:qrVisible,linkScreen:visible(link),title:document.title||'',url:location.href||''};"
                    + "})()";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<StateListener> listeners = new ArrayList<>();

    private WebView webView;
    private String bridgeScript;
    private String state = STATE_LOADING;
    private boolean pageReady;
    private boolean pageLinked;
    private boolean bridgeInjected;
    private boolean busy;
    private WeakReference<ViewGroup> hiddenParent = new WeakReference<>(null);
    private WeakReference<ViewGroup> linkingParent = new WeakReference<>(null);

    private String pendingAction;
    private SendPayload pendingPayload;
    private CommandCallback pendingDiagnose;
    private SendCallback pendingSend;
    private CommandCallback activeDiagnose;
    private SendCallback activeSend;
    private int commandGeneration;
    private int probeGeneration;

    private WhatsAppWebManager() {
    }

    public String getState() {
        return state;
    }

    public void addListener(StateListener listener) {
        if (listener == null || listeners.contains(listener)) return;
        listeners.add(listener);
        listener.onStateChanged(state);
    }

    public void removeListener(StateListener listener) {
        listeners.remove(listener);
    }

    public void attachHidden(ViewGroup parent) {
        if (parent == null) return;
        ensureCreated(parent.getContext());
        hiddenParent = new WeakReference<>(parent);
        if (linkingParent.get() != null) return;
        attachHiddenNow();
    }

    public void clearHiddenParent(ViewGroup parent) {
        if (hiddenParent.get() != parent) return;
        hiddenParent.clear();
        if (webView != null && webView.getParent() == parent) detachFromCurrentParent();
    }

    public void attachLinking(Context context, LinearLayout parent) {
        if (parent == null) return;
        ensureCreated(context);
        linkingParent = new WeakReference<>(parent);
        detachFromCurrentParent();
        if (webView == null) return;
        webView.setVisibility(View.VISIBLE);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        parent.addView(webView);
        if (!pageLinked && bridgeInjected) {
            scheduleProbe(0);
        }
    }

    public void detachLinking(LinearLayout parent) {
        if (webView != null && webView.getParent() == parent) detachFromCurrentParent();
        linkingParent.clear();
        if (webView != null) {
            webView.setVisibility(View.INVISIBLE);
            webView.setFocusable(false);
            webView.setFocusableInTouchMode(false);
            attachHiddenNow();
        }
        hideKeyboard();
        if (!pageLinked && bridgeInjected) {
            scheduleProbe(0);
        }
    }

    public void diagnose(CommandCallback callback) {
        runOnMain(() -> {
            if (callback == null) return;
            if (webView == null || bridgeScript == null) {
                callback.onResult(false, errorResult("WhatsApp Web no está disponible."));
                return;
            }
            if (busy) {
                callback.onResult(false, errorResult("Ya hay una operación en curso."));
                return;
            }
            // Nunca pisamos un envío pendiente: ese slot tiene el callback del overlay.
            if ("send".equals(pendingAction)) {
                callback.onResult(false, errorResult(
                        "Hay un envío pendiente; espera a que termine para diagnosticar."));
                return;
            }
            if (!bridgeInjected || !pageReady) {
                pendingAction = "diagnose";
                pendingDiagnose = callback;
                maybeRunPendingActions();
                return;
            }
            busy = true;
            activeDiagnose = callback;
            runBridgeCommand("window.__audistickersWaBridge.diagnoseWhatsApp()", (ok, result) -> {
                busy = false;
                CommandCallback done = activeDiagnose;
                activeDiagnose = null;
                if (done != null) done.onResult(ok, result);
                maybeRunPendingActions();
            });
        });
    }

    /** Recarga WhatsApp Web en el mismo WebView, sin borrar la sesión. */
    public void reload() {
        runOnMain(() -> {
            if (webView == null) return;
            webView.reload();
        });
    }

    /**
     * Cierra la sesión: borra cookies y almacenamiento del sitio y vuelve a la
     * pantalla de vinculación. No toca wa-bridge.js ni destruye el WebView.
     */
    public void logout() {
        runOnMain(() -> {
            if (webView == null) return;
            try {
                CookieManager cookies = CookieManager.getInstance();
                cookies.removeAllCookies(null);
                cookies.flush();
            } catch (Exception ignored) {
                // Sin cookies que borrar: seguimos limpiando el almacenamiento.
            }
            webView.evaluateJavascript(
                    "(function(){try{localStorage.clear()}catch(e){}"
                            + "try{sessionStorage.clear()}catch(e){}"
                            + "try{if(window.indexedDB&&indexedDB.databases){"
                            + "indexedDB.databases().then(function(dbs){(dbs||[]).forEach(function(d){"
                            + "try{indexedDB.deleteDatabase(d.name)}catch(e){}})}).catch(function(){});"
                            + "}}catch(e){}return '1'})()", null);
            // Un instante para que se borre el almacenamiento antes de recargar.
            handler.postDelayed(() -> {
                if (webView != null) webView.loadUrl(START_URL);
            }, 400);
        });
    }

    public void send(SendPayload payload, SendCallback callback) {
        runOnMain(() -> {
            if (callback == null) return;
            if (webView == null || bridgeScript == null) {
                callback.onResult(false, errorResult("WhatsApp Web no está disponible."));
                return;
            }
            if (busy) {
                callback.onResult(false, errorResult("Ya hay una operación en curso."));
                return;
            }
            if (STATE_DISCONNECTED.equals(state)) {
                callback.onResult(false, errorResult("WhatsApp Web no está vinculado."));
                return;
            }
            // Si hay un diagnóstico en cola, lo cancelamos entregándole resultado:
            // nunca dejamos un callback sin respuesta (eso dejaba el overlay pegado).
            if ("diagnose".equals(pendingAction)) {
                CommandCallback stale = pendingDiagnose;
                clearPending();
                if (stale != null) stale.onResult(false, errorResult(
                        "Diagnóstico cancelado: hay un envío en curso."));
            }
            pendingAction = "send";
            pendingPayload = payload;
            pendingSend = callback;
            callback.onStage(STATE_LOADING.equals(state) ? "conectando" : "preparando");
            if (STATE_LOADING.equals(state)) {
                final SendCallback waiting = callback;
                handler.postDelayed(() -> {
                    if (!"send".equals(pendingAction) || pendingSend != waiting) return;
                    clearPending();
                    maybeRunPendingActions();
                    waiting.onResult(false, errorResult(
                            "WhatsApp Web sigue cargando. Espera a que conecte y vuelve a intentarlo."));
                }, 40_000);
            }
            maybeRunPendingActions();
        });
    }

    private void ensureCreated(Context context) {
        if (webView != null) return;
        bridgeScript = readAsset(context);
        webView = new WebView(context.getApplicationContext());
        configureWebView();
        webView.setVisibility(View.INVISIBLE);
        // Sin setLayoutParams genérico aquí: los params se asignan, del tipo del padre,
        // justo antes de cada addView (hiddenLayoutParams / attachLinking).
        state = STATE_LOADING;
        notifyState(state);
        webView.loadUrl(START_URL);
    }

    private void attachHiddenNow() {
        if (webView == null) return;
        ViewGroup parent = hiddenParent.get();
        if (parent == null) return;
        if (webView.getParent() == parent) {
            applyHiddenParams(parent);
            return;
        }
        detachFromCurrentParent();
        ViewGroup.LayoutParams params = hiddenLayoutParams(parent);
        if (params != null) parent.addView(webView, params);
        else parent.addView(webView);
        applyHiddenParams(parent);
    }

    /** Params nuevos y del tipo exacto del padre: nada de reutilizar los del padre anterior. */
    @Nullable
    private static ViewGroup.LayoutParams hiddenLayoutParams(ViewGroup parent) {
        if (parent instanceof FrameLayout) return new FrameLayout.LayoutParams(1, 1);
        if (parent instanceof LinearLayout) return new LinearLayout.LayoutParams(1, 1);
        // Contenedor desconocido: no imponemos params (addView convertirá a su tipo).
        return null;
    }

    private void applyHiddenParams(ViewGroup parent) {
        if (webView == null) return;
        webView.setVisibility(View.INVISIBLE);
        webView.setFocusable(false);
        webView.setFocusableInTouchMode(false);
        ViewGroup.LayoutParams params = hiddenLayoutParams(parent);
        if (params != null) webView.setLayoutParams(params);
        webView.clearFocus();
    }

    private void detachFromCurrentParent() {
        if (webView == null) return;
        if (webView.getParent() instanceof ViewGroup) {
            ((ViewGroup) webView.getParent()).removeView(webView);
        }
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(DESKTOP_USER_AGENT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setGeolocationEnabled(false);
        settings.setSaveFormData(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setFocusable(false);
        webView.setFocusableInTouchMode(false);
        webView.clearFocus();

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view,
                                                     @NonNull WebResourceRequest request) {
                return !isAllowed(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isAllowed(android.net.Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url,
                                      @Nullable android.graphics.Bitmap favicon) {
                handler.removeCallbacksAndMessages(null);
                commandGeneration++;
                probeGeneration++;
                if (busy) {
                    busy = false;
                    finishActiveWithError("La página de WhatsApp Web se recargó.");
                }
                bridgeInjected = false;
                pageReady = false;
                pageLinked = false;
                setState(STATE_LOADING);
                hideKeyboard();
                CookieManager.getInstance().flush();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                injectBridgeAndProbe();
            }

            @Override
            public void onReceivedError(@NonNull WebView view,
                                        @NonNull WebResourceRequest request,
                                        @NonNull WebResourceError error) {
                if (request.isForMainFrame()) {
                    setState(STATE_DISCONNECTED);
                    if (busy) {
                        busy = false;
                        finishActiveWithError("No se pudo cargar WhatsApp Web.");
                    }
                    maybeRunPendingActions();
                }
            }
        });
    }

    private void injectBridgeAndProbe() {
        if (webView == null) return;
        if (bridgeScript == null || bridgeScript.isEmpty()) {
            setState(STATE_DISCONNECTED);
            if (busy) {
                busy = false;
                finishActiveWithError("No se encontró assets/wa-bridge.js.");
            }
            maybeRunPendingActions();
            return;
        }
        webView.evaluateJavascript(bridgeScript, value -> {
            if (webView == null) return;
            bridgeInjected = true;
            hideKeyboard();
            scheduleProbe(0);
        });
    }

    private void scheduleProbe(int attempt) {
        final int gen = ++probeGeneration;
        scheduleProbeInternal(attempt, gen, attempt == 0 ? 800 : 500);
    }

    private void scheduleProbeInternal(int attempt, int gen, long delayMs) {
        handler.postDelayed(() -> {
            if (gen != probeGeneration || webView == null || !bridgeInjected) return;
            webView.evaluateJavascript(PROBE_JS, value -> {
                if (gen != probeGeneration || webView == null) return;
                try {
                    JSONObject probe = value == null || "null".equals(value)
                            ? new JSONObject() : new JSONObject(value);
                    if (probe.optBoolean("linked", false)) {
                        pageLinked = true;
                        pageReady = true;
                        setState(STATE_CONNECTED);
                        hideKeyboard();
                        maybeRunPendingActions();
                        return;
                    }
                    if (probe.optBoolean("qr", false) || probe.optBoolean("linkScreen", false)) {
                        pageLinked = false;
                        pageReady = true;
                        setState(STATE_DISCONNECTED);
                        hideKeyboard();
                        maybeRunPendingActions();
                        if (linkingParent.get() != null) {
                            scheduleProbeInternal(attempt + 1, gen, 1200);
                        }
                        return;
                    }
                } catch (Exception ignored) {
                    // La pagina aun puede estar montando el DOM; se reintenta.
                }
                if (attempt < 60 || linkingParent.get() != null) {
                    scheduleProbeInternal(attempt + 1, gen, linkingParent.get() != null ? 1200 : 500);
                } else {
                    pageLinked = false;
                    pageReady = true;
                    setState(STATE_DISCONNECTED);
                    hideKeyboard();
                    maybeRunPendingActions();
                }
            });
        }, delayMs);
    }

    private void maybeRunPendingActions() {
        if (busy || webView == null || !bridgeInjected || !pageReady) return;

        if ("send".equals(pendingAction)) {
            if (STATE_DISCONNECTED.equals(state)) {
                SendCallback callback = pendingSend;
                clearPending();
                if (callback != null) callback.onResult(false,
                        errorResult("WhatsApp Web no está vinculado."));
                return;
            }
            if (!STATE_CONNECTED.equals(state)) return;
            SendCallback callback = pendingSend;
            SendPayload payload = pendingPayload;
            clearPending();
            if (callback == null || payload == null) return;
            busy = true;
            activeSend = callback;
            callback.onStage("enviando");
            runSendCommand(payload, callback);
            return;
        }

        if ("diagnose".equals(pendingAction)) {
            CommandCallback callback = pendingDiagnose;
            clearPending();
            if (callback == null) return;
            busy = true;
            activeDiagnose = callback;
            runBridgeCommand("window.__audistickersWaBridge.diagnoseWhatsApp()", (ok, result) -> {
                busy = false;
                CommandCallback done = activeDiagnose;
                activeDiagnose = null;
                if (done != null) done.onResult(ok, result);
                maybeRunPendingActions();
            });
        }
    }

    private void runSendCommand(SendPayload payload, SendCallback callback) {
        String expression;
        try {
            JSONObject json = new JSONObject();
            json.put("webpBase64", payload.webpBase64);
            json.put("oggBase64", payload.oggBase64);
            json.put("seconds", payload.seconds);
            json.put("mode", "self");
            json.put("unlockFlags", payload.unlockFlags);
            json.put("expectedChatToken", "");
            json.put("openForward", false);
            expression = "window.__audistickersWaBridge.sendSoundStickerInWhatsApp("
                    + json + ")";
        } catch (Exception error) {
            busy = false;
            SendCallback done = activeSend;
            activeSend = null;
            if (done != null) done.onResult(false, errorResult(
                    "No se pudo preparar el payload."));
            maybeRunPendingActions();
            return;
        }
        runBridgeCommand(expression, (ok, result) -> {
            busy = false;
            SendCallback done = activeSend;
            activeSend = null;
            if (done != null) done.onResult(ok, result);
            maybeRunPendingActions();
        });
    }

    private interface InternalCallback {
        void onResult(boolean ok, JSONObject result);
    }

    private void runBridgeCommand(String expression, InternalCallback callback) {
        if (webView == null) return;
        final int generation = ++commandGeneration;
        String script = "(function(){"
                + "try{"
                + "window.__audistickersLastResult=null;"
                + "window.__audistickersSendStage='';"
                + "var value=(" + expression + ");"
                + "Promise.resolve(value).then(function(result){"
                + "window.__audistickersLastResult={done:true,result:result};"
                + "}).catch(function(error){"
                + "window.__audistickersLastResult={done:true,result:{ok:false,message:String(error&&error.message||error)}};"
                + "});"
                + "}catch(error){"
                + "window.__audistickersLastResult={done:true,result:{ok:false,message:String(error&&error.message||error)}};"
                + "}"
                + "})()";
        webView.evaluateJavascript(script, value -> hideKeyboard());
        pollBridgeResult(callback, generation, 0);
    }

    private void pollBridgeResult(InternalCallback callback, int generation, int attempt) {
        handler.postDelayed(() -> {
            if (generation != commandGeneration || webView == null) return;
            webView.evaluateJavascript(
                    // Devolvemos un OBJETO, no un string: evaluateJavascript entrega el valor
                    // JSON-encoded, así que un string llegaría entrecomillado y escapado y
                    // new JSONObject(value) fallaría siempre (era el bug del overlay pegado).
                    "(function(){return {r:window.__audistickersLastResult||null,"
                            + "s:window.__audistickersSendStage||''};})()",
                    value -> {
                if (generation != commandGeneration || webView == null) return;
                if (value == null || "null".equals(value)) {
                    if (attempt < MAX_POLL_ATTEMPTS) pollBridgeResult(callback, generation, attempt + 1);
                    else callback.onResult(false, errorResult(
                            "Tiempo de espera agotado hablando con WhatsApp Web."));
                    return;
                }
                try {
                    JSONObject payload = new JSONObject(value);
                    Object raw = payload.opt("r");
                    JSONObject envelope = raw instanceof JSONObject
                            ? (JSONObject) raw : new JSONObject();
                    String bridgeStage = payload.optString("s", "");
                    if (!bridgeStage.isEmpty()) notifyBridgeStage(bridgeStage);
                    if (!envelope.optBoolean("done", false)) {
                        if (attempt < MAX_POLL_ATTEMPTS) pollBridgeResult(callback, generation, attempt + 1);
                        else callback.onResult(false, errorResult(
                                "Tiempo de espera agotado hablando con WhatsApp Web."));
                        return;
                    }
                    JSONObject result = envelope.optJSONObject("result");
                    if (result == null) result = new JSONObject();
                    callback.onResult(result.optBoolean("ok", false), result);
                } catch (Exception error) {
                    if (attempt < MAX_POLL_ATTEMPTS) pollBridgeResult(callback, generation, attempt + 1);
                    else callback.onResult(false, errorResult(
                            "WhatsApp Web devolvió una respuesta ilegible."));
                }
            });
        }, 250);
    }

    private void notifyBridgeStage(String stage) {
        SendCallback send = activeSend;
        if (send != null) {
            String mapped;
            switch (stage) {
                case "preparación":
                case "función sonora":
                case "buscar chat":
                    mapped = "preparando";
                    break;
                case "subir audio":
                case "metadatos del audio":
                case "enviar sticker":
                case "esperar confirmación":
                    mapped = "enviando";
                    break;
                default:
                    mapped = stage;
                    break;
            }
            send.onStage(mapped);
        }
    }

    private void finishActiveWithError(String message) {
        CommandCallback diagnose = activeDiagnose;
        SendCallback send = activeSend;
        activeDiagnose = null;
        activeSend = null;
        if (diagnose != null) diagnose.onResult(false, errorResult(message));
        if (send != null) send.onResult(false, errorResult(message));
    }

    private void clearPending() {
        pendingAction = null;
        pendingPayload = null;
        pendingDiagnose = null;
        pendingSend = null;
    }

    private void setState(String newState) {
        if (state.equals(newState)) return;
        state = newState;
        notifyState(newState);
    }

    private void notifyState(String newState) {
        for (StateListener listener : new ArrayList<>(listeners)) {
            listener.onStateChanged(newState);
        }
    }

    private void hideKeyboard() {
        if (webView == null || linkingParent.get() != null) return;
        webView.clearFocus();
        InputMethodManager input =
                (InputMethodManager) webView.getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (input != null) input.hideSoftInputFromWindow(webView.getWindowToken(), 0);
    }

    private void runOnMain(Runnable runnable) {
        if (Looper.myLooper() == Looper.getMainLooper()) runnable.run();
        else handler.post(runnable);
    }

    private static JSONObject errorResult(String message) {
        JSONObject result = new JSONObject();
        try {
            result.put("ok", false);
            result.put("message", message);
        } catch (Exception ignored) {
        }
        return result;
    }

    private static boolean isAllowed(@Nullable android.net.Uri uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && WHATSAPP_HOST.equalsIgnoreCase(uri.getHost());
    }

    private String readAsset(Context context) {
        try (InputStream input = context.getAssets().open("wa-bridge.js")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception error) {
            return null;
        }
    }
}
