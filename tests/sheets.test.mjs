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
        "Hoja 1": [["ID Reserva", "Fecha", "Hora Inicio", "Hora Fin", "Nombre", "Teléfono", "Email", "Servicio", "Precio", "Duración", "Notas", "Estado", "ID Evento", "Fecha Creación"],
            ["DIEGO-111111", "30/10/2026", "17:00", "17:30", "Pepe", "611222333", "", "Corte", "10€", "30", "", "CONFIRMADA", "ev-old", ""]],
        Configuracion: [Object.keys(DEFAULT_CONFIG), Object.values(DEFAULT_CONFIG)]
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
const readsOfBookings = () => calls.filter(c => c === "GET Hoja 1").length;

// ---------------------------------------------------------------- Pruebas

test("Sheets: reservar escribe la fila con el formato de la hoja y solo lee 'Reservas' 2 veces", async () => {
    const busy = await handleAction("CREATE", { ...client, date: FRIDAY, time: "17:00" }, ctx());
    assert.equal(busy.success, false); // ocupada por Pepe

    calls = [];
    const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx());
    assert.equal(r.success, true);
    assert.equal(readsOfBookings(), 2); // antes eran 4

    const row = tabs["Hoja 1"].at(-1);
    assert.equal(row[0], r.booking.bookingId);
    assert.equal(row[1], "30/10/2026"); // mismo formato de fecha que ya tenía la hoja
    assert.equal(row[8], "10€");
    assert.equal(row[11], "CONFIRMADA");
    assert.equal(row[12], "ev-2"); // ID del evento guardado en su fila
    assert.equal(tabs["Hoja 1"][1][4], "Pepe"); // la fila de otro cliente no se toca
});

test("Sheets: si otra reserva se cuela a la vez en la misma hora, la nueva queda como duplicada", async () => {
    const original = globalThis.fetch;
    let injected = false;
    globalThis.fetch = async (url, opts = {}) => {
        // Justo antes de que escribamos, otro cliente añade la misma hora
        if (!injected && (opts.method === "POST") && url.includes(":append")) {
            injected = true;
            tabs["Hoja 1"].push(["DIEGO-222222", "30/10/2026", "18:00", "18:30", "Rival", "622", "", "Corte", "10€", "30", "", "CONFIRMADA", "", ""]);
        }
        return original(url, opts);
    };
    try {
        const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx());
        assert.equal(r.success, false);
        assert.match(tabs["Hoja 1"].at(-1)[11], /CANCELADA \(duplicada\)/);
        assert.equal(tabs["Hoja 1"].at(-2)[11], "CONFIRMADA");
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
    assert.equal(tabs["Hoja 1"][1][11], "CANCELADA (barbería)");
    assert.equal(tabs["Hoja 1"][1][4], "Pepe");
    assert.ok(!events.some(e => e.id === "ev-old"));
    assert.equal((await handleAction("ADMIN_BOOKINGS", { token }, ctx())).bookings.length, 0);
});

test("Sheets: la pestaña Config con los nombres de la hoja de Make se lee y se guarda bien", async () => {
    // Encabezados y valores tal cual están en la hoja real de Diego (con el espacio y la coma final)
    tabs.Configuracion = [
        ["Temporada", "Horario_Manana", "Horario_Tarde", "Horario_Sabados", " Sabados_Tarde_Cerrado", "Dias_Cerrados", "Precios_Servicios"],
        ["Invierno", "10:00,10:30,11:00,11:30,12:00,12:30,13:00", "15:30,16:00,16:30,17:00,17:30,18:00,18:30,19:00,19:30,20:00,",
            "10:00,10:30,11:00,11:30,12:00,12:30,13:00,13:30", "SI", "0", DEFAULT_CONFIG.servicesJson]
    ];
    const cfg = await handleAction("GET_CONFIG", {}, ctx());
    assert.equal(cfg.morningSlots, "10:00,10:30,11:00,11:30,12:00,12:30,13:00");
    assert.match(cfg.afternoonSlots, /^15:30,.*20:00,$/);

    const day = await handleAction("GET_SLOTS", { date: "2026-11-02", duration: 30 }, ctx()); // lunes
    assert.equal(day.slots[0].time, "10:00");
    assert.ok(day.slots.some(s => s.time === "15:30"));
    assert.ok(!day.slots.some(s => s.time === "13:30" || s.time === "20:30"));

    const { token } = await handleAction("ADMIN_LOGIN", { password: "secreto-largo" }, ctx());
    const saved = await handleAction("SAVE_CONFIG", {
        token, temporada: "Verano", morningSlots: "09:30,10:00", afternoonSlots: "17:00,17:30",
        saturdaySlots: "10:00", saturdayAfternoonClosed: "SI", closedWeekdays: "0,1", servicesJson: DEFAULT_CONFIG.servicesJson
    }, ctx());
    assert.deepEqual(tabs.Configuracion[0][0], "Temporada"); // los encabezados no se tocan
    assert.deepEqual(tabs.Configuracion[1].slice(0, 6), ["Verano", "09:30,10:00", "17:00,17:30", "10:00", "SI", "0,1"]);
    assert.equal(saved.config.afternoonSlots, "17:00,17:30");
});

