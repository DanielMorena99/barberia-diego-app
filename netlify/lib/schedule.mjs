// Lógica pura de horarios: qué turnos existen, cuáles están ocupados y cuáles ya han pasado.
// No habla con Google: recibe datos y devuelve resultados, así se puede probar sin conexión.

export const TIME_ZONE = "Europe/Madrid";

export const DEFAULT_CONFIG = {
    temporada: "Invierno",
    morningSlots: "10:00,10:30,11:00,11:30,12:00,12:30,13:00,13:30",
    afternoonSlots: "16:00,16:30,17:00,17:30,18:00,18:30,19:00,19:30,20:00,20:30",
    saturdaySlots: "10:00,10:30,11:00,11:30,12:00,12:30,13:00,13:30",
    saturdayAfternoonClosed: "SI",
    closedWeekdays: "0",
    servicesJson: JSON.stringify([
        { id: "srv-1", name: "Corte con degradado", price: "10€", duration: 30, desc: "30 min • Fade profesional por Diego", active: true },
        { id: "srv-2", name: "Corte + barba", price: "12€", duration: 30, desc: "30 min • Combo completo de corte y perfilado", active: true },
        { id: "srv-3", name: "Corte a jubilados", price: "8€", duration: 20, desc: "20 min • Tarifa especial para mayores", active: true },
        { id: "srv-4", name: "Arreglo de Barba", price: "5€", duration: 15, desc: "15 min • Recorte y perfilado rápido", active: true },
        { id: "srv-5", name: "Arreglo de patillas y cuello", price: "7€", duration: 15, desc: "15 min • Limpieza y repaso a navaja", active: true },
        { id: "srv-6", name: "Arreglo de barba, patillas y cuello", price: "8€", duration: 20, desc: "20 min • Ritual completo de perfilado", active: true },
        { id: "srv-7", name: "Tintes (Decoloración y color)", price: "35€ - 40€", duration: 45, desc: "45 min • Tono y matiz personalizado", active: true },
        { id: "srv-8", name: "Mechas (Decoloración y color)", price: "25€ - 35€", duration: 45, desc: "45 min • Mechas y reflejos de autor", active: true },
        { id: "srv-9", name: "Permanentes", price: "40€", duration: 60, desc: "60 min • Rizos y moldeado profesional", active: true },
        { id: "srv-10", name: "Bono de cortes semanales", price: "40€", duration: 30, desc: "Suscripción mensual de pelado continuo", active: true }
    ])
};

// Margen mínimo para reservar hoy y antelación máxima
export const MIN_ADVANCE_MINUTES = 15;
export const MAX_DAYS_AHEAD = 60;
export const CANCEL_MIN_HOURS = 2;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTime(t) { return TIME_RE.test(String(t || "")); }
export function isValidDate(d) {
    if (!DATE_RE.test(String(d || ""))) return false;
    const [y, m, day] = d.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, day));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
}

export function toMinutes(t) {
    const m = String(t || "").match(/(\d{1,2}):(\d{2})/);
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : NaN;
}

export function fromMinutes(min) {
    return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

export function parseSlotList(val) {
    if (Array.isArray(val)) return val.map(s => String(s).trim()).filter(isValidTime);
    return String(val || "").split(",").map(s => s.trim()).filter(isValidTime);
}

export function parseWeekdays(val) {
    if (Array.isArray(val)) return val.map(Number).filter(n => n >= 0 && n <= 6);
    // Google Sheets en español puede devolver "0,2" o "0.2" si convierte la celda en número
    return String(val ?? "").split(/[,.;\s]+/).map(s => parseInt(s, 10)).filter(n => n >= 0 && n <= 6);
}

export function isYes(val) {
    return val === true || /^(si|sí|true|yes|1)$/i.test(String(val ?? "").trim());
}

// Una cita de 45 min o más ocupa una hora completa; el resto, media hora
export function blockMinutes(duration) {
    return Number(duration) >= 45 ? 60 : 30;
}

// Día de la semana (0 = domingo) de una fecha YYYY-MM-DD, sin depender de la zona horaria del servidor
export function weekdayOf(date) {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function allowedSlotsFor(date, config) {
    const dow = weekdayOf(date);
    if (parseWeekdays(config.closedWeekdays).includes(dow)) return [];
    const morning = parseSlotList(config.morningSlots);
    const afternoon = parseSlotList(config.afternoonSlots);
    const saturday = parseSlotList(config.saturdaySlots);
    if (dow === 6) return isYes(config.saturdayAfternoonClosed) ? saturday : [...saturday, ...afternoon];
    return [...morning, ...afternoon];
}

// Fecha y minuto actual en Madrid
export function nowInMadrid(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
        timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(now).map(p => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10) };
}

export function addDays(date, days) {
    const [y, m, d] = date.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
}

// Desfase de Madrid respecto a UTC en una fecha concreta, en formato "+01:00" / "+02:00"
export function madridOffset(date) {
    const probe = new Date(`${date}T12:00:00Z`);
    const name = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "longOffset" })
        .formatToParts(probe).find(p => p.type === "timeZoneName").value; // "GMT+01:00"
    const m = name.match(/GMT([+-]\d{2}):?(\d{2})?/);
    return m ? `${m[1]}:${m[2] || "00"}` : "+01:00";
}

