package com.nanen9396.ticang;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

public class MainActivity extends BridgeActivity {
    // Capacitor registers its general HTTP plugin even when fetch patching is off.
    @CapacitorPlugin(name = "CapacitorHttp")
    public static class DisabledHttp extends Plugin {}

    @Override
    public void onCreate(Bundle state) {
        registerPlugin(DisabledHttp.class);
        registerPlugin(SolveCheck.class);
        super.onCreate(state);
        if (bridge == null) return; // Capacitor is displaying its missing-WebView fallback.
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String path = request.getUrl().getPath();
                if (path != null && path.startsWith(Bridge.CAPACITOR_HTTP_INTERCEPTOR_START)) {
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, null);
                }
                return super.shouldInterceptRequest(view, request);
            }
        });
    }
}
