// Capa de datos. En producción usa tu Google Sheets + Google Calendar.
// En local (sin credenciales de Google) usa un archivo JSON, para poder probar sin tocar datos reales.
import fs from "node:fs";
import path from "node:path";
import * as google from "./google.mjs";
import { DEFAULT_CONFIG, madridOffset } from "./schedule.mjs";

export const STATUS_CONFIRMED = "CONFIRMADA";
export const STATUS_CANCELLED = "CANCELADA";
export const isCancelled = (status) => /cancel/i.test(String(status || ""));

// Nombres de columna aceptados para cada dato (se comparan sin mayúsculas, tildes ni "(B)" del final)
const BOOKING_COLUMNS = {
    id: ["id reserva", "id", "bookingid", "codigo", "codigo reserva"],
    date: ["fecha", "date", "fecha cita"],
    time: ["hora inicio", "hora", "time", "inicio"],
    endTime: ["hora fin", "endtime", "hora final", "fin"],
    clientName: ["nombre", "cliente", "nombre cliente", "clientname"],
    clientPhone: ["telefono", "phone", "clientphone", "movil"],
    clientEmail: ["email", "correo", "clientemail", "correo electronico"],
    serviceName: ["servicio", "servicename"],
    price: ["precio", "price"],
    duration: ["duracion", "duration"],
    clientNotes: ["notas", "clientnotes", "observaciones"],
    status: ["estado", "status"],
    eventId: ["id evento", "event id", "eventid", "calendar event id", "id calendar", "id evento calendar", "evento"],
    createdAt: ["fecha creacion", "createdat", "creado", "creada"]
};

const CONFIG_KEYS = ["temporada", "morningSlots", "afternoonSlots", "saturdaySlots", "saturdayAfternoonClosed", "closedWeekdays", "servicesJson", "updatedAt"];

export function normalizeHeader(h) {
    return String(h || "")
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/\([^)]*\)\s*$/, "")
        .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function mapBookingHeaders(headerRow) {
    const map = {};
    headerRow.forEach((h, idx) => {
        const n = normalizeHeader(h);
        for (const [field, aliases] of Object.entries(BOOKING_COLUMNS)) {
            if (map[field] === undefined && aliases.includes(n)) map[field] = idx;
        }
    });
    return map;
}

// "28/10/2026" o "2026-10-28" → "2026-10-28"
export function normalizeDate(val) {
    const s = String(val || "").trim();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return s;
}

export function normalizeTime(val) {
    const m = String(val || "").match(/(\d{1,2}):(\d{2})/);
    return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "";
}

// ---------------------------------------------------------------- Google Sheets

