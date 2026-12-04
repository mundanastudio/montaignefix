// /colegio: una sola Edge Function con acciones.
// - PIN 1704 (alta) / 0110 (consulta): material y circulares.
// - Código por correo: autorizaciones de salida (consulta 12 h; alta y edición, siempre código nuevo).
import { normalizeEmail, requesterEmailFieldError } from "../_shared/allowedEmails.ts"
import { rpc } from "../_shared/admin.ts"
import {
  AUTH_ALTA_SESSION_MS,
  COLEGIO_SESSION_MS,
  assertNotLocked,
  assertConfigured,
  colegioPinHash,
  recordAttempt,
  secretDigest,
  signToken,
  verifySecret,
} from "../_shared/auth.ts"
import {
  downloadColegioFile,
  eventLabel,
  fileFromForm,
  removeColegioFiles,
  requireAuthEmail,
  requireColegio,
  signedColegioUrl,
  uploadColegioFile,
} from "../_shared/colegio.ts"
import { CIRCULAR_RECIPIENTS, canUseScope, type ColegioScope } from "../_shared/colegioAccess.ts"
import { asciiFileName, notifyMaterialRequest, sendAccessCode, sendCircular, type CircularMailKind } from "../_shared/email.ts"
import { HttpError, clientIp, db, handle, json, readJson, text } from "../_shared/http.ts"

const CODE_MINUTES = 10
const CODE_MAX_ATTEMPTS = 5
const CODES_PER_HOUR = 5
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function chars(value: string): number {
  return [...value].length
}

function id(value: unknown, message = "No encontramos ese registro."): string {
  const value_ = text(value).trim()
  if (!UUID.test(value_)) throw new HttpError(400, { ok: false, message })
  return value_
}

function fieldsError(fields: Record<string, string>): Response {
  return json(400, { ok: false, message: Object.values(fields)[0] ?? "Revisa los datos.", fields })
}

function scopeOf(value: unknown): ColegioScope {
  const scope = text(value)
  if (scope !== "alta" && scope !== "consulta") throw new HttpError(400, { ok: false, message: "Acceso no válido." })
  return scope
}

// ---------------------------------------------------------------------------
// PIN de /colegio
// ---------------------------------------------------------------------------
async function pinLogin(req: Request, body: Record<string, unknown>): Promise<Response> {
  const pin = text(body.pin).trim()
  if (!/^\d{4}$/.test(pin)) return json(400, { ok: false, message: "El PIN tiene 4 dígitos." })
  const alta = colegioPinHash("alta")
  const consulta = colegioPinHash("consulta")
  await assertConfigured(alta ?? consulta)
  const ip = clientIp(req)
  await assertNotLocked("colegio", ip)
  let role: "alta" | "consulta" | null = null
  if (alta && (await verifySecret(pin, alta))) role = "alta"
  else if (consulta && (await verifySecret(pin, consulta))) role = "consulta"
  await recordAttempt("colegio", ip, role !== null)
  if (!role) return json(401, { ok: false, message: "El PIN no es correcto." })
  return json(200, { ok: true, token: await signToken("colegio", role), role })
}

// ---------------------------------------------------------------------------
// Material (LZ-xxxx)
// ---------------------------------------------------------------------------
async function materialCreate(req: Request, body: Record<string, unknown>): Promise<Response> {
  await requireColegio(req, "consulta")
  const name = text(body.name).trim()
  const email = normalizeEmail(text(body.email))
  const place = text(body.place).trim()
  const reason = text(body.reason).trim()
  const raw = Array.isArray(body.items) ? body.items : []
  const items = raw
    .map((item) => {
      const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {}
      return { description: text(row.description).trim(), quantity: Number(row.quantity) }
    })
    .filter((item) => item.description !== "")

  const fields: Record<string, string> = {}
  if (!name) fields.name = "Escribe tu nombre."
  else if (chars(name) > 120) fields.name = "El nombre no puede pasar de 120 caracteres."
  const emailError = requesterEmailFieldError(email)
  if (emailError) fields.email = emailError === "Escribe tu email: te avisaremos cuando esté solucionado." ? "Escribe tu email: te avisaremos cuando esté comprado." : emailError
  if (chars(place) > 200) fields.place = "El lugar no puede pasar de 200 caracteres."
  if (chars(reason) > 500) fields.reason = "El motivo no puede pasar de 500 caracteres."
  if (items.length === 0) fields.items = "Añade al menos un material."
  else if (items.length > 40) fields.items = "Puedes pedir hasta 40 materiales a la vez."
  else if (items.some((item) => chars(item.description) > 200)) fields.items = "Cada material puede tener como máximo 200 caracteres."
  else if (items.some((item) => !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999)) {
    fields.items = "La cantidad tiene que estar entre 1 y 999."
  }
  if (Object.keys(fields).length > 0) return fieldsError(fields)

  const created = await rpc("create_material_request", {
    p_name: name,
    p_email: email,
    p_place: place,
    p_reason: reason,
    p_items: items,
  })
  await notifyMaterialRequest(String(created.id))
  return json(200, { ok: true, code: created.code })
}

