import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

// Separate from the invitation, RSVP and seating registries. Keys follow a
// household or split seat when an admin changes the table assignment.
const KEY = "names-v1";
const reply = (data, status = 200) =>
    Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

function validId(id) {
    return typeof id === "string" && id.length > 0 && id.length <= 160 &&
        !/[\u0000-\u001f\u007f]/u.test(id);
}
function validList(names) {
    return Array.isArray(names) && names.length <= 100 &&
        names.every(name => typeof name === "string" && name.trim() &&
            name.length <= 150 && !/[\u0000-\u001f\u007f]/u.test(name));
}
function validChange(row) {
    return row && validId(row.code) && (row.seat === null || validId(row.seat)) &&
        validList(row.names) && validList(row.previous) &&
        (row.seat === null || row.names.length <= 1);
}
const keyFor = row => JSON.stringify([row.code, row.seat]);
const conflict = () => reply({
    error: "Print names changed in another session. Copy your edits, then reopen the editor to review the latest names."
}, 409);

export default async function handler(request) {
    const expected = Buffer.from(process.env.INVITE_ADMIN_SECRET || "");
    const provided = Buffer.from(request.headers.get("x-admin-secret") || "");
    if (!expected.length) return reply({ error: "Admin access is not configured." }, 503);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
        return reply({ error: "Unauthorized." }, 401);
    if (!["GET", "POST"].includes(request.method))
        return reply({ error: "Method not allowed." }, 405);

    let changes;
    if (request.method === "POST") {
        const raw = await request.text();
        if (Buffer.byteLength(raw) > 1500000) return reply({error:"Save fewer names at once."}, 413);
        try { changes = JSON.parse(raw)?.changes; } catch { /* validated below */ }
        if (!Array.isArray(changes) || changes.length < 1 || changes.length > 2000 ||
            !changes.every(validChange) || new Set(changes.map(keyFor)).size !== changes.length)
            return reply({ error: "Invalid print names. Use up to 150 characters per name." }, 400);
    }

    try {
        const store = getStore("wedding-seating-print-names");
        for (let attempt = 0; attempt < 3; attempt++) {
            const current = await store.getWithMetadata(KEY, {type:"json", consistency:"strong"});
            const rows = current ? current.data : [];
            if (!Array.isArray(rows)) throw new Error("Unexpected registry format");
            if (!changes) return reply({ entries:rows });
            const records = new Map(rows.map(row => [keyFor(row), row]));
            for (const change of changes) {
                const key = keyFor(change);
                const previous = records.get(key)?.names || [];
                const names = change.names.map(name => name.trim());
                if (JSON.stringify(previous) === JSON.stringify(names)) continue;
                if (JSON.stringify(previous) !== JSON.stringify(change.previous)) return conflict();
                if (names.length) records.set(key, {code:change.code, seat:change.seat, names});
                else records.delete(key);
            }
            const entries = Array.from(records.values());
            if (current && !current.etag) throw new Error("Missing version");
            const result = await store.setJSON(KEY, entries,
                current ? { onlyIfMatch:current.etag } : { onlyIfNew:true });
            if (result?.modified !== false) return reply({ entries });
        }
        return conflict();
    } catch {
        return reply({error:"Print names are unavailable. Check the Netlify function and retry."}, 500);
    }
}
