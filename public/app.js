/**
 * La Barbería de Diego - Web de reservas
 * Toda la lógica de horarios vive en el servidor (/api): la web solo pinta lo que el servidor dice
 * que está disponible, y el servidor vuelve a comprobarlo todo al reservar.
 */

const API_URL = "/api";

let bookingState = {
    serviceId: null,
    serviceName: "",
    price: "",
    duration: 30,
    date: "",
    time: "",
    endTime: "",
    durationText: "30 min",
    bookingId: "",
    clientPhone: ""
};

let renderedServices = [];
let slotsRequestToken = 0;
let bookingSubmitting = false;
let lastLookup = null;

function escapeHtml(val) {
    return String(val ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(action, data = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(API_URL, {
            method: "POST",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, ...data }),
            signal: controller.signal
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(body.message || "Error del servidor");
            err.userMessage = body.message;
            throw err;
        }
        return body;
    } finally {
        clearTimeout(timer);
    }
}

function prettyDate(date) {
    return date ? date.split("-").reverse().join("/") : "";
}

function messageBox(text, color = "#838392") {
    return `<div style="grid-column: 1 / -1; text-align: center; color: ${color}; font-size: 12px; padding: 18px 10px; line-height: 1.5;">${text}</div>`;
}

// ==========================================================================
// Servicios
// ==========================================================================

function renderDynamicServices(servicesList) {
    if (!Array.isArray(servicesList) || servicesList.length === 0) return;
    const container = document.getElementById("services-list-container");
    if (!container) return;

    renderedServices = servicesList.filter(s => s.active !== false);
    container.innerHTML = renderedServices.map((s, idx) => {
        const duration = parseInt(s.duration, 10) || 30;
        return `
            <div class="service-pill" onclick="selectRenderedService(${idx}, this)">
                <div>
                    <strong style="display: block; font-size: 14px; color: #ffffff; margin-bottom: 2px;">${escapeHtml(s.name)}</strong>
                    <span style="font-size: 11px; color: #838392;">${escapeHtml(s.desc || (duration + ' min • Servicio profesional'))}</span>
                </div>
                <span class="price-tag">${escapeHtml(s.price || '')}</span>
            </div>
        `;
    }).join('');
}

function selectRenderedService(idx, element) {
    const s = renderedServices[idx];
    if (s) selectMinService(s.id, s.name, s.price || '', parseInt(s.duration, 10) || 30, element);
}

async function loadServices() {
    try {
        const cfg = await api("GET_CONFIG", {}, 10000);
        const list = typeof cfg.servicesJson === "string" ? JSON.parse(cfg.servicesJson) : cfg.servicesJson;
        renderDynamicServices(list);
    } catch (err) {
        console.warn("No se pudieron cargar los servicios (se usan los de la página):", err);
    }
}

function selectMinService(id, name, priceStr, duration, element) {
    bookingState.serviceId = id;
    bookingState.serviceName = name;
    bookingState.price = priceStr;
    bookingState.duration = duration;
    bookingState.durationText = duration >= 45 ? "1 hora completa (45 min servicio)" : `${duration} min`;

    document.querySelectorAll(".service-pill").forEach(el => el.classList.remove("selected"));
    element.classList.add("selected");

    const btnNext = document.getElementById("btn-next-1");
    if (btnNext) btnNext.disabled = false;

    // Si ya había fecha elegida, recalcular huecos con la nueva duración
    if (bookingState.date) onMinDateChange(bookingState.date);
    setTimeout(() => goToMinStep(2), 150);
}

// ==========================================================================
// Pasos
// ==========================================================================

