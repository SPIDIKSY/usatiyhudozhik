package com.hudojnik.client;

import com.mojang.blaze3d.platform.InputConstants;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.keymapping.v1.KeyMappingHelper;
import net.fabricmc.fabric.api.client.rendering.v1.hud.HudElementRegistry;
import net.fabricmc.fabric.api.client.rendering.v1.hud.VanillaHudElements;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.resources.Identifier;

public final class HudojnikClientMod implements ClientModInitializer {
    public static final String MOD_ID = "hudojnik_control";
    public static volatile boolean hudEnabled = true;

    private static KeyMapping openPanelKey;
    private static HudojnikApiClient apiClient;

    @Override
    public void onInitializeClient() {
        apiClient = new HudojnikApiClient();
        apiClient.startPolling();

        KeyMapping.Category category = KeyMapping.Category.register(
                Identifier.fromNamespaceAndPath(MOD_ID, "controls")
        );
        openPanelKey = KeyMappingHelper.registerKeyMapping(new KeyMapping(
                "key.hudojnik_control.open_panel",
                InputConstants.Type.KEYBOARD,
                InputConstants.KEY_HOME,
                category
        ));

        ClientTickEvents.END_CLIENT_TICK.register(client -> {
            while (openPanelKey.consumeClick()) {
                if (client.gui.screen() == null) {
                    client.gui.setScreen(new HudojnikControlScreen(apiClient));
                }
            }
        });

        HudElementRegistry.attachElementAfter(
                VanillaHudElements.CHAT,
                Identifier.fromNamespaceAndPath(MOD_ID, "status_hud"),
                HudojnikClientMod::renderHud
        );
    }

    private static void renderHud(GuiGraphicsExtractor graphics, DeltaTracker deltaTracker) {
        if (!hudEnabled || apiClient == null) return;
        Minecraft mc = Minecraft.getInstance();
        if (mc.level == null || mc.gui.hud.isHidden()) return;

        BotStatus st = apiClient.getStatus();
        if (!st.apiReachable()) return;

        String line = st.summaryLine() + "  [Home]";
        int accent = st.accentColorArgb();
        int textWidth = mc.font.width(line);
        int x = 8;
        int y = 8;

        graphics.fill(x - 4, y - 3, x + textWidth + 6, y + 11, 0x9912141A);
        graphics.fill(x - 4, y - 3, x - 2, y + 11, accent);
        graphics.text(mc.font, line, x, y, accent, true);
    }
}
