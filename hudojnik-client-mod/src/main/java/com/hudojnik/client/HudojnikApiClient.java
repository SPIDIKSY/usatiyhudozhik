package com.hudojnik.client;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.client.Minecraft;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

public final class HudojnikApiClient {
    private static final String BASE_URL = "http://127.0.0.1:8080/api/hudojnik";
    private static final URI STATUS_URI = URI.create(BASE_URL + "/status");
    private static final URI ACTION_URI = URI.create(BASE_URL + "/action");

    private final HttpClient httpClient;
    private final ScheduledExecutorService scheduler;
    private final AtomicReference<BotStatus> latestStatus = new AtomicReference<>(BotStatus.offline());

    public HudojnikApiClient() {
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(900))
                .build();
        this.scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "hudojnik-api-poller");
            t.setDaemon(true);
            return t;
        });
    }

    public void startPolling() {
        scheduler.scheduleWithFixedDelay(this::pollOnceSafe, 1000, 1500, TimeUnit.MILLISECONDS);
    }

    public BotStatus getStatus() {
        return latestStatus.get();
    }

    public void pollNow() {
        scheduler.execute(this::pollOnceSafe);
    }

    public void sendAction(String action, String message, Consumer<String> onResult) {
        JsonObject payload = new JsonObject();
        payload.addProperty("action", action);
        if (message != null && !message.isBlank()) {
            payload.addProperty("message", message.trim());
        }

        HttpRequest request = HttpRequest.newBuilder(ACTION_URI)
                .timeout(Duration.ofSeconds(2))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(payload.toString(), StandardCharsets.UTF_8))
                .build();

        httpClient.sendAsync(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    String feedback;
                    if (err != null) {
                        feedback = "Нет связи с ботом (127.0.0.1:8080)";
                    } else if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                        feedback = parseDispatched(resp.body());
                        pollNow();
                    } else {
                        feedback = parseError(resp.body(), resp.statusCode());
                    }
                    if (onResult != null) {
                        Minecraft.getInstance().execute(() -> onResult.accept(feedback));
                    }
                });
    }

    private void pollOnceSafe() {
        Minecraft mc = Minecraft.getInstance();
        if (mc == null || mc.level == null) {
            return;
        }
        try {
            HttpRequest request = HttpRequest.newBuilder(STATUS_URI)
                    .timeout(Duration.ofMillis(900))
                    .GET()
                    .build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (response.statusCode() >= 200 && response.statusCode() < 300) {
                latestStatus.set(parseStatus(response.body()));
            } else {
                latestStatus.set(BotStatus.offline());
            }
        } catch (Exception ignored) {
            latestStatus.set(BotStatus.offline());
        }
    }

    private static BotStatus parseStatus(String body) {
        JsonObject root = JsonParser.parseString(body).getAsJsonObject();
        boolean connected = getBool(root, "connected", false);
        boolean inGame = getBool(root, "inGame", false);
        boolean autonomous = getBool(root, "autonomousEnabled", false);

        JsonObject st = getObject(root, "status");
        String phase = st != null ? getString(st, "phase", "Свободен") : "Свободен";
        String detail = st != null ? getString(st, "detail", "") : "";
        String color = st != null ? getString(st, "color", "aqua") : "aqua";
        double health = st != null ? getDouble(st, "health", 20.0) : 0.0;
        double food = st != null ? getDouble(st, "food", 20.0) : 0.0;
        String cloud = st != null ? getString(st, "cloud", "") : "";

        JsonObject zone = getObject(root, "homeZone");
        String zoneLabel = "База не задана (свободный режим)";
        if (zone != null && zone.has("minX") && zone.has("maxX") && zone.has("minZ") && zone.has("maxZ")) {
            int cx = (zone.get("minX").getAsInt() + zone.get("maxX").getAsInt()) / 2;
            int cz = (zone.get("minZ").getAsInt() + zone.get("maxZ").getAsInt()) / 2;
            int w = zone.get("maxX").getAsInt() - zone.get("minX").getAsInt() + 1;
            int d = zone.get("maxZ").getAsInt() - zone.get("minZ").getAsInt() + 1;
            zoneLabel = "База: центр (" + cx + ", " + cz + "), " + w + "x" + d;
        }

        return new BotStatus(true, connected, inGame, phase, detail, color, health, food, autonomous, zoneLabel, cloud);
    }

    private static String parseDispatched(String body) {
        try {
            JsonObject obj = JsonParser.parseString(body).getAsJsonObject();
            String dispatched = getString(obj, "dispatched", "");
            String state = getString(obj, "state", "accepted");
            String prefix = "accepted".equals(state) ? "Принято: " : "Отправлено: ";
            return dispatched.isBlank() ? "Команда принята ботом" : prefix + dispatched;
        } catch (Exception ignored) {
            return "Команда принята ботом";
        }
    }

    private static String parseError(String body, int statusCode) {
        try {
            JsonObject obj = JsonParser.parseString(body).getAsJsonObject();
            String err = getString(obj, "error", "");
            if (!err.isBlank()) {
                return "Ошибка: " + err;
            }
        } catch (Exception ignored) {
            // fallback below
        }
        return "Ошибка API (" + statusCode + ")";
    }

    private static JsonObject getObject(JsonObject obj, String key) {
        if (obj == null || !obj.has(key)) return null;
        JsonElement el = obj.get(key);
        return el != null && el.isJsonObject() ? el.getAsJsonObject() : null;
    }

    private static String getString(JsonObject obj, String key, String def) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return def;
        return obj.get(key).getAsString();
    }

    private static boolean getBool(JsonObject obj, String key, boolean def) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return def;
        return obj.get(key).getAsBoolean();
    }

    private static double getDouble(JsonObject obj, String key, double def) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return def;
        return obj.get(key).getAsDouble();
    }
}