// Convierte un evento de Google Calendar en un rango ocupado [start, end) en minutos dentro de `date`
export function eventToRange(ev, date) {
    if (!ev || ev.status === "cancelled" || ev.transparency === "transparent") return null;
    if (ev.start?.date) {
        // Evento de todo el día: end.date es exclusivo
        const end = ev.end?.date || addDays(ev.start.date, 1);
        return (date >= ev.start.date && date < end) ? { start: 0, end: 1440 } : null;
    }
    if (!ev.start?.dateTime) return null;
    const s = localDateMinutes(ev.start.dateTime);
    const e = localDateMinutes(ev.end?.dateTime || ev.start.dateTime);
    // Recortar eventos que empiezan antes o terminan después de ese día
    const start = s.date < date ? 0 : s.date > date ? null : s.minutes;
    const end = e.date > date ? 1440 : e.date < date ? null : e.minutes;
    if (start === null || end === null || end <= start) return null;
    return { start, end };
}

function localDateMinutes(iso) {
    return nowInMadrid(new Date(iso));
}

export function bookingToRange(b) {
    const s = toMinutes(b.time);
    let e = toMinutes(b.endTime);
    if (isNaN(e) || e <= s) e = s + blockMinutes(b.duration);
    return isNaN(s) ? null : { start: s, end: e };
}

export function overlaps(a, b) {
    return a.start < b.end && b.start < a.end;
}

// Lista de turnos de un día con su estado, lista para pintar en la web
export function computeDaySlots({ date, duration, config, busyRanges, now = new Date() }) {
    const today = nowInMadrid(now);
    if (!isValidDate(date)) return { closed: true, reason: "Fecha no válida.", slots: [] };
    if (date < today.date) return { closed: true, reason: "Esa fecha ya ha pasado. Elige un día a partir de hoy.", slots: [] };
    if (date > addDays(today.date, MAX_DAYS_AHEAD)) return { closed: true, reason: `Solo se puede reservar con un máximo de ${MAX_DAYS_AHEAD} días de antelación.`, slots: [] };

    const allowed = allowedSlotsFor(date, config);
    if (allowed.length === 0) {
        const reason = weekdayOf(date) === 0
            ? "Diego permanece CERRADO los Domingos. Por favor selecciona un día de Lunes a Sábado."
            : "Diego permanece CERRADO este día. Por favor selecciona otra fecha disponible.";
        return { closed: true, reason, slots: [] };
    }
    if (busyRanges.some(r => r.start <= 0 && r.end >= 1440)) {
        return { closed: true, reason: "Diego no tiene disponibilidad en esta fecha (Cerrado por evento / descanso). Por favor selecciona otro día.", slots: [] };
    }

    const len = blockMinutes(duration);
    const slots = allowed
        .filter(t => date > today.date || toMinutes(t) >= today.minutes + MIN_ADVANCE_MINUTES)
        .map(t => {
            const range = { start: toMinutes(t), end: toMinutes(t) + len };
            return { time: t, endTime: fromMinutes(range.end), available: !busyRanges.some(r => overlaps(r, range)) };
        });
    if (slots.length === 0) return { closed: true, reason: "No quedan horarios disponibles para este día. Prueba con otra fecha.", slots: [] };
    return { closed: false, slots };
}

// Comprueba una reserva concreta. Devuelve null si es válida o el mensaje de error para el cliente.
export function validateBookingSlot({ date, time, duration, config, busyRanges, now = new Date() }) {
    if (!isValidDate(date) || !isValidTime(time)) return "Fecha u hora no válidas.";
    const day = computeDaySlots({ date, duration, config, busyRanges, now });
    if (day.closed) return day.reason;
    const slot = day.slots.find(s => s.time === time);
    if (!slot) return `El turno de las ${time}h no forma parte del horario disponible. Por favor elige otro.`;
    if (!slot.available) return "Lo sentimos, ese horario acaba de ser reservado. Por favor elige otro.";
    return null;
}

// Horas que faltan hasta una cita (para la política de cancelación)
export function minutesUntil(date, time, now = new Date()) {
    const today = nowInMadrid(now);
    const days = Math.round((Date.UTC(...date.split("-").map((n, i) => i === 1 ? n - 1 : +n)) -
        Date.UTC(...today.date.split("-").map((n, i) => i === 1 ? n - 1 : +n))) / 86400000);
    return days * 1440 + toMinutes(time) - today.minutes;
}
