export class ResourceReservation {
    constructor() {
        this.reservations = new Map();
    }

    reserve(ownerId, itemsMap = {}) {
        if (!ownerId) throw new Error('ownerId is required');
        const clean = {};
        for (const [name, qty] of Object.entries(itemsMap || {})) {
            const count = Number(qty);
            if (name && Number.isFinite(count) && count > 0) {
                clean[name] = (clean[name] || 0) + Math.ceil(count);
            }
        }
        const existing = this.reservations.get(ownerId) || {};
        for (const [name, qty] of Object.entries(clean)) {
            existing[name] = Math.max(existing[name] || 0, qty);
        }
        this.reservations.set(ownerId, existing);
        return { ...existing };
    }

    release(ownerId, itemName = null) {
        if (!this.reservations.has(ownerId)) return false;
        if (!itemName) {
            return this.reservations.delete(ownerId);
        }
        const entry = this.reservations.get(ownerId);
        delete entry[itemName];
        if (Object.keys(entry).length === 0) {
            this.reservations.delete(ownerId);
        }
        return true;
    }

    getReservedTotal(itemName, excludeOwner = null) {
        let total = 0;
        for (const [owner, items] of this.reservations.entries()) {
            if (excludeOwner && owner === excludeOwner) continue;
            if (items[itemName]) total += items[itemName];
        }
        return total;
    }

    getAvailable(itemName, inventoryCount, requesterOwner = null) {
        const reservedByOthers = this.getReservedTotal(itemName, requesterOwner);
        return Math.max(0, Number(inventoryCount || 0) - reservedByOthers);
    }

    snapshot() {
        const out = {};
        for (const [owner, items] of this.reservations.entries()) {
            out[owner] = { ...items };
        }
        return out;
    }
}
