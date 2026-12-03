import settings from '../settings.js';

export function addBrowserViewer(bot, count_id) {
    if (!settings.render_bot_view) return;
    void import('prismarine-viewer')
        .then((mod) => {
            const mineflayerViewer = mod.default?.mineflayer || mod.mineflayer;
            mineflayerViewer?.(bot, { port: 3000 + count_id, firstPerson: true });
        })
        .catch((err) => {
            console.warn('[BrowserViewer] failed to load:', err?.message || err);
        });
}