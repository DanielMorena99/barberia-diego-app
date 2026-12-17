import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { computeDaySlots, eventToRange, madridOffset, minutesUntil, parseWeekdays, DEFAULT_CONFIG } from "../netlify/lib/schedule.mjs";
import { handleAction, samePhone } from "../netlify/lib/actions.mjs";
import { createLocalStore, mapBookingHeaders, normalizeDate } from "../netlify/lib/store.mjs";
import { templates } from "../netlify/lib/mail.mjs";

// Miércoles 28/10/2026 a las 18:00 en Madrid (UTC+1)
const NOW = new Date("2026-10-28T17:00:00Z");
const FRIDAY = "2026-10-30";
const env = { ADMIN_EMAIL: "diego@test.test", ADMIN_PASSWORD: "secreto-largo", NOTIFY_EMAIL: "" };

function freshStore() {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "barberia-")), "db.json");
    return createLocalStore(file);
}
const ctx = (store) => ({ store, env, now: NOW });
const client = { serviceId: "srv-1", clientName: "Ana", clientPhone: "600 111 222", clientEmail: "" };

test("solo existen los turnos del horario: nada de 21:00", () => {
    const day = computeDaySlots({ date: FRIDAY, duration: 30, config: DEFAULT_CONFIG, busyRanges: [], now: NOW });
    assert.equal(day.closed, false);
    assert.equal(day.slots.at(-1).time, "20:30");
    assert.ok(!day.slots.some(s => s.time === "21:00"));
});

test("hoy no se ofrecen turnos que ya han pasado", () => {
    const day = computeDaySlots({ date: "2026-10-28", duration: 30, config: DEFAULT_CONFIG, busyRanges: [], now: NOW });
    assert.equal(day.slots[0].time, "18:30"); // 18:00 + 15 min de margen
});

test("domingo cerrado, sábado sin tarde, fecha pasada y demasiado lejana", () => {
    const opts = { duration: 30, config: DEFAULT_CONFIG, busyRanges: [], now: NOW };
    assert.equal(computeDaySlots({ ...opts, date: "2026-11-01" }).closed, true);
    assert.equal(computeDaySlots({ ...opts, date: "2026-10-31" }).slots.at(-1).time, "13:30");
    assert.equal(computeDaySlots({ ...opts, date: "2026-10-27" }).closed, true);
    assert.equal(computeDaySlots({ ...opts, date: "2027-06-01" }).closed, true);
});

test("servicio largo ocupa una hora y choca con citas de la siguiente media hora", () => {
    const day = computeDaySlots({ date: FRIDAY, duration: 45, config: DEFAULT_CONFIG, busyRanges: [{ start: 17 * 60 + 30, end: 18 * 60 }], now: NOW });
    assert.equal(day.slots.find(s => s.time === "17:00").available, false);
    assert.equal(day.slots.find(s => s.time === "17:00").endTime, "18:00");
    assert.equal(day.slots.find(s => s.time === "18:00").available, true);
});

test("eventos de Calendar: todo el día, varios días y cambio de hora", () => {
    assert.deepEqual(eventToRange({ start: { date: "2026-10-29" }, end: { date: "2026-11-02" } }, FRIDAY), { start: 0, end: 1440 });
    assert.equal(eventToRange({ start: { date: "2026-10-29" }, end: { date: "2026-10-30" } }, FRIDAY), null);
    assert.deepEqual(eventToRange({ start: { dateTime: "2026-10-30T17:00:00+01:00" }, end: { dateTime: "2026-10-30T17:30:00+01:00" } }, FRIDAY), { start: 1020, end: 1050 });
    assert.deepEqual(eventToRange({ start: { dateTime: "2026-10-29T20:00:00+01:00" }, end: { dateTime: "2026-10-30T11:00:00+01:00" } }, FRIDAY), { start: 0, end: 660 });
    assert.equal(eventToRange({ transparency: "transparent", start: { dateTime: "2026-10-30T17:00:00+01:00" }, end: { dateTime: "2026-10-30T18:00:00+01:00" } }, FRIDAY), null);
    assert.equal(madridOffset("2026-07-01"), "+02:00");
    assert.equal(madridOffset("2026-12-01"), "+01:00");
});

test("Sheets en español: '0,2' o '0.2' en días cerrados", () => {
    assert.deepEqual(parseWeekdays("0,2"), [0, 2]);
    assert.deepEqual(parseWeekdays("0.2"), [0, 2]);
    assert.deepEqual(parseWeekdays(0), [0]);
});

