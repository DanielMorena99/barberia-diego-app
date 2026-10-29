// Acceso a Google Sheets y Google Calendar con una cuenta de servicio (sin librerías externas).
import crypto from "node:crypto";
import { madridOffset, addDays, TIME_ZONE } from "./schedule.mjs";

const SCOPES = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/calendar";
let cachedToken = null;
let tokenExpiresAt = 0;

export function googleConfigured(env = process.env) {
    return Boolean(env.GOOGLE_CLIENT_EMAIL && env.GOOGLE_PRIVATE_KEY && env.GOOGLE_SHEET_ID);
}

async function getAccessToken(env) {
    const now = Math.floor(Date.now() / 1000);
    if (cachedToken && now < tokenExpiresAt - 60) return cachedToken;

    const key = env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n");
    const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
        iss: env.GOOGLE_CLIENT_EMAIL, scope: SCOPES, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600
    })}`;
    const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(key, "base64url");

    const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` })
    });
    if (!res.ok) throw new Error(`Google auth ${res.status}: ${await res.text()}`);
    const data = await res.json();
    cachedToken = data.access_token;
    tokenExpiresAt = now + (data.expires_in || 3600);
    return cachedToken;
}

async function googleFetch(env, url, options = {}) {
    const token = await getAccessToken(env);
    const res = await fetch(url, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) }
    });
    if (!res.ok && res.status !== 204 && res.status !== 410) {
        throw new Error(`Google API ${res.status} ${url.split("?")[0]}: ${await res.text()}`);
    }
    return res.status === 204 || res.status === 410 ? null : res.json();
}

// ---------------------------------------------------------------- Sheets

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const tabRange = (tab, range = "") => encodeURIComponent(`'${tab.replace(/'/g, "''")}'${range ? "!" + range : ""}`);

export async function readTab(env, tab) {
    const data = await googleFetch(env, `${SHEETS}/${env.GOOGLE_SHEET_ID}/values/${tabRange(tab)}?valueRenderOption=FORMATTED_VALUE`);
    return data.values || [];
}

export async function appendRow(env, tab, row) {
    const data = await googleFetch(env, `${SHEETS}/${env.GOOGLE_SHEET_ID}/values/${tabRange(tab, "A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
        method: "POST",
        body: JSON.stringify({ values: [row] })
    });
    // "Reservas!A57:N57" → 57
    const m = (data.updates?.updatedRange || "").match(/!A?(\d+)/i) || (data.updates?.updatedRange || "").match(/(\d+):/);
    return m ? parseInt(m[1], 10) : null;
}

// rowNumber empieza en 1 (la fila 1 son los encabezados)
export async function updateRow(env, tab, rowNumber, row) {
    await googleFetch(env, `${SHEETS}/${env.GOOGLE_SHEET_ID}/values/${tabRange(tab, `A${rowNumber}`)}?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [row] })
    });
}

// ---------------------------------------------------------------- Calendar

const CAL = "https://www.googleapis.com/calendar/v3/calendars";
const calId = (env) => encodeURIComponent(env.GOOGLE_CALENDAR_ID || "primary");

export async function listDayEvents(env, date) {
    const off = madridOffset(date);
    const params = new URLSearchParams({
        timeMin: `${date}T00:00:00${off}`,
        timeMax: `${addDays(date, 1)}T00:00:00${madridOffset(addDays(date, 1))}`,
        singleEvents: "true",
        maxResults: "250",
        timeZone: TIME_ZONE
    });
    const data = await googleFetch(env, `${CAL}/${calId(env)}/events?${params}`);
    return data.items || [];
}

export async function createEvent(env, b) {
    const data = await googleFetch(env, `${CAL}/${calId(env)}/events`, {
        method: "POST",
        body: JSON.stringify({
            summary: `💈 ${b.serviceName} - ${b.clientName}`,
            description: `Código: #${b.bookingId}\nCliente: ${b.clientName}\nTeléfono: ${b.clientPhone}\nEmail: ${b.clientEmail || "-"}\nServicio: ${b.serviceName}\nPrecio: ${b.price}\nNotas: ${b.clientNotes || "-"}`,
            start: { dateTime: `${b.date}T${b.time}:00`, timeZone: TIME_ZONE },
            end: { dateTime: `${b.date}T${b.endTime}:00`, timeZone: TIME_ZONE },
            extendedProperties: { private: { bookingId: b.bookingId } }
        })
    });
    return data.id;
}

export async function deleteEvent(env, eventId) {
    if (!eventId) return;
    await googleFetch(env, `${CAL}/${calId(env)}/events/${encodeURIComponent(eventId)}`, { method: "DELETE" });
}
