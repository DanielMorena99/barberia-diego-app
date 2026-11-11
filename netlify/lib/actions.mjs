// Las acciones del servidor (lo que antes hacían las rutas del escenario de Make).
import crypto from "node:crypto";
import {
    computeDaySlots, validateBookingSlot, eventToRange, bookingToRange, overlaps,
    blockMinutes, fromMinutes, toMinutes, parseSlotList, parseWeekdays, isValidDate, isValidTime,
    minutesUntil, nowInMadrid, CANCEL_MIN_HOURS
} from "./schedule.mjs";
import { STATUS_CONFIRMED, STATUS_CANCELLED, isCancelled } from "./store.mjs";
import { sendMail, templates } from "./mail.mjs";

export class UserError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

const clean = (v, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const digits = (v) => String(v ?? "").replace(/\D/g, "");

// Dos teléfonos coinciden si sus últimos 9 dígitos son iguales (ignora +34, espacios, guiones)
export function samePhone(a, b) {
    const x = digits(a).slice(-9), y = digits(b).slice(-9);
    return x.length >= 6 && x === y;
}

export function parseServices(config) {
    try {
        const list = typeof config.servicesJson === "string" ? JSON.parse(config.servicesJson) : config.servicesJson;
        return Array.isArray(list) ? list : [];
    } catch { return []; }
}

async function busyRangesFor(store, date) {
    const [events, bookings] = await Promise.all([store.listDayEvents(date), store.listBookings()]);
    const ranges = events.map(ev => eventToRange(ev, date)).filter(Boolean);
    for (const b of bookings) {
        if (b.date === date && !isCancelled(b.status)) {
            const r = bookingToRange(b);
            if (r) ranges.push(r);
        }
    }
    return { ranges, bookings };
}

async function newBookingId(bookings) {
    const used = new Set(bookings.map(b => b.bookingId.toUpperCase()));
    for (let i = 0; i < 20; i++) {
        const id = "DIEGO-" + crypto.randomInt(100000, 1000000);
        if (!used.has(id)) return id;
    }
    throw new Error("No se pudo generar un código único");
}

function findBooking(bookings, bookingId) {
    let q = clean(bookingId, 40).toUpperCase();
    if (/^\d{4,}$/.test(q)) q = "DIEGO-" + q;
    // Si hay filas repetidas con el mismo código, la última es la más reciente
    return [...bookings].reverse().find(b => b.bookingId.toUpperCase() === q) || null;
}

function publicBooking(b) {
    return {
        bookingId: b.bookingId, serviceName: b.serviceName, date: b.date, time: b.time,
        endTime: b.endTime, price: b.price, status: isCancelled(b.status) ? STATUS_CANCELLED : STATUS_CONFIRMED
    };
}

// Datos de una cita para el panel de Diego (él sí ve teléfono, email y notas)
function adminBooking(b) {
    return {
        bookingId: b.bookingId, date: b.date, time: b.time, endTime: b.endTime,
        serviceName: b.serviceName, price: b.price, clientName: b.clientName,
        clientPhone: b.clientPhone, clientEmail: b.clientEmail, clientNotes: b.clientNotes
    };
}

export const STATUS_CANCELLED_BY_SHOP = `${STATUS_CANCELLED} (barbería)`;

// ---------------------------------------------------------------- Admin (token firmado)

function tokenSecret(env) {
    const s = env.ADMIN_TOKEN_SECRET || env.ADMIN_PASSWORD;
    if (!s) throw new UserError("El panel de administración no está configurado (falta ADMIN_PASSWORD).", 500);
    return s;
}

function signToken(env, days = 30) {
    const exp = Date.now() + days * 86400000;
    const sig = crypto.createHmac("sha256", tokenSecret(env)).update(String(exp)).digest("base64url");
    return `${exp}.${sig}`;
}

function verifyToken(env, token) {
    const [exp, sig] = String(token || "").split(".");
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const expected = crypto.createHmac("sha256", tokenSecret(env)).update(exp).digest("base64url");
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function requireAdmin(env, p) {
    if (!verifyToken(env, p.token)) throw new UserError("Sesión caducada. Vuelve a iniciar sesión.", 401);
}

function safeEqual(a, b) {
    const x = crypto.createHash("sha256").update(String(a)).digest();
    const y = crypto.createHash("sha256").update(String(b)).digest();
    return crypto.timingSafeEqual(x, y);
}

function validateConfig(p) {
    const morning = parseSlotList(p.morningSlots), afternoon = parseSlotList(p.afternoonSlots), saturday = parseSlotList(p.saturdaySlots);
    if (!morning.length || !afternoon.length || !saturday.length) throw new UserError("Cada turno debe tener al menos una cita.");
    if (toMinutes(morning.at(-1)) >= toMinutes(afternoon[0])) throw new UserError("La tarde debe empezar después de la última cita de la mañana.");
    const services = typeof p.servicesJson === "string" ? JSON.parse(p.servicesJson) : p.servicesJson;
    if (!Array.isArray(services) || !services.length) throw new UserError("La lista de servicios no es válida.");
    return {
        temporada: clean(p.temporada, 20) || "Invierno",
        morningSlots: morning.join(","),
        afternoonSlots: afternoon.join(","),
        saturdaySlots: saturday.join(","),
        saturdayAfternoonClosed: String(p.saturdayAfternoonClosed).toUpperCase() === "NO" ? "NO" : "SI",
        closedWeekdays: parseWeekdays(p.closedWeekdays).join(","),
        servicesJson: JSON.stringify(services.map(s => ({
            id: clean(s.id, 30), name: clean(s.name, 80), price: clean(s.price, 30),
            duration: parseInt(s.duration, 10) || 30, desc: clean(s.desc, 120), active: s.active !== false
        }))),
        updatedAt: new Date().toISOString()
    };
}

// ---------------------------------------------------------------- Acciones

export async function handleAction(action, p, { store, env, now = new Date(), siteUrl = "" }) {
    switch (action) {
        case "GET_CONFIG": {
            const c = await store.getConfig();
            return {
                temporada: c.temporada, morningSlots: c.morningSlots, afternoonSlots: c.afternoonSlots,
                saturdaySlots: c.saturdaySlots, saturdayAfternoonClosed: c.saturdayAfternoonClosed,
                closedWeekdays: c.closedWeekdays, servicesJson: c.servicesJson, updatedAt: c.updatedAt || ""
            };
        }

        case "GET_SLOTS": {
            if (!isValidDate(p.date)) throw new UserError("Fecha no válida.");
            // Configuración, Calendar y hoja a la vez: la función termina antes (menos créditos)
            const [config, { ranges }] = await Promise.all([store.getConfig(), busyRangesFor(store, p.date)]);
            return computeDaySlots({ date: p.date, duration: parseInt(p.duration, 10) || 30, config, busyRanges: ranges, now });
        }

        case "CREATE": {
            const clientName = clean(p.clientName, 80), clientPhone = clean(p.clientPhone, 30);
            const clientEmail = clean(p.clientEmail, 120), clientNotes = clean(p.clientNotes, 500);
            if (clientName.length < 2) throw new UserError("Escribe tu nombre.");
            if (digits(clientPhone).length < 9) throw new UserError("Escribe un teléfono válido.");
            if (clientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) throw new UserError("El email no es válido.");
            if (!isValidDate(p.date) || !isValidTime(p.time)) throw new UserError("Fecha u hora no válidas.");

            const [config, { ranges, bookings }] = await Promise.all([store.getConfig(), busyRangesFor(store, p.date)]);
            // El precio y la duración salen del servidor, no de lo que mande el navegador
            const service = parseServices(config).find(s => s.id === p.serviceId && s.active !== false);
            if (!service) throw new UserError("Ese servicio ya no está disponible. Recarga la página.");
            const duration = parseInt(service.duration, 10) || 30;
            const problem = validateBookingSlot({ date: p.date, time: p.time, duration, config, busyRanges: ranges, now });
            if (problem) return { success: false, message: problem };

            const booking = {
                bookingId: await newBookingId(bookings),
                date: p.date, time: p.time, endTime: fromMinutes(toMinutes(p.time) + blockMinutes(duration)),
                serviceName: service.name, price: service.price, duration,
                clientName, clientPhone, clientEmail, clientNotes,
                status: STATUS_CONFIRMED, eventId: "", createdAt: now.toISOString()
            };
            const row = await store.addBooking(booking);

            // Doble comprobación: si otro cliente escribió una cita solapada justo a la vez, gana la fila anterior
            const after = await store.listBookings();
            const mine = { start: toMinutes(booking.time), end: toMinutes(booking.endTime) };
            const clash = after.find(b => b.date === booking.date && !isCancelled(b.status) && b.bookingId !== booking.bookingId &&
                b.row < row && overlaps(bookingToRange(b) || { start: 0, end: 0 }, mine));
            if (clash) {
                await store.updateBooking(row, { status: `${STATUS_CANCELLED} (duplicada)` });
                return { success: false, message: "Lo sentimos, ese horario acaba de ser reservado. Por favor elige otro." };
            }

            try {
                booking.eventId = await store.createEvent(booking);
                await store.updateBooking(row, { eventId: booking.eventId });
            } catch (err) {
                // La cita ya está en la hoja: no se pierde. Diego recibe el email igualmente.
                console.error("No se pudo crear el evento en Calendar:", err.message);
            }

            const notify = env.NOTIFY_EMAIL || env.GMAIL_USER;
            await Promise.all([
                clientEmail ? sendMail(env, { to: clientEmail, ...templates.clientConfirmed(booking) }) : null,
                notify ? sendMail(env, { to: notify, ...templates.diegoNew(booking) }) : null
            ]);
            return { success: true, booking: publicBooking(booking) };
        }

        case "LOOKUP": {
            const b = findBooking(await store.listBookings(), p.bookingId);
            // Hace falta código + teléfono: así nadie puede ver ni cancelar citas ajenas probando códigos
            if (!b || !samePhone(b.clientPhone, p.phone)) return { found: false };
            return { found: true, booking: publicBooking(b) };
        }

        case "CANCEL": {
            const b = findBooking(await store.listBookings(), p.bookingId);
            if (!b || !samePhone(b.clientPhone, p.phone)) throw new UserError("No se encontró ninguna cita con ese código y teléfono.", 404);
            if (isCancelled(b.status)) return { success: true, alreadyCancelled: true };
            if (minutesUntil(b.date, b.time || "00:00", now) < CANCEL_MIN_HOURS * 60) {
                throw new UserError(`Las citas solo se pueden cancelar con ${CANCEL_MIN_HOURS} horas de antelación. Si es urgente, llama a la barbería.`);
            }
            await store.updateBooking(b.row, { status: STATUS_CANCELLED });
            try { await store.deleteEvent(b.eventId); } catch (err) { console.error("No se pudo borrar el evento:", err.message); }
            const notify = env.NOTIFY_EMAIL || env.GMAIL_USER;
            await Promise.all([
                b.clientEmail ? sendMail(env, { to: b.clientEmail, ...templates.clientCancelled(b) }) : null,
                notify ? sendMail(env, { to: notify, ...templates.diegoCancelled(b) }) : null
            ]);
            return { success: true };
        }

        case "ADMIN_LOGIN": {
            const okEmail = !env.ADMIN_EMAIL || safeEqual(clean(p.email).toLowerCase(), env.ADMIN_EMAIL.toLowerCase());
            const okPass = Boolean(env.ADMIN_PASSWORD) && safeEqual(String(p.password || ""), env.ADMIN_PASSWORD);
            if (!okEmail || !okPass) throw new UserError("Correo o contraseña incorrectos.", 401);
            return { token: signToken(env) };
        }

        case "SAVE_CONFIG": {
            requireAdmin(env, p);
            const cfg = validateConfig(p);
            await store.saveConfig(cfg);
            const saved = await store.getConfig();
            return { success: true, config: saved };
        }

        case "ADMIN_BOOKINGS": {
            requireAdmin(env, p);
            const today = nowInMadrid(now).date;
            // Si hay filas repetidas con el mismo código, vale la última (igual que al buscar)
            const byId = new Map();
            for (const b of await store.listBookings()) byId.set(b.bookingId.toUpperCase(), b);
            const bookings = [...byId.values()]
                .filter(b => isValidDate(b.date) && b.date >= today && !isCancelled(b.status))
                .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
                .map(adminBooking);
            return { bookings };
        }

        case "ADMIN_CANCEL": {
            requireAdmin(env, p);
            const b = findBooking(await store.listBookings(), p.bookingId);
            if (!b) throw new UserError("No se encontró esa cita. Recarga la lista.", 404);
            if (isCancelled(b.status)) return { success: true, alreadyCancelled: true, emailed: false };
            // Diego puede cancelar aunque falten menos de 2 horas, pero no una cita que ya ha pasado
            if (minutesUntil(b.date, b.time || "00:00", now) < 0) throw new UserError("Esa cita ya ha pasado, no se puede cancelar.");

            await store.updateBooking(b.row, { status: STATUS_CANCELLED_BY_SHOP });
            try { await store.deleteEvent(b.eventId); } catch (err) { console.error("No se pudo borrar el evento:", err.message); }
            const emailed = b.clientEmail
                ? await sendMail(env, { to: b.clientEmail, ...templates.clientCancelledByShop(b, { siteUrl, reason: clean(p.reason, 300) }) })
                : false;
            return { success: true, emailed, hasEmail: Boolean(b.clientEmail) };
        }

        default:
            throw new UserError(`Acción desconocida: ${clean(action, 40)}`);
    }
}
