package com.hudojnik.client;

import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;

public final class HudojnikControlScreen extends Screen {
    private static final int PANEL_WIDTH = 344;
    private static final int PANEL_HEIGHT = 216;

    private final HudojnikApiClient api;
    private EditBox commandBox;
    private String feedbackText = "";
    private long feedbackUntilMs = 0L;

    public HudojnikControlScreen(HudojnikApiClient api) {
        super(Component.literal("Усатый Художник — Панель управления"));
        this.api = api;
    }

    @Override
    protected void init() {
        api.pollNow();

        int left = (this.width - PANEL_WIDTH) / 2;
        int top = (this.height - PANEL_HEIGHT) / 2;
        int btnW = 160;
        int btnH = 20;
        int gapX = 8;
        int gapY = 24;
        int col1 = left + 8;
        int col2 = col1 + btnW + gapX;
        int rowY = top + 72;

        // Row 1: basic commands
        addActionButton(col1, rowY, btnW, btnH, "Стоп", "stop");
        addActionButton(col2, rowY, btnW, btnH, "Ко мне", "approach");

        // Row 2: follow + client-side /tp
        rowY += gapY;
        addActionButton(col1, rowY, btnW, btnH, "Иди за мной", "follow");
        addRenderableWidget(Button.builder(Component.literal("Телепорт сюда"), b -> teleportBotHere())
                .bounds(col2, rowY, btnW, btnH)
                .build());

        // Row 3: autonomy toggle
        rowY += gapY;
        addActionButton(col1, rowY, btnW, btnH, "Вкл. автономку", "island_resume");
        addActionButton(col2, rowY, btnW, btnH, "Пауза автономки", "island_pause");

        // Row 4: base zone management
        rowY += gapY;
        addActionButton(col1, rowY, btnW, btnH, "База здесь (33x33)", "island_here");
        addActionButton(col2, rowY, btnW, btnH, "Отвязать базу", "island_clear");

        // Row 5: free-form command input + send
        rowY += gapY + 4;
        this.commandBox = new EditBox(this.font, col1, rowY, 240, 20, Component.literal("Команда Усатому"));
        this.commandBox.setMaxLength(180);
        this.commandBox.setHint(Component.literal("Напиши приказ Усатому..."));
        addRenderableWidget(this.commandBox);

        addRenderableWidget(Button.builder(Component.literal("Отправить"), b -> sendCustomCommand())
                .bounds(col1 + 246, rowY, 82, 20)
                .build());

        // Footer: HUD toggle + close
        int footerY = top + PANEL_HEIGHT - 24;
        addRenderableWidget(Button.builder(hudButtonLabel(), b -> {
            HudojnikClientMod.hudEnabled = !HudojnikClientMod.hudEnabled;
            b.setMessage(hudButtonLabel());
        }).bounds(col1, footerY, 160, 18).build());

        addRenderableWidget(Button.builder(Component.literal("Закрыть"), b -> onClose())
                .bounds(col2, footerY, 160, 18)
                .build());

        this.setInitialFocus(this.commandBox);
    }

    private Component hudButtonLabel() {
        return Component.literal(HudojnikClientMod.hudEnabled ? "Верхний HUD: Вкл" : "Верхний HUD: Выкл");
    }

    private void addActionButton(int x, int y, int w, int h, String label, String action) {
        addRenderableWidget(Button.builder(Component.literal(label), b -> {
            setFeedback("Отправка команды...");
            api.sendAction(action, null, this::setFeedback);
        }).bounds(x, y, w, h).build());
    }

    private void sendCustomCommand() {
        if (commandBox == null) return;
        String text = commandBox.getValue().trim();
        if (text.isEmpty()) {
            setFeedback("Введи текст команды");
            return;
        }
        commandBox.setValue("");
        setFeedback("Отправка команды...");
        api.sendAction("message", text, this::setFeedback);
    }

    private void teleportBotHere() {
        Minecraft mc = Minecraft.getInstance();
        if (mc.player != null && mc.player.connection != null) {
            mc.player.connection.sendCommand("tp UsatyiHudojnik @s");
            setFeedback("Отправлено: /tp UsatyiHudojnik @s");
        } else {
            setFeedback("Игрок не подключён к серверу");
        }
    }

    private void setFeedback(String text) {
        this.feedbackText = text == null ? "" : text;
        this.feedbackUntilMs = System.currentTimeMillis() + 5000L;
    }

    @Override
    public void extractRenderState(GuiGraphicsExtractor graphics, int mouseX, int mouseY, float partialTick) {
        int left = (this.width - PANEL_WIDTH) / 2;
        int top = (this.height - PANEL_HEIGHT) / 2;

        // Semi-transparent panel background + accent border
        BotStatus st = api.getStatus();
        int accent = st.accentColorArgb();
        graphics.fill(left - 2, top - 2, left + PANEL_WIDTH + 2, top + PANEL_HEIGHT + 2, 0xCC12141A);
        graphics.fill(left - 2, top - 2, left + PANEL_WIDTH + 2, top, accent);

        super.extractRenderState(graphics, mouseX, mouseY, partialTick);

        // Title
        graphics.centeredText(this.font, this.title, this.width / 2, top + 6, 0xFFFFFFFF);

        // Status box
        int boxLeft = left + 8;
        int boxTop = top + 20;
        int boxRight = left + PANEL_WIDTH - 8;
        int boxBottom = top + 66;
        graphics.fill(boxLeft, boxTop, boxRight, boxBottom, 0xAA1C202B);
        graphics.fill(boxLeft, boxTop, boxLeft + 3, boxBottom, accent);

        graphics.text(this.font, st.summaryLine(), boxLeft + 8, boxTop + 5, accent, true);

        String statsLine;
        if (!st.apiReachable()) {
            statsLine = "Бот не запущен (нет ответа от 127.0.0.1:8080)";
        } else if (!st.connected() || !st.inGame()) {
            statsLine = "Бот отключён от Minecraft-сервера";
        } else {
            statsLine = String.format("HP: %.0f/20  ·  Голод: %.0f/20  ·  Автономка: %s",
                    st.health(), st.food(), st.autonomousEnabled() ? "ВКЛ" : "ПАУЗА");
        }
        graphics.text(this.font, statsLine, boxLeft + 8, boxTop + 18, 0xFFD8DEE9, false);
        graphics.text(this.font, st.homeZoneLabel(), boxLeft + 8, boxTop + 31, 0xFFA3B1C6, false);

        if (!feedbackText.isEmpty() && System.currentTimeMillis() < feedbackUntilMs) {
            graphics.centeredText(this.font, feedbackText, this.width / 2, top + PANEL_HEIGHT + 6, 0xFFFFD84D);
        }
    }

    @Override
    public boolean isPauseScreen() {
        return false;
    }
}
