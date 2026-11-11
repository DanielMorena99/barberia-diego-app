// Emails desde el Gmail de Diego (SMTP con "contraseña de aplicación"). Gratis hasta ~500 envíos/día.
import nodemailer from "nodemailer";

let transporter = null;

export function mailConfigured(env = process.env) {
    return Boolean(env.GMAIL_USER && env.GMAIL_APP_PASSWORD);
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const prettyDate = (d) => d.split("-").reverse().join("/");

// Nunca lanza error: si el email falla, la reserva sigue siendo válida
export async function sendMail(env, { to, subject, html }) {
    if (!to) return false;
    if (!mailConfigured(env)) {
        console.log(`[EMAIL simulado] Para: ${to} | ${subject}`);
        return false;
    }
    try {
        transporter ||= nodemailer.createTransport({
            service: "gmail",
            auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD.replace(/\s+/g, "") }
        });
        await transporter.sendMail({ from: `"La Barbería de Diego" <${env.GMAIL_USER}>`, to, subject, html });
        return true;
    } catch (err) {
        console.error("Error enviando email:", err.message);
        return false;
    }
}

const shell = (title, color, body) => `
<div style="font-family: Arial, sans-serif; background:#121212; color:#f3f4f6; padding:24px; border-radius:12px; max-width:540px; margin:0 auto; border:1px solid #333;">
  <div style="text-align:center; border-bottom:2px solid ${color}; padding-bottom:12px; margin-bottom:18px;">
    <h1 style="color:#c9a857; margin:0; font-size:22px; letter-spacing:2px;">LA BARBERÍA DE DIEGO</h1>
    <p style="color:${color}; margin:6px 0 0; font-size:13px; font-weight:bold;">${title}</p>
  </div>
  ${body}
</div>`;

const details = (b) => `
  <div style="background:#1c1c1e; border:1px solid #2c2c2e; border-radius:8px; padding:16px; margin:16px 0; font-size:14px; line-height:1.8;">
    <b style="color:#c9a857;">Código:</b> #${esc(b.bookingId)}<br>
    <b style="color:#c9a857;">Servicio:</b> ${esc(b.serviceName)}<br>
    <b style="color:#c9a857;">Fecha:</b> ${esc(prettyDate(b.date))}<br>
    <b style="color:#c9a857;">Horario:</b> de ${esc(b.time)}h a ${esc(b.endTime)}h<br>
    <b style="color:#c9a857;">Precio:</b> ${esc(b.price)}
  </div>`;

export const templates = {
    clientConfirmed: (b) => ({
        subject: `✂️ Cita confirmada #${b.bookingId} - ${prettyDate(b.date)} a las ${b.time}h`,
        html: shell("CITA CONFIRMADA", "#c9a857", `
  <p>Hola <b>${esc(b.clientName)}</b>, tu cita ha quedado reservada:</p>${details(b)}
  <p style="font-size:12px; color:#9ca3af;">Para consultar o cancelar entra en la web con tu código y tu teléfono. Las cancelaciones deben hacerse con al menos 2 horas de antelación.</p>`)
    }),
    clientCancelled: (b) => ({
        subject: `Cita cancelada #${b.bookingId}`,
        html: shell("CITA CANCELADA", "#ef4444", `<p>Hola <b>${esc(b.clientName)}</b>, tu cita ha sido cancelada:</p>${details(b)}<p>¡Esperamos verte pronto!</p>`)
    }),
    // Cuando es Diego quien cancela desde el panel: enlace a la web para pedir otra cita
    clientCancelledByShop: (b, { siteUrl = "", reason = "" } = {}) => {
        const url = /^https?:\/\//i.test(siteUrl) ? siteUrl : "";
        const link = url
            ? `<div style="text-align:center; margin:22px 0 8px;"><a href="${esc(url)}" style="background:#c9a857; color:#121212; text-decoration:none; font-weight:bold; padding:12px 22px; border-radius:8px; display:inline-block;">Reservar otra cita</a></div>
  <p style="font-size:12px; color:#9ca3af; text-align:center;">O entra en <a style="color:#c9a857" href="${esc(url)}">${esc(url.replace(/^https?:\/\//i, ""))}</a></p>`
            : `<p>Puedes reservar otra cita cuando quieras desde nuestra web.</p>`;
        return {
            subject: `Tu cita #${b.bookingId} ha sido cancelada por la barbería`,
            html: shell("CITA CANCELADA POR LA BARBERÍA", "#ef4444", `
  <p>Hola <b>${esc(b.clientName)}</b>, sentimos comunicarte que hemos tenido que cancelar tu cita:</p>${details(b)}
  ${reason ? `<p><b style="color:#c9a857;">Motivo:</b> ${esc(reason)}</p>` : ""}
  <p>Disculpa las molestias. Elige el día y la hora que mejor te vengan:</p>${link}`)
        };
    },
    diegoNew: (b) => ({
        subject: `💈 Nueva cita: ${b.clientName} - ${prettyDate(b.date)} ${b.time}h`,
        html: shell("NUEVA CITA", "#22c55e", `${details(b)}
  <p><b>Cliente:</b> ${esc(b.clientName)}<br><b>Teléfono:</b> <a style="color:#c9a857" href="tel:${esc(b.clientPhone)}">${esc(b.clientPhone)}</a><br><b>Email:</b> ${esc(b.clientEmail || "-")}<br><b>Notas:</b> ${esc(b.clientNotes || "-")}</p>`)
    }),
    diegoCancelled: (b) => ({
        subject: `⚠️ Cita cancelada: ${b.clientName} - ${prettyDate(b.date)} ${b.time}h`,
        html: shell("CITA CANCELADA POR EL CLIENTE", "#ef4444", `${details(b)}<p><b>Cliente:</b> ${esc(b.clientName)} (${esc(b.clientPhone)})</p><p style="color:#4ade80;">El hueco ha quedado libre.</p>`)
    })
};
