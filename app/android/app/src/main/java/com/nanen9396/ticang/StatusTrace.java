package com.nanen9396.ticang;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.util.List;
import okhttp3.Call;
import okhttp3.EventListener;
import okhttp3.Handshake;
import okhttp3.Response;

/** One fresh status connection. Never retain addresses, hostnames, headers or exceptions. */
final class StatusTrace extends EventListener {
    private final long start = SystemClock.elapsedRealtime();
    private final StringBuilder stages = new StringBuilder();
    private long since = start;
    private String stage = "QUEUE";
    private String network = "unknown";
    private String proxy = "unknown";
    private String route = "-";
    private String dns = "-";
    private String peer = "-";
    private int http;

    StatusTrace(Context context) {
        try {
            ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
            NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
            if (caps == null) network = "offline";
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) network = "WiFi";
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) network = "mobile";
            else network = "other";
            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) network += "+VPN";
            proxy = manager.getDefaultProxy() == null ? "no" : "yes";
        } catch (SecurityException ignored) {
            // Some devices restrict network metadata independently of INTERNET.
        }
    }

    private void next(String name) {
        long now = SystemClock.elapsedRealtime();
        if (!stage.isEmpty()) stages.append(' ').append(stage).append('=').append(now - since);
        stage = name;
        since = now;
    }

    @Override public synchronized void dnsStart(Call call, String host) { next("DNS"); }

    @Override public synchronized void dnsEnd(Call call, String host, List<InetAddress> addresses) {
        boolean v4 = false, v6 = false;
        for (InetAddress address : addresses) {
            v4 |= address instanceof Inet4Address;
            v6 |= address instanceof Inet6Address;
        }
        dns = v4 && v6 ? "4+6" : v6 ? "6" : v4 ? "4" : "-";
        next("");
    }

    @Override public synchronized void connectStart(Call call, InetSocketAddress address, Proxy proxy) {
        route = proxy.type().name();
        if (address.getAddress() instanceof Inet6Address) peer = "6";
        if (address.getAddress() instanceof Inet4Address) peer = "4";
        next("TCP");
    }

    @Override public synchronized void secureConnectStart(Call call) { next("TLS"); }
    @Override public synchronized void secureConnectEnd(Call call, Handshake handshake) { next("HTTP"); }

    @Override public synchronized void responseHeadersEnd(Call call, Response response) {
        http = response.code();
        next("BODY");
    }

    synchronized JSObject finish(String result) {
        String stopped = stage.isEmpty() ? "ROUTE" : stage;
        next("");
        JSObject data = new JSObject();
        data.put("summary", "SDK=" + Build.VERSION.SDK_INT + " net=" + network + " proxy=" + proxy
            + " route=" + route + " DNS-IP=" + dns + " TCP-IP=" + peer + stages
            + " code=" + (http == 0 ? "-" : http) + " native=" + (SystemClock.elapsedRealtime() - start)
            + " result=" + result + ("OK".equals(result) ? "" : "@" + stopped));
        // Same device clock as Date.now(). Only the delta is displayed or copied.
        data.put("returnedAt", System.currentTimeMillis());
        return data;
    }
}
