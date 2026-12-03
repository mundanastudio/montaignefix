// /colegio: archivos privados (circulares y autorizaciones), sesiones y limpieza a los 12 meses.
import { type TokenPayload, requireToken } from "./auth.ts"
import { canUseScope, COLEGIO_FILE_MAX_BYTES } from "./colegioAccess.ts"
import { HttpError, admin, db, publicStorageUrl } from "./http.ts"

export const COLEGIO_BUCKET = "montaigne-fix-colegio"

export interface StoredFile {
  bytes: Uint8Array
  type: string
  ext: string
  name: string
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value)
}

/** Tipo real por las primeras cifras del archivo, no por lo que diga el navegador. */
function sniff(bytes: Uint8Array, name: string): { type: string; ext: string } | null {
  const lower = name.toLowerCase()
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { type: "image/jpeg", ext: "jpg" }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return { type: "image/png", ext: "png" }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { type: "image/webp", ext: "webp" }
  }
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return { type: "application/pdf", ext: "pdf" }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return { type: "application/msword", ext: "doc" }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && lower.endsWith(".docx")) {
    return { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" }
  }
  return null
}

export async function fileFromForm(form: FormData | null, required: boolean): Promise<StoredFile | null> {
  const value = form?.get("file")
  if (!(value instanceof File) || value.size === 0) {
    if (required) {
      throw new HttpError(400, { ok: false, message: "Adjunta la foto o el archivo.", fields: { file: "Adjunta la foto o el archivo." } })
    }
    return null
  }
  if (value.size > COLEGIO_FILE_MAX_BYTES) {
    throw new HttpError(413, { ok: false, message: "El archivo no puede pasar de 10 MB.", fields: { file: "El archivo no puede pasar de 10 MB." } })
  }
  const bytes = new Uint8Array(await value.arrayBuffer())
  const kind = sniff(bytes, value.name)
  if (!kind) {
    throw new HttpError(400, {
      ok: false,
      message: "Solo se admiten fotos (JPG, PNG), PDF o Word.",
      fields: { file: "Solo se admiten fotos (JPG, PNG), PDF o Word." },
    })
  }
  const base = (value.name || "archivo").replace(/[\\/\r\n"]+/g, " ").trim().slice(0, 150) || "archivo"
  const name = base.toLowerCase().endsWith(`.${kind.ext}`) ? base : `${base.replace(/\.[^.]*$/, "")}.${kind.ext}`
  return { bytes, type: kind.type, ext: kind.ext, name }
}

export async function uploadColegioFile(folder: string, file: StoredFile): Promise<string> {
  const path = `${folder}/${crypto.randomUUID()}.${file.ext}`
  const { error } = await admin().storage.from(COLEGIO_BUCKET).upload(path, file.bytes, { contentType: file.type, upsert: false })
  if (error) throw new HttpError(500, { ok: false, message: "No se ha podido guardar el archivo. Inténtalo de nuevo." })
  return path
}

export async function removeColegioFiles(paths: string[]): Promise<void> {
  const unique = [...new Set(paths.filter(Boolean))]
  if (unique.length === 0) return
  const { error } = await admin().storage.from(COLEGIO_BUCKET).remove(unique)
  if (error) console.error("colegio-remove", error.name ?? "error")
}

export async function downloadColegioFile(path: string): Promise<Uint8Array> {
  const { data, error } = await admin().storage.from(COLEGIO_BUCKET).download(path)
  if (error || !data) throw new HttpError(500, { ok: false, message: "No se ha podido leer el archivo. Inténtalo de nuevo." })
  return new Uint8Array(await data.arrayBuffer())
}

/** Enlace firmado corto: no sirve reenviarlo. */
export async function signedColegioUrl(path: string, _fileName: string, seconds = 120): Promise<string> {
  const { data, error } = await admin().storage.from(COLEGIO_BUCKET).createSignedUrl(path, seconds)
  if (error || !data?.signedUrl) throw new HttpError(500, { ok: false, message: "No se ha podido abrir el archivo. Inténtalo de nuevo." })
  return publicStorageUrl(data.signedUrl)
}

/** Sesión con PIN de /colegio. role "alta" (1704) puede todo lo de "consulta" (0110). */
export async function requireColegio(req: Request, role: "alta" | "consulta"): Promise<"alta" | "consulta"> {
  const payload = await requireToken(req, ["colegio"])
  const own = payload.sub === "alta" ? "alta" : "consulta"
  if (role === "alta" && own !== "alta") {
    throw new HttpError(403, { ok: false, message: "Con este PIN solo se puede consultar. Para crear o corregir, entra con el PIN de alta." })
  }
  return own
}

/** Sesión con código por correo (autorizaciones). La lista de correos se comprueba en cada uso. */
export async function requireAuthEmail(req: Request, scope: "alta" | "consulta"): Promise<TokenPayload & { sub: string }> {
  const payload = await requireToken(req, ["auth"])
  const email = String(payload.sub)
  if (scope === "alta" && payload.scope !== "alta") {
    throw new HttpError(401, { ok: false, message: "Para guardar una autorización, pide un código nuevo de alta." })
  }
  if (!canUseScope(email, scope)) {
    throw new HttpError(403, { ok: false, message: "Tu correo ya no tiene acceso a las autorizaciones." })
  }
  return { ...payload, sub: email }
}

/** "viernes, 5 de diciembre de 2026, 10:30" en hora de Madrid. */
export function eventLabel(iso: string): string {
  const text = new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso))
  return text.replace(/, (\d{1,2}:\d{2})$/, " a las $1")
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000

/** Borra circulares y autorizaciones de más de 12 meses (registro y archivo). Lo llama report-tick. */
export async function purgeColegio(): Promise<{ authorizations: number; circulars: number }> {
  const cutoff = new Date(Date.now() - YEAR_MS).toISOString()
  let authorizations = 0
  let circulars = 0
  for (const table of ["authorizations", "circulars"] as const) {
    const { data, error } = await db().from(table).select("id, file_path").lt("created_at", cutoff).limit(200)
    if (error) {
      console.error("purge", table, error.code)
      continue
    }
    const rows = data ?? []
    if (rows.length === 0) continue
    await removeColegioFiles(rows.map((row) => String(row.file_path)))
    const { error: deleteError } = await db().from(table).delete().in("id", rows.map((row) => String(row.id)))
    if (deleteError) {
      console.error("purge-delete", table, deleteError.code)
      continue
    }
    if (table === "authorizations") authorizations = rows.length
    else circulars = rows.length
  }
  await db().from("access_codes").delete().lt("created_at", new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString())
  return { authorizations, circulars }
}
