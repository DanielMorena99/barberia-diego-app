// Prueba el camino real (Google Sheets + Calendar) con un Google falso: sin red ni credenciales.
// Sirve para comprobar que reservar/cancelar escribe bien la hoja y que no se lee "Reservas" más veces de las necesarias.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { handleAction } from "../netlify/lib/actions.mjs";
import { createStore } from "../netlify/lib/store.mjs";
import { DEFAULT_CONFIG } from "../netlify/lib/schedule.mjs";

const NOW = new Date("2026-10-28T17:00:00Z"); // miércoles 18:00 en Madrid
const FRIDAY = "2026-10-30";
const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const env = {
    GOOGLE_CLIENT_EMAIL: "robot@test.iam.gserviceaccount.com", GOOGLE_PRIVATE_KEY: privateKey, GOOGLE_SHEET_ID: "hoja",
    GOOGLE_CALENDAR_ID: "diego@test.test", ADMIN_PASSWORD: "secreto-largo", NOTIFY_EMAIL: ""
};
const client = { serviceId: "srv-1", clientName: "Ana", clientPhone: "600 111 222", clientEmail: "" };

// ---------------------------------------------------------------- Google falso
let tabs, events, calls;
beforeEach(() => {
    tabs = {
        Reservas: [["ID Reserva", "Fecha", "Hora Inicio", "Hora Fin", "Nombre", "Teléfono", "Email", "Servicio", "Precio", "Duración", "Notas", "Estado", "ID Evento", "Fecha Creación"],
            ["DIEGO-111111", "30/10/2026", "17:00", "17:30", "Pepe", "611222333", "", "Corte", "10€", "30", "", "CONFIRMADA", "ev-old", ""]],
        Config: [Object.keys(DEFAULT_CONFIG), Object.values(DEFAULT_CONFIG)]
    };
    events = [{ id: "ev-old", start: { dateTime: "2026-10-30T17:00:00+01:00" }, end: { dateTime: "2026-10-30T17:30:00+01:00" } }];
    calls = [];
});

globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url), method = opts.method || "GET";
    const reply = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
    if (u.hostname === "oauth2.googleapis.com") return reply({ access_token: "tok", expires_in: 3600 });

    if (u.hostname === "sheets.googleapis.com") {
        const range = decodeURIComponent(u.pathname.split("/values/")[1]).replace(/:append$/, "");
        const tab = range.match(/^'(.+?)'/)[1];
        const rowNum = Number((range.match(/!A(\d+)/) || [])[1]);
        calls.push(`${method} ${tab}`);
        if (method === "GET") return reply({ values: tabs[tab].map(r => [...r]) });
        const [row] = JSON.parse(opts.body).values;
        if (method === "POST") {
            tabs[tab].push(row);
            const n = tabs[tab].length;
            return reply({ updates: { updatedRange: `'${tab}'!A${n}:N${n}` } });
        }
        tabs[tab][rowNum - 1] = row;
        return reply({});
    }

    if (u.hostname === "www.googleapis.com") {
        calls.push(`${method} calendar`);
        if (method === "GET") return reply({ items: events });
        if (method === "POST") {
            const ev = { id: `ev-${events.length + 1}`, ...JSON.parse(opts.body) };
            events.push(ev);
            return reply({ id: ev.id });
        }
        const id = decodeURIComponent(u.pathname.split("/").pop());
        events = events.filter(e => e.id !== id);
        return reply(null, 204);
    }
    throw new Error("URL inesperada " + url);
};

const ctx = () => ({ store: createStore(env), env, now: NOW, siteUrl: "https://barberia.example" });
const readsOfBookings = () => calls.filter(c => c === "GET Reservas").length;

// ---------------------------------------------------------------- Pruebas

test("Sheets: reservar escribe la fila con el formato de la hoja y solo lee 'Reservas' 2 veces", async () => {
    const busy = await handleAction("CREATE", { ...client, date: FRIDAY, time: "17:00" }, ctx());
    assert.equal(busy.success, false); // ocupada por Pepe

    calls = [];
    const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx());
    assert.equal(r.success, true);
    assert.equal(readsOfBookings(), 2); // antes eran 4

    const row = tabs.Reservas.at(-1);
    assert.equal(row[0], r.booking.bookingId);
    assert.equal(row[1], "30/10/2026"); // mismo formato de fecha que ya tenía la hoja
    assert.equal(row[8], "10€");
    assert.equal(row[11], "CONFIRMADA");
    assert.equal(row[12], "ev-2"); // ID del evento guardado en su fila
    assert.equal(tabs.Reservas[1][4], "Pepe"); // la fila de otro cliente no se toca
});

test("Sheets: si otra reserva se cuela a la vez en la misma hora, la nueva queda como duplicada", async () => {
    const original = globalThis.fetch;
    let injected = false;
    globalThis.fetch = async (url, opts = {}) => {
        // Justo antes de que escribamos, otro cliente añade la misma hora
        if (!injected && (opts.method === "POST") && url.includes(":append")) {
            injected = true;
            tabs.Reservas.push(["DIEGO-222222", "30/10/2026", "18:00", "18:30", "Rival", "622", "", "Corte", "10€", "30", "", "CONFIRMADA", "", ""]);
        }
        return original(url, opts);
    };
    try {
        const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx());
        assert.equal(r.success, false);
        assert.match(tabs.Reservas.at(-1)[11], /CANCELADA \(duplicada\)/);
        assert.equal(tabs.Reservas.at(-2)[11], "CONFIRMADA");
    } finally {
        globalThis.fetch = original;
    }
});

test("Sheets: Diego cancela desde el panel → hoja, Calendar y lista actualizados", async () => {
    const { token } = await handleAction("ADMIN_LOGIN", { password: "secreto-largo" }, ctx());
    const { bookings } = await handleAction("ADMIN_BOOKINGS", { token }, ctx());
    assert.deepEqual(bookings.map(b => b.bookingId), ["DIEGO-111111"]);

    calls = [];
    const r = await handleAction("ADMIN_CANCEL", { token, bookingId: "DIEGO-111111" }, ctx());
    assert.equal(r.success, true);
    assert.equal(readsOfBookings(), 1); // antes eran 2
    assert.equal(tabs.Reservas[1][11], "CANCELADA (barbería)");
    assert.equal(tabs.Reservas[1][4], "Pepe");
    assert.ok(!events.some(e => e.id === "ev-old"));
    assert.equal((await handleAction("ADMIN_BOOKINGS", { token }, ctx())).bookings.length, 0);
});

test("Sheets: cancelar como cliente sigue funcionando y lee la hoja una sola vez", async () => {
    calls = [];
    const r = await handleAction("CANCEL", { bookingId: "111111", phone: "+34 611 222 333" }, ctx());
    assert.equal(r.success, true);
    assert.equal(readsOfBookings(), 1);
    assert.equal(tabs.Reservas[1][11], "CANCELADA");
});
