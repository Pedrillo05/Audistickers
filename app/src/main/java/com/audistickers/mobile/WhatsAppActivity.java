package com.audistickers.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.Nullable;

/**
 * Pantalla de vinculacion de WhatsApp Web.
 *
 * Muestra la unica instancia de WebView que vive en segundo plano. No crea ni
 * destruye el WebView, no llama a onPause y no expone addJavascriptInterface.
 */
public final class WhatsAppActivity extends Activity {
    private LinearLayout root;

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.rgb(7, 16, 36));
        getWindow().setNavigationBarColor(Color.rgb(7, 16, 36));

        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(7, 16, 36));
        root.setFitsSystemWindows(true);

        root.addView(buildTopBar(), new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        WhatsAppWebManager.get().attachLinking(this, root);
    }

    private View buildTopBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.rgb(13, 26, 49));
        bar.setPadding(dp(6), dp(4), dp(12), dp(4));

        Button back = new Button(this);
        back.setText("‹");
        back.setTextSize(28);
        back.setTextColor(Color.rgb(18, 216, 255));
        back.setBackgroundColor(Color.TRANSPARENT);
        back.setMinWidth(0);
        back.setMinimumWidth(0);
        back.setPadding(0, 0, 0, 0);
        back.setContentDescription("Volver");
        back.setOnClickListener((view) -> finish());
        bar.addView(back, new LinearLayout.LayoutParams(dp(48), dp(48)));

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(2), 0, 0, 0);

        TextView title = new TextView(this);
        title.setText("Vincular WhatsApp");
        title.setTextColor(Color.WHITE);
        title.setTextSize(17);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        titles.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Escanea el código o usa «Vincular con número de teléfono»");
        subtitle.setTextColor(Color.rgb(145, 169, 199));
        subtitle.setTextSize(11);
        titles.addView(subtitle);

        bar.addView(titles, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.CENTER_VERTICAL);

        Button reload = new Button(this);
        reload.setText("Recargar");
        styleAction(reload);
        reload.setContentDescription("Recargar WhatsApp Web");
        reload.setOnClickListener((view) -> WhatsAppWebManager.get().reload());
        actions.addView(reload);

        Button logout = new Button(this);
        logout.setText("Salir");
        styleAction(logout);
        logout.setContentDescription("Cerrar sesión de WhatsApp Web");
        logout.setOnClickListener((view) -> confirmLogout());
        actions.addView(logout);

        bar.addView(actions, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return bar;
    }

    /** Botones de texto pequeños para la barra superior. */
    private void styleAction(Button button) {
        button.setTextSize(11);
        button.setTextColor(Color.rgb(18, 216, 255));
        button.setBackgroundColor(Color.TRANSPARENT);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setPadding(dp(8), dp(6), dp(8), dp(6));
    }

    private void confirmLogout() {
        new AlertDialog.Builder(this)
                .setTitle("Cerrar sesión")
                .setMessage("Se borran las cookies y el almacenamiento de WhatsApp Web de este dispositivo. "
                        + "Para volver a enviar tendrás que vincular el teléfono otra vez.")
                .setPositiveButton("Cerrar sesión", (dialog, which) -> WhatsAppWebManager.get().logout())
                .setNegativeButton("Cancelar", null)
                .show();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        if (root != null) WhatsAppWebManager.get().detachLinking(root);
        root = null;
        super.onDestroy();
    }
}