test("lee las columnas de la hoja por nombre, también con '(B)' y tildes", () => {
    const map = mapBookingHeaders(["ID Reserva (A)", "Fecha (B)", "Hora Inicio (C)", "Teléfono", "Estado (K)", "ID Evento"]);
    assert.deepEqual(map, { id: 0, date: 1, time: 2, clientPhone: 3, status: 4, eventId: 5 });
    assert.equal(normalizeDate("30/10/2026"), "2026-10-30");
});

test("reserva válida: se guarda con precio del servidor y crea evento", async () => {
    const store = freshStore();
    const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00", price: "0€" }, ctx(store));
    assert.equal(r.success, true);
    assert.match(r.booking.bookingId, /^DIEGO-\d{6}$/);
    const [b] = await store.listBookings();
    assert.equal(b.price, "10€");
    assert.ok(b.eventId);
});

test("se rechaza: 21:00, hora ocupada, día cerrado y servicio inventado", async () => {
    const store = freshStore();
    await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx(store));
    assert.equal((await handleAction("CREATE", { ...client, date: FRIDAY, time: "21:00" }, ctx(store))).success, false);
    assert.equal((await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx(store))).success, false);
    assert.equal((await handleAction("CREATE", { ...client, date: "2026-11-01", time: "10:00" }, ctx(store))).success, false);
    await assert.rejects(handleAction("CREATE", { ...client, serviceId: "srv-999", date: FRIDAY, time: "19:00" }, ctx(store)));
    assert.equal((await store.listBookings()).length, 1);
});

test("si Diego cambia el horario, una hora que ya no existe se rechaza", async () => {
    const store = freshStore();
    await store.saveConfig({ afternoonSlots: "16:00,16:30,17:00,17:30,18:00,18:30,19:00,19:30" });
    const r = await handleAction("CREATE", { ...client, date: FRIDAY, time: "20:00" }, ctx(store));
    assert.equal(r.success, false);
});

test("si Diego amplía el horario hasta las 21:00, las 21:00 sí se pueden reservar", async () => {
    const store = freshStore();
    assert.equal((await handleAction("CREATE", { ...client, date: FRIDAY, time: "21:00" }, ctx(store))).success, false);
    await store.saveConfig({ afternoonSlots: "17:00,17:30,18:00,18:30,19:00,19:30,20:00,20:30,21:00" });
    const day = await handleAction("GET_SLOTS", { date: FRIDAY, duration: 30 }, ctx(store));
    assert.equal(day.slots.at(-1).time, "21:00");
    assert.equal((await handleAction("CREATE", { ...client, date: FRIDAY, time: "21:00" }, ctx(store))).success, true);
});

test("buscar y cancelar solo con el código, sin datos personales en la respuesta", async () => {
    const store = freshStore();
    const { booking } = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx(store));
    const num = booking.bookingId.replace("DIEGO-", "");
    for (const code of [booking.bookingId, "#" + booking.bookingId, num, booking.bookingId.toLowerCase()]) {
        const r = await handleAction("LOOKUP", { bookingId: code }, ctx(store));
        assert.equal(r.found, true, code);
        assert.deepEqual(Object.keys(r.booking).filter(k => /client|phone|email/i.test(k)), []);
    }
    for (const code of ["", "   ", "#", undefined, num.slice(0, 5), num + "1"]) {
        assert.equal((await handleAction("LOOKUP", { bookingId: code }, ctx(store))).found, false, String(code));
        await assert.rejects(handleAction("CANCEL", { bookingId: code }, ctx(store)));
    }
    assert.equal((await handleAction("CANCEL", { bookingId: booking.bookingId }, ctx(store))).success, true);
    assert.equal((await handleAction("LOOKUP", { bookingId: booking.bookingId }, ctx(store))).booking.status, "CANCELADA");
});

test("si llega un teléfono tiene que coincidir, y cancelar respeta las 2 horas", async () => {
    const store = freshStore();
    const { booking } = await handleAction("CREATE", { ...client, date: FRIDAY, time: "18:00" }, ctx(store));
    assert.equal((await handleAction("LOOKUP", { bookingId: booking.bookingId, phone: "699999999" }, ctx(store))).found, false);
    assert.equal((await handleAction("LOOKUP", { bookingId: booking.bookingId, phone: "+34 600111222" }, ctx(store))).found, true);
    await assert.rejects(handleAction("CANCEL", { bookingId: booking.bookingId, phone: "699999999" }, ctx(store)));
    assert.equal((await handleAction("CANCEL", { bookingId: booking.bookingId, phone: "600111222" }, ctx(store))).success, true);
    assert.equal((await handleAction("GET_SLOTS", { date: FRIDAY, duration: 30 }, ctx(store))).slots.find(s => s.time === "18:00").available, true);

    const today = await handleAction("CREATE", { ...client, date: "2026-10-28", time: "19:00" }, ctx(store));
    await assert.rejects(handleAction("CANCEL", { bookingId: today.booking.bookingId, phone: "600111222" }, ctx(store)), /2 horas/);
});

