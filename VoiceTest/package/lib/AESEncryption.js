"use strict";

const crypto = require("node:crypto");
const { StoredData } = require("./StoredData");

function getKey() {
    const secret = StoredData.secretPacketData.secret;
    if (!secret) throw new Error("Voice secret missing");

    const key = Buffer.alloc(16);
    key.writeBigInt64BE(secret.mostSignificantBits, 0);
    key.writeBigInt64BE(secret.leastSignificantBits, 8);
    return key;
}

function encrypt(data) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
        "aes-128-gcm", getKey(), iv
    );

    const encrypted = Buffer.concat([
        cipher.update(data),
        cipher.final()
    ]);

    return Buffer.concat([
        iv, encrypted, cipher.getAuthTag()
    ]);
}

function decrypt(payload) {
    payload = Buffer.from(payload);

    if (payload.length < 28) {
        throw new Error("Invalid encrypted packet");
    }

    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(-16);
    const data = payload.subarray(12, -16);

    const decipher = crypto.createDecipheriv(
        "aes-128-gcm", getKey(), iv
    );

    decipher.setAuthTag(tag);

    return Buffer.concat([
        decipher.update(data),
        decipher.final()
    ]);
}

exports.AESEncryption = { encrypt, decrypt };
