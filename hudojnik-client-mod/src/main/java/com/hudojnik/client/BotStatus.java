package com.hudojnik.client;

public record BotStatus(
        boolean apiReachable,
        boolean connected,
        boolean inGame,
        String phase,
        String detail,
        String colorName,
        double health,
        double food,
        boolean autonomousEnabled,
        String homeZoneLabel,
        String cloudLabel
) {
    public static BotStatus offline() {
        return new BotStatus(
                false, false, false,
                "Бот не запущен", "", "red",
                0.0, 0.0, false, "База не задана", ""
        );
    }

    public int accentColorArgb() {
        if (!apiReachable || !connected) {
            return 0xFFFF5555;
        }
        return switch (colorName == null ? "" : colorName) {
            case "red" -> 0xFFFF5555;
            case "yellow" -> 0xFFFFD84D;
            case "green" -> 0xFF55FF55;
            case "aqua" -> 0xFF55FFFF;
            case "gray" -> 0xFFAAAAAA;
            case "gold" -> 0xFFFFAA00;
            default -> 0xFF55FFFF;
        };
    }

    public String summaryLine() {
        if (!apiReachable) {
            return "Усатый: бот не запущен";
        }
        if (!connected || !inGame) {
            return "Усатый: не на сервере";
        }
        String base = "Усатый: " + (phase == null || phase.isBlank() ? "Свободен" : phase);
        if (detail != null && !detail.isBlank()) {
            base += " (" + detail + ")";
        }
        if (health > 0 && health <= 7.0) {
            base += " · HP " + Math.round(health) + "/20";
        }
        return base;
    }
}
