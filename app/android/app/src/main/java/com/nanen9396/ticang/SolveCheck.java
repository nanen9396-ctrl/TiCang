package com.nanen9396.ticang;

import android.app.AlertDialog;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;

@CapacitorPlugin(name = "SolveCheck")
public class SolveCheck extends Plugin {
    private final SolveTransport transport = new SolveTransport();

    @PluginMethod
    public void exchange(PluginCall call) {
        if (!supported()) {
            call.reject("INVALID");
            return;
        }
        transport.send(call, getContext());
    }

    @PluginMethod
    public void abortExchange(PluginCall call) {
        transport.cancel(call.getString("id", ""));
        call.resolve();
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private AlertDialog active;
    private String activeBinding;

    private boolean supported() {
        return !BuildConfig.SOLVE_ORIGIN.isEmpty()
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
    }

    @PluginMethod
    public void configuration(PluginCall call) {
        JSObject result = new JSObject();
        result.put("origin", supported() ? BuildConfig.SOLVE_ORIGIN : "");
        call.resolve(result);
    }

    @PluginMethod
    public void verify(PluginCall call) {
        String binding = call.getString("binding", "");
        if (!supported() || !binding.matches("[a-f0-9]{64}")) {
            call.reject("人机校验不可用");
            return;
        }
        handler.post(() -> open(call, binding));
    }

    // Never load remote scripts in the Capacitor view with access to the notebook.
    private void open(PluginCall call, String binding) {
        if (active != null || getActivity().isFinishing() || getActivity().isDestroyed()) {
            call.reject("暂时无法打开校验，请重试");
            return;
        }
        String page = BuildConfig.SOLVE_ORIGIN + "/api/solve/android-check";
        WebView view = new WebView(getActivity());
        view.setMinimumHeight(Math.round(200 * view.getResources().getDisplayMetrics().density));
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        AlertDialog dialog = new AlertDialog.Builder(getActivity())
            .setTitle("题仓 · 人机校验")
            .setView(view)
            .setNegativeButton("取消", null)
            .create();
        active = dialog;
        activeBinding = binding;
        Runnable timeout = dialog::dismiss;
        dialog.setOnDismissListener(ignored -> {
            handler.removeCallbacks(timeout);
            view.stopLoading();
            view.destroy();
            active = null;
            if (activeBinding != null) call.reject("校验取消、失败或超时，请重试");
            activeBinding = null;
        });
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView source, WebResourceRequest request) {
                return request.isForMainFrame();
            }

            @Override
            public void onReceivedHttpError(WebView source, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) dialog.dismiss();
            }

            @Override
            public void onReceivedError(WebView source, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) dialog.dismiss();
            }
        });
        WebViewCompat.addWebMessageListener(view, "TicangCheck", Collections.singleton(BuildConfig.SOLVE_ORIGIN),
            (source, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !page.equals(source.getUrl()) || !dialog.isShowing()) return;
                String data = message.getData();
                if ("ready".equals(data)) {
                    reply.postMessage(binding);
                    return;
                }
                if (data != null && data.startsWith("token:") && data.length() > 6 && data.length() <= 2054) {
                    JSObject result = new JSObject();
                    result.put("challenge", data.substring(6));
                    activeBinding = null;
                    call.resolve(result);
                }
                dialog.dismiss();
            });
        dialog.show();
        handler.postDelayed(timeout, 120000);
        view.loadUrl(page);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        handler.post(() -> {
            if (active != null && activeBinding != null && activeBinding.equals(call.getString("binding"))) active.dismiss();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        transport.close();
        if (active != null) active.dismiss();
    }
}