test("panel: sin token no se puede guardar el horario; con login sí", async () => {
    const store = freshStore();
    const cfg = { morningSlots: "10:00,10:30", afternoonSlots: "17:00,17:30", saturdaySlots: "10:00", saturdayAfternoonClosed: "SI", closedWeekdays: "0", servicesJson: DEFAULT_CONFIG.servicesJson };
    await assert.rejects(handleAction("SAVE_CONFIG", { ...cfg, token: "falso" }, ctx(store)), /Sesión/);
    await assert.rejects(handleAction("ADMIN_LOGIN", { email: "diego@test.test", password: "mal" }, ctx(store)));
    const { token } = await handleAction("ADMIN_LOGIN", { email: "Diego@test.test", password: "secreto-largo" }, ctx(store));
    const r = await handleAction("SAVE_CONFIG", { ...cfg, token }, ctx(store));
    assert.equal(r.config.afternoonSlots, "17:00,17:30");
});

test("panel: Diego ve las próximas citas y puede cancelarlas (también con menos de 2 h)", async () => {
    const store = freshStore();
    const login = () => handleAction("ADMIN_LOGIN", { email: "diego@test.test", password: "secreto-largo" }, ctx(store));
    const { token } = await login();
    const late = await handleAction("CREATE", { ...client, date: FRIDAY, time: "19:00" }, ctx(store));
    const today = await handleAction("CREATE", { ...client, clientName: "Luis", date: "2026-10-28", time: "19:00" }, ctx(store));

    await assert.rejects(handleAction("ADMIN_BOOKINGS", { token: "falso" }, ctx(store)), /Sesión/);
    await assert.rejects(handleAction("ADMIN_CANCEL", { token: "falso", bookingId: late.booking.bookingId }, ctx(store)), /Sesión/);

    const { bookings } = await handleAction("ADMIN_BOOKINGS", { token }, ctx(store));
    assert.deepEqual(bookings.map(b => b.bookingId), [today.booking.bookingId, late.booking.bookingId]);
    assert.equal(bookings[0].clientPhone, "600 111 222");

    // Hoy a las 19:00 y son las 18:00: el cliente no puede, Diego sí
    const r = await handleAction("ADMIN_CANCEL", { token, bookingId: today.booking.bookingId, reason: "Imprevisto" }, ctx(store));
    assert.equal(r.success, true);
    assert.equal(r.hasEmail, false);
    const saved = (await store.listBookings()).find(b => b.bookingId === today.booking.bookingId);
    assert.equal(saved.status, "CANCELADA (barbería)");
    assert.equal((await handleAction("GET_SLOTS", { date: "2026-10-28", duration: 30 }, ctx(store))).slots.find(s => s.time === "19:00").available, true);
    assert.equal((await handleAction("ADMIN_BOOKINGS", { token }, ctx(store))).bookings.length, 1);
    assert.equal((await handleAction("ADMIN_CANCEL", { token, bookingId: today.booking.bookingId }, ctx(store))).alreadyCancelled, true);

    // Una cita que ya ha pasado no se cancela
    const past = await handleAction("CREATE", { ...client, date: FRIDAY, time: "10:00" }, ctx(store));
    const later = { store, env, now: new Date("2026-10-30T12:00:00Z") };
    await assert.rejects(handleAction("ADMIN_CANCEL", { token, bookingId: past.booking.bookingId }, later), /ya ha pasado/);
});

test("email de cancelación de la barbería: enlace a la web, motivo y sin teléfono", () => {
    const b = { bookingId: "DIEGO-123456", clientName: "Ana <b>", serviceName: "Corte", date: FRIDAY, time: "18:00", endTime: "18:30", price: "10€", clientPhone: "600111222" };
    const mail = templates.clientCancelledByShop(b, { siteUrl: "https://barberia.example", reason: "Cierre por obras" });
    assert.match(mail.subject, /DIEGO-123456/);
    assert.match(mail.html, /href="https:\/\/barberia\.example"/);
    assert.match(mail.html, /Cierre por obras/);
    assert.match(mail.html, /Ana &lt;b&gt;/);
    assert.ok(!mail.html.includes("600111222"));
    assert.ok(!templates.clientCancelledByShop(b, { siteUrl: "javascript:alert(1)" }).html.includes("javascript:"));
});

test("utilidades: teléfonos y minutos hasta la cita", () => {
    assert.ok(samePhone("+34 600-111-222", "600111222"));
    assert.ok(!samePhone("", ""));
    assert.equal(minutesUntil("2026-10-28", "20:00", NOW), 120);
});