function goToMinStep(stepNumber) {
    document.querySelectorAll(".min-step").forEach(el => el.classList.remove("active"));
    const targetStep = document.getElementById(`min-step-${stepNumber}`);
    if (targetStep) targetStep.classList.add("active");

    ["ind-step-1", "ind-step-2", "ind-step-3"].forEach((id, i) => {
        const el = document.getElementById(id);
        if (el) el.style.color = stepNumber >= i + 1 ? "#c9a857" : "#838392";
    });

    if (stepNumber === 3) {
        document.getElementById("summary-service").innerText = bookingState.serviceName;
        document.getElementById("summary-datetime").innerText = `${prettyDate(bookingState.date)} a las ${bookingState.time}h (${bookingState.durationText})`;
        document.getElementById("summary-price").innerText = bookingState.price;
    }
}

function updateDateInputLimits() {
    const dateInput = document.getElementById("min-date-input");
    if (!dateInput) return;
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();
    dateInput.min = fmt(today);
    dateInput.max = fmt(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 60));
}

// ==========================================================================
// Fecha y hora: el servidor calcula los huecos con el horario y la agenda reales
// ==========================================================================

async function onMinDateChange(dateValue) {
    const requestToken = ++slotsRequestToken;
    bookingState.date = dateValue;
    bookingState.time = "";

    const btnNext = document.getElementById("btn-next-2");
    if (btnNext) btnNext.disabled = true;

    const container = document.getElementById("min-slots-container");
    if (!container || !dateValue) return;

    container.innerHTML = messageBox(`<i class="fa-solid fa-spinner fa-spin" style="margin-right: 6px;"></i> Consultando agenda de Diego en vivo...`, "#c9a857");

    try {
        const day = await api("GET_SLOTS", { date: dateValue, duration: bookingState.duration });
        if (requestToken !== slotsRequestToken) return; // El cliente ya eligió otra fecha

        if (day.closed) {
            container.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center; color: #ef4444; background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 10px; padding: 18px 14px; font-size: 12px; font-weight: 600; line-height: 1.5;">
                    <i class="fa-solid fa-store-slash" style="margin-right: 6px; font-size: 14px;"></i>
                    ${escapeHtml(day.reason)}
                </div>
            `;
            return;
        }

        const isLong = bookingState.duration >= 45;
        container.innerHTML = day.slots.map(s => {
            if (!s.available) {
                return `
                    <button type="button" class="time-slot-btn occupied" disabled style="opacity: 0.35; cursor: not-allowed; text-decoration: line-through; background: #1a1a22; color: #838392; border-color: #22222c;">
                        ${s.time} <span style="font-size: 9px; display: block; color: #ef4444;">Ocupado</span>
                    </button>
                `;
            }
            const label = isLong ? `${s.time} <span style="font-size: 10px; display: block; opacity: 0.7;">1 Hora (${s.time}-${s.endTime})</span>` : s.time;
            return `<button type="button" class="time-slot-btn" onclick="selectMinSlot('${s.time}', '${s.endTime}', this)">${label}</button>`;
        }).join('');
    } catch (err) {
        console.error("Error consultando agenda:", err);
        if (requestToken !== slotsRequestToken) return;
        container.innerHTML = messageBox(`
            No se pudo consultar la agenda de Diego.<br>
            <button type="button" onclick="onMinDateChange(bookingState.date)" style="margin-top: 8px; background: none; border: 1px solid #c9a857; color: #c9a857; border-radius: 6px; padding: 6px 12px; font-size: 11px; cursor: pointer;">Reintentar</button>
        `, "#ef4444");
    }
}

function selectMinSlot(slotStr, slotEndStr, element) {
    bookingState.time = slotStr;
    bookingState.endTime = slotEndStr;
    document.querySelectorAll(".time-slot-btn").forEach(btn => btn.classList.remove("selected"));
    element.classList.add("selected");

    const btnNext = document.getElementById("btn-next-2");
    if (btnNext) btnNext.disabled = false;
    setTimeout(() => goToMinStep(3), 150);
}

// ==========================================================================
// Reservar
// ==========================================================================

function setSubmitBusy(isBusy, label) {
    const btn = document.querySelector('#min-client-form button[type="submit"]');
    if (!btn) return;
    if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = isBusy;
    btn.innerHTML = isBusy ? `<i class="fa-solid fa-spinner fa-spin" style="margin-right: 6px;"></i> ${label}` : btn.dataset.originalHtml;
}

async function submitMinBooking(e) {
    e.preventDefault();
    if (bookingSubmitting) return; // Evitar doble envío por doble clic

    if (!bookingState.date || !bookingState.time || !bookingState.serviceId) {
        alert("Por favor, completa todos los pasos anteriores para seleccionar servicio, fecha y hora.");
        goToMinStep(1);
        return;
    }

    bookingSubmitting = true;
    setSubmitBusy(true, "Reservando...");
    try {
        const clientPhone = document.getElementById("min-phone").value.trim();
        const result = await api("CREATE", {
            serviceId: bookingState.serviceId,
            date: bookingState.date,
            time: bookingState.time,
            clientName: document.getElementById("min-name").value.trim(),
            clientPhone,
            clientEmail: document.getElementById("min-email").value.trim(),
            clientNotes: document.getElementById("min-notes").value.trim()
        }, 30000);

        if (!result.success) {
            // El servidor ha rechazado la hora (fuera de horario u ocupada): volver a elegir
            alert(result.message || "Ese horario ya no está disponible. Por favor elige otro.");
            bookingState.time = "";
            goToMinStep(2);
            onMinDateChange(bookingState.date);
            return;
        }

        const b = result.booking;
        bookingState.bookingId = b.bookingId;
        bookingState.clientPhone = clientPhone;
        document.getElementById("final-id").innerText = `#${b.bookingId}`;
        document.getElementById("final-name").innerText = document.getElementById("min-name").value.trim();
        document.getElementById("final-datetime").innerText = `${prettyDate(b.date)} de ${b.time}h a ${b.endTime}h (${bookingState.durationText})`;
        goToMinStep(4);
    } catch (err) {
        console.error("Error reservando:", err);
        alert(err.userMessage || "No se ha podido completar la reserva. Comprueba tu conexión e inténtalo de nuevo.");
    } finally {
        bookingSubmitting = false;
        setSubmitBusy(false);
    }
}

// ==========================================================================
// Consultar / cancelar (código + teléfono)
// ==========================================================================

function toggleLookupSection() {
    const sec = document.getElementById("lookup-section");
    if (!sec) return;
    sec.style.display = sec.style.display === "none" ? "block" : "none";
    if (sec.style.display === "block") document.getElementById("lookup-input").focus();
}

async function searchClientBooking() {
    const code = document.getElementById("lookup-input").value.trim();
    const phone = document.getElementById("lookup-phone").value.trim();
    const resDiv = document.getElementById("lookup-results");
    if (!code || !phone) {
        resDiv.innerHTML = `<p style="color: #ef4444; font-size: 11px; margin-top: 8px;">Introduce tu código de cita y el teléfono con el que reservaste.</p>`;
        return;
    }

    resDiv.innerHTML = `<p style="color: #c9a857; font-size: 11px; margin-top: 8px;"><i class="fa-solid fa-spinner fa-spin"></i> Buscando tu cita...</p>`;
    try {
        const r = await api("LOOKUP", { bookingId: code, phone });
        if (!r.found) {
            resDiv.innerHTML = `
                <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 8px; padding: 10px; margin-top: 10px; font-size: 11px; color: #ef4444; text-align: center;">
                    No se encontró ninguna cita con ese código y teléfono. Revisa que estén bien escritos.
                </div>
            `;
            return;
        }
        renderLookupResult(r.booking, phone, resDiv);
    } catch (err) {
        resDiv.innerHTML = `<p style="color: #ef4444; font-size: 11px; margin-top: 8px;">No se pudo buscar la cita. Inténtalo de nuevo.</p>`;
    }
}

function renderLookupResult(b, phone, resDiv) {
    lastLookup = { bookingId: b.bookingId, phone, date: b.date, time: b.time };
    const cancelled = b.status === "CANCELADA";
    resDiv.innerHTML = `
        <div style="background: #1a1a22; border: 1px solid #22222c; border-radius: 8px; padding: 12px; margin-top: 10px; font-size: 11px; line-height: 1.5;">
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: #838392;">Código:</span>
                <strong style="color: #c9a857; font-family: monospace;">#${escapeHtml(b.bookingId)}</strong>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: #838392;">Servicio:</span>
                <span style="color: #fff; font-weight: 600;">${escapeHtml(b.serviceName)}</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: #838392;">Fecha y Hora:</span>
                <span style="color: #c9a857; font-weight: 600;">${escapeHtml(prettyDate(b.date))} a las ${escapeHtml(b.time)}h</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
                <span style="color: #838392;">Estado:</span>
                <span style="color: ${cancelled ? '#ef4444' : '#22c55e'}; font-weight: bold;">${escapeHtml(b.status)}</span>
            </div>
            ${!cancelled ? `
                <button type="button" onclick="cancelLookedUpBooking()" style="width: 100%; background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.4); padding: 8px; border-radius: 6px; font-size: 11px; font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 6px;">
                    <i class="fa-solid fa-trash-can"></i> Cancelar esta Cita
                </button>
            ` : '<div style="color: #ef4444; text-align: center; font-weight: bold;">Esta cita ya fue cancelada.</div>'}
        </div>
    `;
}

function cancelLookedUpBooking() {
    if (lastLookup) cancelBooking(lastLookup);
}

function cancelBookingByClient() {
    if (!bookingState.bookingId) return;
    cancelBooking({ bookingId: bookingState.bookingId, phone: bookingState.clientPhone, date: bookingState.date, time: bookingState.time });
}

async function cancelBooking({ bookingId, phone, date, time }) {
    if (!confirm(`¿Seguro que quieres cancelar tu cita (#${bookingId}) del ${prettyDate(date)} a las ${time}h?`)) return;
    try {
        await api("CANCEL", { bookingId, phone });
        alert("Tu cita ha sido cancelada con éxito. El horario ha quedado libre.");
        location.reload();
    } catch (err) {
        alert(err.userMessage || "No se ha podido cancelar la cita por un problema de conexión. Inténtalo de nuevo.");
    }
}

// ==========================================================================
// Arranque
// ==========================================================================

document.addEventListener("DOMContentLoaded", () => {
    updateDateInputLimits();
    loadServices();
});

// Si el cliente vuelve a la pestaña tras un rato, refrescar fechas y huecos
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    updateDateInputLimits();
    const step2 = document.getElementById("min-step-2");
    if (bookingState.date && step2 && step2.classList.contains("active")) onMinDateChange(bookingState.date);
});