test("Sheets: si falta una columna en Config, guardar falla en vez de guardar a medias", async () => {
    tabs.Configuracion = [["Temporada", "Horario_Manana"], ["Invierno", "10:00"]];
    const { token } = await handleAction("ADMIN_LOGIN", { password: "secreto-largo" }, ctx());
    await assert.rejects(handleAction("SAVE_CONFIG", {
        token, morningSlots: "10:00", afternoonSlots: "17:00", saturdaySlots: "10:00", servicesJson: DEFAULT_CONFIG.servicesJson
    }, ctx()), /Faltan columnas/);
    assert.deepEqual(tabs.Configuracion[1], ["Invierno", "10:00"]);
});

// Casos reales encontrados en la hoja de Diego
const legacyRow = (id, date, time, end, name, phone, status, eventId = "") =>
    [id, date, time, end, name, phone, "", "Corte", "10€", "30", "", status, eventId, ""];

test("Hoja real: RECHAZADA no ocupa el hueco; PENDIENTE sí (por prudencia)", async () => {
    tabs["Hoja 1"].push(legacyRow("DIEGO-7211", "30/10/2026", "10:00", "10:30", "X", "600000001", "RECHAZADA"));
    tabs["Hoja 1"].push(legacyRow("DIEGO-4166", "30/10/2026", "11:00", "11:30", "Y", "600000002", "PENDIENTE"));
    const day = await handleAction("GET_SLOTS", { date: FRIDAY, duration: 30 }, ctx());
    assert.equal(day.slots.find(s => s.time === "10:00").available, true);
    assert.equal(day.slots.find(s => s.time === "11:00").available, false);
});

test("Hoja real: dos clientes distintos con el mismo código antiguo de 4 cifras", async () => {
    tabs["Hoja 1"].push(legacyRow("DIEGO-8696", "30/10/2026", "10:00", "10:30", "Ana", "600111111", "CONFIRMADA"));
    tabs["Hoja 1"].push(legacyRow("DIEGO-8696", "30/10/2026", "12:00", "12:30", "Luis", "600222222", "CONFIRMADA"));
    // Ana busca con su teléfono y encuentra SU cita, aunque la de Luis esté más abajo
    const found = await handleAction("LOOKUP", { bookingId: "8696", phone: "600111111" }, ctx());
    assert.equal(found.booking.time, "10:00");
    await handleAction("CANCEL", { bookingId: "8696", phone: "600111111" }, ctx());
    assert.equal(tabs["Hoja 1"].at(-2)[11], "CANCELADA");
    assert.equal(tabs["Hoja 1"].at(-1)[11], "CONFIRMADA"); // la de Luis sigue en pie

    // En el panel salen las dos, y Diego cancela la de Luis por su fila
    tabs["Hoja 1"].at(-2)[11] = "CONFIRMADA";
    const { token } = await handleAction("ADMIN_LOGIN", { password: "secreto-largo" }, ctx());
    const { bookings } = await handleAction("ADMIN_BOOKINGS", { token }, ctx());
    const luis = bookings.find(b => b.clientName === "Luis");
    assert.equal(bookings.filter(b => b.bookingId === "DIEGO-8696").length, 2);
    await handleAction("ADMIN_CANCEL", { token, bookingId: luis.bookingId, row: luis.row }, ctx());
    assert.equal(tabs["Hoja 1"].at(-1)[11], "CANCELADA (barbería)");
    assert.equal(tabs["Hoja 1"].at(-2)[11], "CONFIRMADA");
});