// ---------------------------------------------------------------------------
// Circulares
// ---------------------------------------------------------------------------
async function circularList(req: Request): Promise<Response> {
  const role = await requireColegio(req, "consulta")
  const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString()
  const { data, error } = await db()
    .from("circulars")
    .select("id, body, place, event_at, file_name, file_type, status, version, created_at, updated_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(300)
  if (error) throw new HttpError(500, { ok: false, message: "No se han podido cargar las circulares." })
  return json(200, {
    ok: true,
    role,
    circulars: (data ?? []).map((row) => ({
      id: row.id,
      body: row.body,
      place: row.place,
      eventAt: row.event_at,
      eventLabel: eventLabel(String(row.event_at)),
      fileName: row.file_name,
      fileType: row.file_type,
      status: row.status,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  })
}

async function circularFile(req: Request, body: Record<string, unknown>): Promise<Response> {
  await requireColegio(req, "consulta")
  const { data } = await db().from("circulars").select("file_path, file_name").eq("id", id(body.id)).maybeSingle()
  if (!data) return json(404, { ok: false, message: "No encontramos esa circular." })
  return json(200, { ok: true, url: await signedColegioUrl(String(data.file_path), String(data.file_name)) })
}

function readCircularFields(body: Record<string, unknown>) {
  const place = text(body.place).trim()
  const content = text(body.body).trim()
  const eventAt = text(body.eventAt).trim()
  const when = new Date(eventAt)
  const fields: Record<string, string> = {}
  if (!place) fields.place = "Indica el lugar."
  else if (chars(place) > 200) fields.place = "El lugar no puede pasar de 200 caracteres."
  if (!eventAt || Number.isNaN(when.getTime())) fields.eventAt = "Indica la fecha y la hora."
  if (!content) fields.body = "Escribe el texto de la circular."
  else if (chars(content) > 4000) fields.body = "El texto no puede pasar de 4000 caracteres."
  return { place, content, when, fields }
}

async function mailCircular(kind: CircularMailKind, row: { place: string; body: string; event_at: string; file_path: string; file_name: string; file_type: string }, bytes?: Uint8Array) {
  const file = bytes ?? (await downloadColegioFile(row.file_path))
  return sendCircular({
    recipients: CIRCULAR_RECIPIENTS,
    kind,
    place: row.place,
    eventLabel: eventLabel(row.event_at),
    body: row.body,
    file: { bytes: file, name: asciiFileName(row.file_name, "circular"), type: row.file_type },
  })
}

async function circularSave(req: Request, body: Record<string, unknown>, form: FormData | null): Promise<Response> {
  await requireColegio(req, "alta")
  const editing = text(body.id).trim() !== ""
  const { place, content, when, fields } = readCircularFields(body)
  if (Object.keys(fields).length > 0) return fieldsError(fields)
  const file = await fileFromForm(form, !editing)

  if (!editing) {
    const circularId = crypto.randomUUID()
    const path = await uploadColegioFile(`circulares/${circularId}`, file!)
    const row = {
      id: circularId,
      body: content,
      place,
      event_at: when.toISOString(),
      file_path: path,
      file_name: file!.name,
      file_type: file!.type,
      file_size: file!.bytes.length,
    }
    const { error } = await db().from("circulars").insert(row)
    if (error) {
      console.error("circular-insert", error.code)
      await removeColegioFiles([path])
      throw new HttpError(500, { ok: false, message: "No se ha podido guardar la circular. Inténtalo de nuevo." })
    }
    const mail = await mailCircular("nueva", row, file!.bytes)
    return json(200, { ok: true, id: circularId, ...mail })
  }

  const circularId = id(body.id, "No encontramos esa circular.")
  const { data: current } = await db().from("circulars").select("*").eq("id", circularId).maybeSingle()
  if (!current) return json(404, { ok: false, message: "No encontramos esa circular." })
  if (current.status === "anulada") return json(400, { ok: false, message: "Esta circular está anulada. Crea una nueva." })
  let path = String(current.file_path)
  if (file) path = await uploadColegioFile(`circulares/${circularId}`, file)
  const update = {
    body: content,
    place,
    event_at: when.toISOString(),
    file_path: path,
    file_name: file ? file.name : String(current.file_name),
    file_type: file ? file.type : String(current.file_type),
    file_size: file ? file.bytes.length : Number(current.file_size),
    version: Number(current.version) + 1,
    updated_at: new Date().toISOString(),
  }
  const { error } = await db().from("circulars").update(update).eq("id", circularId)
  if (error) {
    console.error("circular-update", error.code)
    if (file) await removeColegioFiles([path])
    throw new HttpError(500, { ok: false, message: "No se ha podido guardar la corrección. Inténtalo de nuevo." })
  }
  if (file) await removeColegioFiles([String(current.file_path)])
  const mail = await mailCircular("correccion", update, file?.bytes)
  return json(200, { ok: true, id: circularId, ...mail })
}

async function circularCancel(req: Request, body: Record<string, unknown>): Promise<Response> {
  await requireColegio(req, "alta")
  const circularId = id(body.id, "No encontramos esa circular.")
  const { data: current } = await db().from("circulars").select("*").eq("id", circularId).maybeSingle()
  if (!current) return json(404, { ok: false, message: "No encontramos esa circular." })
  if (current.status === "anulada") return json(400, { ok: false, message: "Esta circular ya está anulada." })
  const { error } = await db()
    .from("circulars")
    .update({ status: "anulada", version: Number(current.version) + 1, updated_at: new Date().toISOString() })
    .eq("id", circularId)
  if (error) throw new HttpError(500, { ok: false, message: "No se ha podido anular. Inténtalo de nuevo." })
  const mail = await mailCircular("anulada", {
    place: String(current.place),
    body: String(current.body),
    event_at: String(current.event_at),
    file_path: String(current.file_path),
    file_name: String(current.file_name),
    file_type: String(current.file_type),
  })
  return json(200, { ok: true, ...mail })
}

// ---------------------------------------------------------------------------
// Código por correo (autorizaciones)
// ---------------------------------------------------------------------------
async function codeRequest(body: Record<string, unknown>): Promise<Response> {
  const email = normalizeEmail(text(body.email))
  const scope = scopeOf(body.scope)
  if (!email) return json(400, { ok: false, message: "Escribe tu correo.", fields: { email: "Escribe tu correo." } })
  if (!canUseScope(email, scope)) {
    const message = scope === "alta"
      ? "Ese correo no puede dar de alta autorizaciones."
      : "Ese correo no tiene acceso a las autorizaciones."
    return json(403, { ok: false, message, fields: { email: message } })
  }
  await assertNotLocked("codigo", email)
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count } = await db()
    .from("access_codes")
    .select("id", { count: "exact", head: true })
    .eq("email", email)
    .gte("created_at", hourAgo)
  if ((count ?? 0) >= CODES_PER_HOUR) {
    return json(429, { ok: false, message: "Has pedido muchos códigos. Espera un rato y usa el último que te llegó." })
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0")
  const { error } = await db().from("access_codes").insert({
    email,
    scope,
    code_hash: await secretDigest(`${email}:${scope}:${code}`),
    expires_at: new Date(Date.now() + CODE_MINUTES * 60 * 1000).toISOString(),
  })
  if (error) throw new HttpError(500, { ok: false, message: "No se ha podido preparar el código. Inténtalo de nuevo." })
  const sent = await sendAccessCode(email, code, scope, CODE_MINUTES)
  if (!sent.ok) return json(502, { ok: false, message: "No se ha podido enviar el correo con el código. Inténtalo de nuevo." })
  return json(200, { ok: true, minutes: CODE_MINUTES })
}

async function codeVerify(body: Record<string, unknown>): Promise<Response> {
  const email = normalizeEmail(text(body.email))
  const scope = scopeOf(body.scope)
  const code = text(body.code).replace(/\s+/g, "")
  if (!/^\d{6}$/.test(code)) return json(400, { ok: false, message: "El código tiene 6 cifras." })
  if (!canUseScope(email, scope)) return json(403, { ok: false, message: "Ese correo no tiene acceso." })
  await assertNotLocked("codigo", email)
  const { data: row } = await db()
    .from("access_codes")
    .select("id, code_hash, attempts, expires_at")
    .eq("email", email)
    .eq("scope", scope)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!row) return json(401, { ok: false, message: "El código ha caducado. Pide uno nuevo." })
  if (Number(row.attempts) >= CODE_MAX_ATTEMPTS) {
    return json(401, { ok: false, message: "Has fallado demasiadas veces. Pide un código nuevo." })
  }
  const valid = (await secretDigest(`${email}:${scope}:${code}`)) === row.code_hash
  await recordAttempt("codigo", email, valid)
  if (!valid) {
    await db().from("access_codes").update({ attempts: Number(row.attempts) + 1 }).eq("id", row.id)
    return json(401, { ok: false, message: "El código no es correcto." })
  }
  const { data: used } = await db()
    .from("access_codes")
    .update({ used_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("used_at", null)
    .select("id")
    .maybeSingle()
  if (!used) return json(401, { ok: false, message: "Ese código ya se ha usado. Pide uno nuevo." })
  const lifetimeMs = scope === "alta" ? AUTH_ALTA_SESSION_MS : COLEGIO_SESSION_MS
  return json(200, {
    ok: true,
    token: await signToken("auth", email, { scope, lifetimeMs }),
    scope,
    email,
    canEdit: canUseScope(email, "alta"),
    expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
  })
}

// ---------------------------------------------------------------------------
// Autorizaciones
// ---------------------------------------------------------------------------
async function authList(req: Request, body: Record<string, unknown>): Promise<Response> {
  const session = await requireAuthEmail(req, "consulta")
  const { data, error } = await db().rpc("list_authorizations", {
    p_query: text(body.q).slice(0, 120),
    p_date: null,
    p_limit: 300,
  })
  if (error) throw new HttpError(500, { ok: false, message: "No se han podido cargar las autorizaciones." })
  return json(200, { ok: true, authorizations: data ?? [], canEdit: canUseScope(session.sub, "alta") })
}

async function authFile(req: Request, body: Record<string, unknown>): Promise<Response> {
  await requireAuthEmail(req, "consulta")
  const { data } = await db().from("authorizations").select("file_path, file_name").eq("id", id(body.id)).maybeSingle()
  if (!data) return json(404, { ok: false, message: "No encontramos esa autorización." })
  return json(200, { ok: true, url: await signedColegioUrl(String(data.file_path), String(data.file_name), 60) })
}

async function authSave(req: Request, body: Record<string, unknown>, form: FormData | null): Promise<Response> {
  const session = await requireAuthEmail(req, "alta")
  const editing = text(body.id).trim() !== ""
  const studentName = text(body.studentName).replace(/\s+/g, " ").trim()
  const noDate = text(body.noDate) === "1"
  const exitDate = noDate ? "" : text(body.exitDate).trim()
  const exitTime = text(body.exitTime).trim()
  const course = text(body.course).trim()
  const group = text(body.group).trim()
  const fields: Record<string, string> = {}
  if (chars(studentName) < 3) fields.studentName = "Escribe el nombre completo del alumno."
  else if (chars(studentName) > 160) fields.studentName = "El nombre no puede pasar de 160 caracteres."
  if (!noDate && (!/^\d{4}-\d{2}-\d{2}$/.test(exitDate) || Number.isNaN(Date.parse(`${exitDate}T00:00:00Z`)))) {
    fields.exitDate = "Indica la fecha de salida o marca «Sin fecha definida»."
  }
  if (exitTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(exitTime)) fields.exitTime = "La hora no es válida."
  if (chars(course) > 60) fields.course = "El curso no puede pasar de 60 caracteres."
  if (chars(group) > 60) fields.group = "La clase no puede pasar de 60 caracteres."
  if (Object.keys(fields).length > 0) return fieldsError(fields)

  // Mismo alumno (sin tildes, mayúsculas ni espacios de más): avisa y, si se confirma, sustituye.
  const excludeId = editing ? id(body.id, "No encontramos esa autorización.") : null
  const { data: same, error: sameError } = await db().rpc("same_student_authorizations", {
    p_name: studentName,
    p_exclude: excludeId,
  })
  if (sameError) throw new HttpError(500, { ok: false, message: "No se ha podido comprobar el alumno. Inténtalo de nuevo." })
  const previous = (Array.isArray(same) ? same : []) as Array<{ id: string; studentName: string; exitDate: string; createdAt: string; filePath: string }>
  if (previous.length > 0 && text(body.replace) !== "1") {
    return json(409, {
      ok: false,
      duplicate: true,
      message: `Ya hay una autorización de ${previous[0]!.studentName}. Si continúas, se borrará la anterior.`,
      previous: previous.map((row) => ({ studentName: row.studentName, exitDate: row.exitDate, createdAt: row.createdAt })),
    })
  }
  const removePrevious = async () => {
    if (previous.length === 0) return
    const { error: deleteError } = await db().from("authorizations").delete().in("id", previous.map((row) => row.id))
    if (deleteError) {
      console.error("auth-replace", deleteError.code)
      return
    }
    await removeColegioFiles(previous.map((row) => row.filePath))
  }

  const file = await fileFromForm(form, !editing)

  const values = {
    student_name: studentName,
    exit_date: noDate ? null : exitDate,
    exit_time: exitTime || null,
    course: course || null,
    class_group: group || null,
  }

  if (!editing) {
    const authId = crypto.randomUUID()
    const path = await uploadColegioFile(`autorizaciones/${authId}`, file!)
    const { error } = await db().from("authorizations").insert({
      id: authId,
      ...values,
      file_path: path,
      file_name: file!.name,
      file_type: file!.type,
      file_size: file!.bytes.length,
      created_by: session.sub,
    })
    if (error) {
      console.error("auth-insert", error.code)
      await removeColegioFiles([path])
      throw new HttpError(500, { ok: false, message: "No se ha podido guardar la autorización. Inténtalo de nuevo." })
    }
    await removePrevious()
    return json(200, { ok: true, id: authId, replaced: previous.length })
  }

  const authId = excludeId!
  const { data: current } = await db().from("authorizations").select("file_path").eq("id", authId).maybeSingle()
  if (!current) return json(404, { ok: false, message: "No encontramos esa autorización." })
  const path = file ? await uploadColegioFile(`autorizaciones/${authId}`, file) : String(current.file_path)
  const { error } = await db()
    .from("authorizations")
    .update({
      ...values,
      ...(file ? { file_path: path, file_name: file.name, file_type: file.type, file_size: file.bytes.length } : {}),
      updated_by: session.sub,
      updated_at: new Date().toISOString(),
    })
    .eq("id", authId)
  if (error) {
    console.error("auth-update", error.code)
    if (file) await removeColegioFiles([path])
    throw new HttpError(500, { ok: false, message: "No se ha podido guardar la autorización. Inténtalo de nuevo." })
  }
  if (file) await removeColegioFiles([String(current.file_path)])
  await removePrevious()
  return json(200, { ok: true, id: authId, replaced: previous.length })
}

// ---------------------------------------------------------------------------
Deno.serve((req) =>
  handle(req, async () => {
    let form: FormData | null = null
    let body: Record<string, unknown>
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      try {
        form = await req.formData()
      } catch {
        return json(400, { ok: false, message: "No se ha podido leer el formulario. Inténtalo de nuevo." })
      }
      body = {}
      for (const [key, value] of form.entries()) if (typeof value === "string") body[key] = value
    } else {
      body = await readJson(req)
    }

    switch (text(body.action)) {
      case "pin-login":
        return pinLogin(req, body)
      case "session":
        return json(200, { ok: true, role: await requireColegio(req, "consulta") })
      case "material-create":
        return materialCreate(req, body)
      case "circular-list":
        return circularList(req)
      case "circular-file":
        return circularFile(req, body)
      case "circular-save":
        return circularSave(req, body, form)
      case "circular-cancel":
        return circularCancel(req, body)
      case "code-request":
        return codeRequest(body)
      case "code-verify":
        return codeVerify(body)
      case "auth-list":
        return authList(req, body)
      case "auth-file":
        return authFile(req, body)
      case "auth-save":
        return authSave(req, body, form)
      default:
        return json(400, { ok: false, message: "Acción no válida." })
    }
  }),
)
