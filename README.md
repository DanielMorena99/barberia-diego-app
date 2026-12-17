# 💈 La Barbería de Diego — Web de citas (sin Make)

Web de reservas + panel de Diego, alojada **gratis** en Netlify. Sustituye al escenario de Make:

| Antes (Make, 9 €/mes) | Ahora (gratis) |
|---|---|
| Webhook + 6 rutas | Una Netlify Function en `/api` |
| Google Sheets | **La misma hoja de Google Sheets** (no se pierde ninguna cita) |
| Google Calendar | El mismo Google Calendar de Diego |
| Gmail de Make | Gmail de Diego (contraseña de aplicación) |

## Qué arregla respecto a la versión con Make

- **El servidor comprueba cada reserva** (horario actual, día cerrado, festivos de Calendar, hueco libre). Ya no se puede reservar a las 21:00 aunque alguien tenga una versión vieja de la web o mande la petición a mano.
- **Citas dobles:** se comprueba el hueco antes y después de escribir en la hoja; si dos clientes reservan a la vez, gana el primero.
- **Precio y duración** salen del servidor, no de lo que mande el navegador.
- **Consultar/cancelar** exige código **y** teléfono. Cancelar respeta las 2 horas de antelación.
- **Panel de admin:** la contraseña ya no está en el código; la comprueba el servidor y guardar el horario exige haber iniciado sesión.
- **Diego cancela desde el panel:** "Próximas citas" lista las citas pendientes. Al cancelar una, la hoja queda en `CANCELADA (barbería)`, se borra del Calendar y el cliente recibe un email con un botón para reservar otra cita en la web (con un motivo opcional). Diego puede cancelar aunque falten menos de 2 horas.

## Estructura

```
public/                  La web (lo que ve el cliente)
  index.html, app.js     Reservas
  admin.html             Panel de Diego
netlify/functions/api.mjs   Servidor (/api)
netlify/lib/
  schedule.mjs           Reglas de horario (turnos, ocupado, pasado, 2 h...)
  actions.mjs            Acciones: GET_CONFIG, GET_SLOTS, CREATE, LOOKUP, CANCEL, ADMIN_LOGIN, SAVE_CONFIG, ADMIN_BOOKINGS, ADMIN_CANCEL
  store.mjs              Lectura/escritura en Google Sheets (por nombre de columna)
  google.mjs             Conexión con Google Sheets y Calendar
  mail.mjs               Emails desde Gmail
tests/                   Pruebas automáticas (npm test)
scripts/local-server.mjs Servidor para probar en tu ordenador (npm run dev)
```

---

## Puesta en marcha (una sola vez)

### 1. Cuenta de servicio de Google (para Sheets y Calendar)

Es un "robot" de Google con su propio correo, al que das permiso sobre la hoja y el calendario. Gratis.

1. Entra en <https://console.cloud.google.com/> con la cuenta de Diego y crea un proyecto (ej. `barberia-diego`).
2. **APIs y servicios → Biblioteca**: activa **Google Sheets API** y **Google Calendar API**.
3. **APIs y servicios → Credenciales → Crear credenciales → Cuenta de servicio**. Ponle un nombre y termina.
4. Entra en la cuenta creada → pestaña **Claves → Agregar clave → JSON**. Se descarga un archivo `.json`.
   ⚠️ Ese archivo es una contraseña: **no lo subas a GitHub ni lo mandes por chat**.
5. Copia el correo de la cuenta de servicio (termina en `@...iam.gserviceaccount.com`).

### 2. Dar permiso al robot

- **Google Sheets:** abre tu hoja de reservas → **Compartir** → pega el correo del robot → **Editor**.
- **Google Calendar:** en <https://calendar.google.com> → ⚙️ del calendario de Diego → **Compartir con determinadas personas** → pega el correo del robot → **Hacer cambios en eventos**.

### 3. Revisar la hoja

La hoja necesita dos pestañas. ⚠️ **No las renombres**: el escenario de Make usa los mismos nombres y dejaría de funcionar. Si se llaman distinto, cambia `SHEET_BOOKINGS_TAB` / `SHEET_CONFIG_TAB`, no la hoja.

