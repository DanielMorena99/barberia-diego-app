// Netlify Function: todo el servidor de la web responde en /api
import { handleAction, UserError } from "../lib/actions.mjs";
import { createStore } from "../lib/store.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

export async function handleRequest(req, env = process.env) {
    if (req.method !== "POST") return json({ error: "Usa POST" }, 405);
    let payload;
    try { payload = await req.json(); } catch { return json({ error: "JSON no válido" }, 400); }
    try {
        // Dirección de la web para los enlaces de los emails (PUBLIC_SITE_URL si se quiere fijar un dominio)
        const siteUrl = String(env.PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/+$/, "");
        const result = await handleAction(payload.action, payload, { store: createStore(env), env, siteUrl });
        return json(result);
    } catch (err) {
        if (err instanceof UserError) return json({ success: false, message: err.message }, err.status);
        console.error(`Error en ${payload.action}:`, err);
        return json({ success: false, message: "Error en el servidor. Inténtalo de nuevo en unos minutos." }, 500);
    }
}

export default (req) => handleRequest(req);

export const config = { path: "/api" };