test("Hoja real: la misma cita guardada varias veces (reenvíos) sale una vez y se cancela entera", async () => {
    events.push({ id: "ev-a", start: { dateTime: "2026-10-30T18:00:00+01:00" }, end: { dateTime: "2026-10-30T18:30:00+01:00" } });
    events.push({ id: "ev-b", start: { dateTime: "2026-10-30T18:00:00+01:00" }, end: { dateTime: "2026-10-30T18:30:00+01:00" } });
    for (const ev of ["", "ev-a", "ev-b"]) tabs["Hoja 1"].push(legacyRow("DIEGO-555555", "30/10/2026", "18:00", "18:30", "Rep", "611999999", "CONFIRMADA", ev));
    const { token } = await handleAction("ADMIN_LOGIN", { password: "secreto-largo" }, ctx());
    const { bookings } = await handleAction("ADMIN_BOOKINGS", { token }, ctx());
    assert.equal(bookings.filter(b => b.bookingId === "DIEGO-555555").length, 1);

    await handleAction("CANCEL", { bookingId: "DIEGO-555555", phone: "611999999" }, ctx());
    assert.deepEqual(tabs["Hoja 1"].slice(-3).map(r => r[11]), ["CANCELADA", "CANCELADA", "CANCELADA"]);
    assert.ok(!events.some(e => e.id === "ev-a" || e.id === "ev-b"));
    const day = await handleAction("GET_SLOTS", { date: FRIDAY, duration: 30 }, ctx());
    assert.equal(day.slots.find(s => s.time === "18:00").available, true);
});

test("El Calendar manda: si Diego borra el evento de una cita, el hueco queda libre", async () => {
    // Cita con evento que Diego ha borrado a mano del Calendar → libre
    tabs["Hoja 1"].push(legacyRow("DIEGO-739297", "30/10/2026", "18:30", "19:00", "Borrada", "622000000", "CONFIRMADA", "ev-borrado"));
    // Cita sin evento todavía (otro cliente reservando justo ahora) → sigue ocupada
    tabs["Hoja 1"].push(legacyRow("DIEGO-100200", "30/10/2026", "19:30", "20:00", "Creándose", "633000000", "CONFIRMADA", ""));
    const day = await handleAction("GET_SLOTS", { date: FRIDAY, duration: 30 }, ctx());
    assert.equal(day.slots.find(s => s.time === "18:30").available, true);
    assert.equal(day.slots.find(s => s.time === "19:30").available, false);
    assert.equal(day.slots.find(s => s.time === "17:00").available, false); // Pepe: evento ev-old sigue en el Calendar
});

test("Buscar por código es exacto: 645001 no encuentra DIEGO-6450 ni al revés", async () => {
    tabs["Hoja 1"].push(legacyRow("DIEGO-6450", "30/10/2026", "10:00", "10:30", "Corto", "644000000", "CONFIRMADA"));
    tabs["Hoja 1"].push(legacyRow("DIEGO-645001", "30/10/2026", "11:00", "11:30", "Largo", "644000000", "CONFIRMADA"));
    const look = (code) => handleAction("LOOKUP", { bookingId: code, phone: "644000000" }, ctx());
    assert.equal((await look("645001")).booking.time, "11:00");
    assert.equal((await look("diego-6450")).booking.time, "10:00");
    assert.equal((await look("645")).found, false);
    assert.equal((await look("64500")).found, false);
    assert.equal((await look("6450012")).found, false);
});

test("Sheets: cancelar como cliente sigue funcionando y lee la hoja una sola vez", async () => {
    calls = [];
    const r = await handleAction("CANCEL", { bookingId: "111111", phone: "+34 611 222 333" }, ctx());
    assert.equal(r.success, true);
    assert.equal(readsOfBookings(), 1);
    assert.equal(tabs["Hoja 1"][1][11], "CANCELADA");
});
