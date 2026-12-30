package com.nanen9396.ticang;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.ConnectionPool;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;
import org.json.JSONException;
import org.json.JSONObject;

/** The WebView supplies typed operation data only. Never accept a URL or a header map. */
final class SolveTransport {
    private static final String LOCAL = "https://localhost";
    private static final String BASE = BuildConfig.SOLVE_ORIGIN + "/api/solve";
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(8, TimeUnit.SECONDS).writeTimeout(10, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS).build();

    private static final int STATUS_SECONDS = 26;
    private static final OkHttpClient STATUS = CLIENT.newBuilder()
        .readTimeout(15, TimeUnit.SECONDS).callTimeout(STATUS_SECONDS, TimeUnit.SECONDS).build();
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, Call> pending = new ConcurrentHashMap<>();
    // Empty string denotes an explicitly enabled non-trial Android server.
    private volatile String authorized;
    private volatile boolean trialMode;

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException();
    }

    private static void fields(JSONObject data, String... allowed) {
        Set<String> names = new HashSet<>(Arrays.asList(allowed));
        for (Iterator<String> keys = data.keys(); keys.hasNext();) require(names.contains(keys.next()));
    }

    private static String string(JSONObject data, String name) throws JSONException {
        Object value = data.get(name);
        require(value instanceof String);
        return (String) value;
    }

    private static String secret(JSONObject data, String name) throws JSONException {
        String value = string(data, name);
        require(value.matches("[a-f0-9]{64}"));
        return value;
    }

    // Prevent HTTP follow-ups (including 503 Retry-After: 0) from replaying POST.
    private static RequestBody oneShot(JSONObject payload) {
        // Android JSONObject escapes slashes, which inflates base64 near the Worker limit.
        byte[] bytes = payload.toString().replace("\\/", "/").getBytes(java.nio.charset.StandardCharsets.UTF_8);
        require(bytes.length <= 720_000);
        return new RequestBody() {
            @Override public MediaType contentType() { return MediaType.get("application/json"); }
            @Override public long contentLength() { return bytes.length; }
            @Override public boolean isOneShot() { return true; }
            @Override public void writeTo(BufferedSink sink) throws IOException { sink.write(bytes); }
        };
    }

    private Request request(JSONObject data, String op, String trial) throws JSONException {
        require(BuildConfig.SOLVE_ORIGIN.matches("https://([a-z0-9][a-z0-9-]*\\.)+[a-z]{2,}"));
        Request.Builder builder = new Request.Builder().header("Origin", LOCAL).header("Cache-Control", "no-store");
        if ("diagnose".equals(op)) {
            fields(data, "id", "op");
            return builder.url(BASE + "/status").get().build();
        }
        if (!trial.isEmpty()) builder.header("X-Ticang-Trial", trial);
        if ("status".equals(op)) {
            fields(data, "id", "op", "trial");
            return builder.url(BASE + "/status").get().build();
        }
        JSONObject payload = data.getJSONObject("payload");
        switch (op) {
            case "activate":
                fields(data, "id", "op", "payload");
                require(trialMode);
                fields(payload, "code", "client");
                secret(payload, "code");
                secret(payload, "client");
                builder.url(BASE + "/activate");
                break;
            case "ticket":
                fields(data, "id", "op", "payload", "trial");
                require(trial.equals(authorized));
                fields(payload, "challenge", "binding");
                secret(payload, "binding");
                int length = string(payload, "challenge").length();
                require(length > 0 && length <= 2048);
                builder.url(BASE + "/ticket");
                break;
            case "solve":
                fields(data, "id", "op", "payload", "trial", "ticket", "verifier");
                require(trial.equals(authorized));
                fields(payload, "prompt", "image");
                String prompt = string(payload, "prompt");
                require(!prompt.trim().isEmpty() && prompt.length() <= 4000);
                if (payload.has("image")) require(string(payload, "image").startsWith("data:image/jpeg;base64,"));
                builder.url(BASE).header("Authorization", "Bearer " + secret(data, "ticket"))
                    .header("X-Ticang-Verifier", secret(data, "verifier"));
                break;
            default: throw new IllegalArgumentException();
        }
        return builder.post(oneShot(payload)).build();
    }

    private synchronized void update(String op, String trial, JSONObject data, int status, String body) throws JSONException {
        if (status == 403 && "trial".equals(new JSONObject(body).opt("error"))) authorized = null;
        if ("status".equals(op)) {
            authorized = null;
            trialMode = false;
            if (status != 200) return;
            JSONObject site = new JSONObject(body);
            if (!Boolean.TRUE.equals(site.opt("enabled")) || !string(site, "siteKey").matches("[a-zA-Z0-9_-]{1,128}")) return;
            if ("trial".equals(site.opt("mode"))) {
                require(site.opt("activated") instanceof Boolean);
                trialMode = true;
                if (!trial.isEmpty() && site.getBoolean("activated")) authorized = trial;
            } else {
                require(!site.has("mode") && !BuildConfig.SOLVE_ORIGIN.endsWith(".workers.dev"));
                authorized = "";
            }
        } else if ("activate".equals(op) && status == 200 && Boolean.TRUE.equals(new JSONObject(body).opt("activated"))) {
            authorized = secret(data.getJSONObject("payload"), "client");
        }
    }

    void send(PluginCall plugin, Context context) {
        try {
            JSObject data = plugin.getData();
            String id = secret(data, "id");
            String op = string(data, "op");
            String trial = data.has("trial") ? secret(data, "trial") : "";
            Request request = request(data, op, trial);
            boolean statusGet = request.method().equals("GET");
            StatusTrace trace = "diagnose".equals(op) ? new StatusTrace(context) : null;
            OkHttpClient client = statusGet ? STATUS : CLIENT;
            if (trace != null) {
                // Measure an actual handshake even when the regular status connection is warm.
                client = STATUS.newBuilder().connectionPool(new ConnectionPool(0, 1, TimeUnit.SECONDS))
                    .eventListener(trace).build();
            }
            Call call = client.newCall(request);
            if (!statusGet) call.timeout().timeout("solve".equals(op) ? 27 : 12, TimeUnit.SECONDS);
            require(pending.putIfAbsent(id, call) == null);
            // A blocking system lookup can outlive OkHttp cancellation. Complete the bridge
            // independently and ignore any subsequent callback, including state updates.
            Runnable deadline = () -> {
                if (!pending.remove(id, call)) return;
                call.cancel();
                if (trace != null) plugin.resolve(trace.finish("NATIVE_TIMEOUT"));
                else plugin.reject("TIMEOUT");
            };
            if (statusGet) timer.postDelayed(deadline, STATUS_SECONDS * 1000L);
            call.enqueue(new Callback() {
                private boolean claim() {
                    timer.removeCallbacks(deadline);
                    return pending.remove(id, call);
                }

                private void fail(String reason) {
                    if (!claim()) return;
                    if (trace != null) plugin.resolve(trace.finish(reason));
                    else plugin.reject(reason);
                }

                @Override public void onFailure(Call failed, IOException error) {
                    fail(error instanceof UnknownHostException ? "DNS" :
                        error instanceof SSLException ? "TLS" :
                        error instanceof InterruptedIOException ? (trace == null ? "TIMEOUT" : "NATIVE_TIMEOUT") :
                        failed.isCanceled() ? "CANCELLED" : "CONNECT");
                }

                @Override public void onResponse(Call completed, Response response) {
                    try (Response ignored = response) {
                        int status = response.code();
                        if (status >= 300 && status < 400) {
                            fail("REDIRECT");
                            return;
                        }
                        String type = response.header("Content-Type", "");
                        if (status == 200) {
                            require(response.headers("Access-Control-Allow-Origin").equals(Arrays.asList(LOCAL)));
                            require(type.split(";")[0].trim().equalsIgnoreCase("application/json"));
                        }
                        String body = response.peekBody(65537).string();
                        require(body.length() <= 65536);
                        if (completed.isCanceled()) throw new IOException();
                        if (trace != null) {
                            if (status == 200) require(new JSONObject(body).opt("enabled") instanceof Boolean);
                            if (claim()) plugin.resolve(trace.finish(status == 200 ? "OK" : "HTTP"));
                            return;
                        }
                        if (!claim()) return;
                        try {
                            update(op, trial, data, status, body);
                        } catch (JSONException | IllegalArgumentException invalid) {
                            plugin.reject("RESPONSE");
                            return;
                        }
                        JSObject result = new JSObject();
                        result.put("status", status);
                        result.put("type", type);
                        result.put("body", body);
                        plugin.resolve(result);
                    } catch (IOException error) {
                        onFailure(completed, error);
                    } catch (JSONException | IllegalArgumentException error) {
                        fail("RESPONSE");
                    }
                }
            });
        } catch (JSONException | IllegalArgumentException error) {
            plugin.reject("INVALID");
        }
    }

    void cancel(String id) {
        Call call = pending.get(id);
        if (call != null) call.cancel();
    }

    void close() {
        for (Call call : pending.values()) call.cancel();
    }
}