- **Hoja 1** (reservas): una fila por cita. El servidor reconoce las columnas por su encabezado (da igual el orden, las tildes o un "(B)" al final). Obligatorias: `ID Reserva`, `Fecha`, `Hora Inicio`, `Estado`. Recomendadas: `Hora Fin`, `Cliente` o `Nombre`, `Teléfono`, `Email`, `Servicio`, `Precio`, `Duración`, `Notas`, `ID Evento`, `Fecha Creación`.
- **Configuracion**: fila 1 encabezados y fila 2 valores: `Temporada`, `Horario_Manana`, `Horario_Tarde`, `Horario_Sabados`, `Sabados_Tarde_Cerrado`, `Dias_Cerrados`, `Precios_Servicios` (también valen `morningSlots`, `afternoonSlots`...). Si falta alguna, guardar desde el panel da error en vez de guardar a medias.

💡 Pon la columna `closedWeekdays` como **Formato → Número → Texto sin formato**, para que Sheets no convierta `0,2` en un número decimal.

### 4. Contraseña de aplicación de Gmail

1. En la cuenta de Google de Diego activa la **verificación en 2 pasos** (si no lo está).
2. Ve a <https://myaccount.google.com/apppasswords>, crea una llamada `Barberia web` y copia las 16 letras.
   No es su contraseña normal y se puede revocar en cualquier momento.

### 5. Netlify

1. En Netlify: **Add new site → Import an existing project → GitHub** y elige este repositorio. Netlify lee `netlify.toml` solo (carpeta `public`, funciones en `netlify/functions`).
2. **Site configuration → Environment variables**, añade (ver `.env.example`):

| Variable | Valor |
|---|---|
| `GOOGLE_CLIENT_EMAIL` | `client_email` del archivo JSON |
| `GOOGLE_PRIVATE_KEY` | `private_key` del JSON, completo (con `-----BEGIN PRIVATE KEY-----`...) |
| `GOOGLE_SHEET_ID` | El trozo largo de la URL de la hoja: `docs.google.com/spreadsheets/d/`**ESTO**`/edit` |
| `SHEET_BOOKINGS_TAB` / `SHEET_CONFIG_TAB` | `Hoja 1` / `Configuracion` (nombre exacto de las pestañas) |
| `GOOGLE_CALENDAR_ID` | El Gmail de Diego (o el ID del calendario en sus ajustes) |
| `GMAIL_USER` | Gmail de Diego |
| `GMAIL_APP_PASSWORD` | Las 16 letras del paso 4 |
| `NOTIFY_EMAIL` | Dónde avisar a Diego de citas nuevas/canceladas |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Acceso al panel (**usa una contraseña NUEVA**, la antigua estaba a la vista) |
| `ADMIN_TOKEN_SECRET` | Texto aleatorio largo (cámbialo para cerrar todas las sesiones del panel) |

3. **Deploys → Trigger deploy**. Cada vez que se suba un cambio a GitHub, Netlify publica solo.

### 6. Comprobar

1. Abre la web, elige servicio y día: el último turno debe ser el del panel.
2. Haz una reserva de prueba → debe aparecer en la hoja, en el Calendar y llegar el email.
3. Cancélala desde "¿Ya tienes una cita?" con el código y el teléfono.
4. Cuando todo funcione, **apaga el escenario de Make** y cancela la suscripción.

---

## Trabajar en local

```bash
npm install
npm test        # pruebas automáticas
npm run dev     # http://localhost:8888
```

Sin variables de Google, `npm run dev` usa datos de prueba en `data-local/db.json` (no toca nada real).
Para probar contra la hoja real, copia `.env.example` como `.env` y rellénalo.

## Límites gratuitos

- **Netlify:** de sobra para una barbería (cientos de visitas al día).
- **Google Sheets/Calendar API:** gratis, con límites muy por encima de este uso.
- **Gmail:** hasta ~500 emails al día.