function createSheetsStore(env) {
    const bookingsTab = env.SHEET_BOOKINGS_TAB || "Reservas";
    const configTab = env.SHEET_CONFIG_TAB || "Config";

    // La última lectura de "Reservas" se reutiliza dentro de la misma petición para no leer la hoja varias veces.
    // listBookings() siempre lee de nuevo; añadir/actualizar usan esa lectura y la invalidan al escribir.
    let cachedTable = null;

    async function loadBookingsTable({ fresh = false } = {}) {
        if (cachedTable && !fresh) return cachedTable;
        const rows = await google.readTab(env, bookingsTab);
        if (rows.length === 0) throw new Error(`La pestaña "${bookingsTab}" está vacía o no existe.`);
        const header = rows[0];
        const map = mapBookingHeaders(header);
        for (const required of ["id", "date", "time", "status"]) {
            if (map[required] === undefined) throw new Error(`No encuentro la columna "${required}" en la pestaña "${bookingsTab}". Encabezados: ${header.join(" | ")}`);
        }
        // Mantener el mismo formato de fecha que ya hay en la hoja
        const sampleDate = rows.slice(1).map(r => r[map.date]).find(Boolean) || "";
        const dateStyle = /^\d{1,2}\/\d{1,2}\/\d{4}/.test(sampleDate) ? "dmy" : "iso";
        cachedTable = { rows, header, map, dateStyle };
        return cachedTable;
    }

    function rowToBooking(row, map, rowNumber) {
        const get = (f) => (map[f] === undefined ? "" : String(row[map[f]] ?? "").trim());
        return {
            row: rowNumber,
            bookingId: get("id"),
            date: normalizeDate(get("date")),
            time: normalizeTime(get("time")),
            endTime: normalizeTime(get("endTime")),
            clientName: get("clientName"),
            clientPhone: get("clientPhone"),
            clientEmail: get("clientEmail"),
            serviceName: get("serviceName"),
            price: get("price"),
            duration: parseInt(get("duration"), 10) || 30,
            clientNotes: get("clientNotes"),
            status: get("status"),
            eventId: get("eventId"),
            createdAt: get("createdAt")
        };
    }

    function bookingToRow(b, header, map, dateStyle, existingRow = []) {
        const row = header.map((_, i) => existingRow[i] ?? "");
        const date = dateStyle === "dmy" && b.date ? b.date.split("-").reverse().join("/") : b.date;
        const values = { ...b, id: b.bookingId, date };
        for (const [field, idx] of Object.entries(map)) {
            if (values[field] !== undefined) row[idx] = String(values[field]);
        }
        return row;
    }

    return {
        kind: "sheets",

        async getConfig() {
            const rows = await google.readTab(env, configTab);
            if (rows.length < 2) return { ...DEFAULT_CONFIG };
            const cfg = { ...DEFAULT_CONFIG };
            rows[0].forEach((h, i) => {
                const key = CONFIG_KEYS.find(k => normalizeHeader(k) === normalizeHeader(h));
                if (key && rows[1][i] !== undefined && rows[1][i] !== "") cfg[key] = rows[1][i];
            });
            return cfg;
        },

        async saveConfig(cfg) {
            const rows = await google.readTab(env, configTab);
            if (rows.length === 0) throw new Error(`La pestaña "${configTab}" no tiene encabezados.`);
            const header = rows[0];
            const row = header.map((h, i) => {
                const key = CONFIG_KEYS.find(k => normalizeHeader(k) === normalizeHeader(h));
                return key && cfg[key] !== undefined ? String(cfg[key]) : (rows[1]?.[i] ?? "");
            });
            await google.updateRow(env, configTab, 2, row);
        },

        async listBookings() {
            const { rows, map } = await loadBookingsTable({ fresh: true });
            return rows.slice(1).map((r, i) => rowToBooking(r, map, i + 2)).filter(b => b.bookingId);
        },

        async addBooking(b) {
            const { header, map, dateStyle } = await loadBookingsTable();
            cachedTable = null;
            return google.appendRow(env, bookingsTab, bookingToRow(b, header, map, dateStyle));
        },

        async updateBooking(rowNumber, patch) {
            const { rows, header, map, dateStyle } = await loadBookingsTable();
            const existing = rows[rowNumber - 1] || [];
            const current = rowToBooking(existing, map, rowNumber);
            cachedTable = null;
            await google.updateRow(env, bookingsTab, rowNumber, bookingToRow({ ...current, ...patch }, header, map, dateStyle, existing));
        },

        listDayEvents: (date) => google.listDayEvents(env, date),
        createEvent: (b) => google.createEvent(env, b),
        deleteEvent: (id) => google.deleteEvent(env, id)
    };
}

// ---------------------------------------------------------------- Local (archivo JSON)

export function createLocalStore(file) {
    const load = () => {
        try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { config: { ...DEFAULT_CONFIG }, bookings: [], events: [] }; }
    };
    const save = (db) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db, null, 2)); };

    return {
        kind: "local",
        async getConfig() { return { ...DEFAULT_CONFIG, ...load().config }; },
        async saveConfig(cfg) { const db = load(); db.config = { ...db.config, ...cfg }; save(db); },
        async listBookings() { return load().bookings.map((b, i) => ({ ...b, row: i + 2 })); },
        async addBooking(b) { const db = load(); db.bookings.push(b); save(db); return db.bookings.length + 1; },
        async updateBooking(row, patch) { const db = load(); Object.assign(db.bookings[row - 2], patch); save(db); },
        async listDayEvents(date) {
            const db = load();
            return db.events.filter(e => (e.start.date || e.start.dateTime.slice(0, 10)) <= date && (e.end.date || e.end.dateTime.slice(0, 10)) >= date);
        },
        async createEvent(b) {
            const db = load();
            const id = "local-" + b.bookingId;
            db.events.push({ id, summary: b.serviceName, start: { dateTime: `${b.date}T${b.time}:00${madridOffset(b.date)}` }, end: { dateTime: `${b.date}T${b.endTime}:00${madridOffset(b.date)}` } });
            save(db);
            return id;
        },
        async deleteEvent(id) { const db = load(); db.events = db.events.filter(e => e.id !== id); save(db); }
    };
}

export function createStore(env = process.env) {
    if (google.googleConfigured(env)) return createSheetsStore(env);
    if (env.LOCAL_DEV === "1") return createLocalStore(env.LOCAL_DB_FILE || path.join(process.cwd(), "data-local", "db.json"));
    throw new Error("Faltan las variables de Google (GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_SHEET_ID).");
}
