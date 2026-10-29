// Servidor local para probar la web sin Netlify: sirve /public y responde /api igual que la Netlify Function.
// Uso: npm run dev  →  http://localhost:8888
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Cargar .env si existe (sin dependencias)
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) {
            process.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
        }
    }
}
process.env.LOCAL_DEV ??= "1";

const { handleRequest } = await import("../netlify/functions/api.mjs");
const PORT = Number(process.env.PORT || 8888);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (url.pathname === "/api") {
        const body = await new Promise(r => { let b = ""; req.on("data", c => b += c); req.on("end", () => r(b)); });
        const response = await handleRequest(new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? body : undefined }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
        return;
    }
    let file = path.join(root, "public", decodeURIComponent(url.pathname));
    if (!file.startsWith(path.join(root, "public"))) { res.writeHead(403); res.end(); return; }
    if (url.pathname.endsWith("/")) file = path.join(file, "index.html");
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end("No encontrado"); return; }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
        res.end(data);
    });
}).listen(PORT, () => {
    console.log(`Web en http://localhost:${PORT}  (datos: ${process.env.GOOGLE_SHEET_ID ? "Google Sheets REAL" : "data-local/db.json"})`);
});