// ==========================================================================
// 📱 Instalación PWA (Android, iPhone y PC)
// ==========================================================================
let deferredPrompt;

function isRunningStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const banner = document.getElementById('pwa-install-banner');
    if (banner && !isRunningStandalone()) banner.style.display = 'flex';
});

function triggerPWAInstall() {
    if (/iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase())) {
        const modal = document.getElementById('ios-install-modal');
        if (modal) modal.style.display = 'flex';
        return;
    }
    if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(() => {
            deferredPrompt = null;
            const banner = document.getElementById('pwa-install-banner');
            if (banner) banner.style.display = 'none';
        });
    } else {
        alert("Para instalar la aplicación:\n\n1. Pulsa los 3 puntos (⋮) o el icono de compartir de tu navegador.\n2. Elige 'Instalar aplicación' o 'Añadir a pantalla de inicio'.");
    }
}

function closeIosInstallModal() {
    const modal = document.getElementById('ios-install-modal');
    if (modal) modal.style.display = 'none';
}

window.addEventListener('appinstalled', () => {
    const banner = document.getElementById('pwa-install-banner');
    if (banner) banner.style.display = 'none';
});

document.addEventListener("DOMContentLoaded", () => {
    if (isRunningStandalone()) {
        const banner = document.getElementById('pwa-install-banner');
        if (banner) banner.style.display = 'none';
    }
});
