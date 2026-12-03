// /colegio: PIN (material y circulares) y código por correo (autorizaciones).
import { compressImage } from "./compressImage"

const PIN_KEY = "mf.colegio"
const AUTH_KEY = "mf.colegio.auth"

export type ColegioRole = "alta" | "consulta"

export type ColegioResult<T> =
  | ({ ok: true } & T)
  | { ok: false; message: string; expired: boolean; fields?: Record<string, string>; data?: Record<string, unknown> }

function tokenExp(token: string): number {
  try {
    const body = token.split(".")[0] ?? ""
    const json = atob(body.replaceAll("-", "+").replaceAll("_", "/"))
    const payload = JSON.parse(json) as { exp?: number }
    return typeof payload.exp === "number" ? payload.exp * 1000 : 0
  } catch {
    return 0
  }
}

function alive(token: string | null): token is string {
  return Boolean(token) && tokenExp(token as string) > Date.now() + 30_000
}

// --- Sesión con PIN (12 h en este dispositivo) ------------------------------
export function pinSession(): { token: string; role: ColegioRole } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PIN_KEY) ?? "null") as { token?: string; role?: ColegioRole } | null
    if (!saved || !alive(saved.token ?? null) || (saved.role !== "alta" && saved.role !== "consulta")) return null
    return { token: saved.token as string, role: saved.role }
  } catch {
    return null
  }
}
export function savePinSession(token: string, role: ColegioRole) {
  localStorage.setItem(PIN_KEY, JSON.stringify({ token, role }))
}
export function clearPinSession() {
  localStorage.removeItem(PIN_KEY)
}

// --- Sesión con código para consultar autorizaciones (12 h) ------------------
export interface AuthSession {
  token: string
  email: string
  canEdit: boolean
}
export function authSession(): AuthSession | null {
  try {
    const saved = JSON.parse(localStorage.getItem(AUTH_KEY) ?? "null") as AuthSession | null
    if (!saved || !alive(saved.token)) return null
    return saved
  } catch {
    return null
  }
}
export function saveAuthSession(session: AuthSession) {
  localStorage.setItem(AUTH_KEY, JSON.stringify(session))
}
export function clearAuthSession() {
  localStorage.removeItem(AUTH_KEY)
}
export function tokenAlive(token: string | null): boolean {
  return alive(token)
}

// --- Llamadas ----------------------------------------------------------------
async function request<T>(body: BodyInit, token: string | null, json: boolean): Promise<ColegioResult<T>> {
  const base = import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, "")
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (!base || !key) return { ok: false, message: "La aplicación no está configurada.", expired: false }
  let response: Response
  try {
    response = await fetch(`${base}/functions/v1/colegio`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${token ?? key}`,
        ...(json ? { "Content-Type": "application/json" } : {}),
      },
      body,
    })
  } catch {
    return { ok: false, message: "No hay conexión. Inténtalo de nuevo.", expired: false }
  }
  const payload = (await response.json().catch(() => null)) as ({ ok?: boolean; message?: string; fields?: Record<string, string> } & T) | null
  if (!response.ok || !payload?.ok) {
    return {
      ok: false,
      message: typeof payload?.message === "string" ? payload.message : "No se ha podido completar. Inténtalo de nuevo.",
      expired: response.status === 401,
      fields: payload?.fields,
      data: payload ?? undefined,
    }
  }
  return payload as { ok: true } & T
}

export function colegioPost<T>(action: string, body: Record<string, unknown> = {}, token: string | null = null) {
  return request<T>(JSON.stringify({ ...body, action }), token, true)
}

export function colegioUpload<T>(action: string, form: FormData, token: string | null) {
  form.set("action", action)
  return request<T>(form, token, false)
}

/** Fotos: se comprimen como en los partes. PDF y Word van tal cual (máx. 10 MB). */
export async function prepareFile(file: File): Promise<{ blob: Blob; name: string }> {
  const isImage = file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)
  if (!isImage) return { blob: file, name: file.name }
  const blob = await compressImage(file)
  const base = file.name.replace(/\.[^.]*$/, "") || "foto"
  return { blob, name: `${base}.jpg` }
}

/** Abre el archivo en otra pestaña con un enlace firmado de corta duración. */
export async function openSignedFile(load: () => Promise<ColegioResult<{ url: string }>>): Promise<string | null> {
  const win = window.open("", "_blank")
  const result = await load()
  if (!result.ok) {
    win?.close()
    return result.message
  }
  if (win) {
    win.opener = null
    win.location.href = result.url
  } else {
    window.location.href = result.url
  }
  return null
}

/** Fecha de hoy en Madrid, YYYY-MM-DD. */
export function todayMadrid(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}

export function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-")
  return y && m && d ? `${d}/${m}/${y}` : iso
}
