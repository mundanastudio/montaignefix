/** Único sitio: quién usa /colegio. Lo leen la Edge Function colegio y el frontend. */

/** Dan de alta y editan autorizaciones; crean y corrigen circulares. */
export const COLEGIO_ALTA_EMAILS = [
  "recepcion@colegiomontaignesevilla.com",
  "francisco.flores@grupomontaigne.com",
  "curromena89@gmail.com",
] as const

/** Consultan autorizaciones (código por correo) y reciben las circulares. */
export const COLEGIO_CONSULTA_EMAILS = [
  "patriciacastilloorozco33@gmail.com",
  "susanacrespomarquez@gmail.com",
  "remelucia78@gmail.com",
  "16.11.96.maria@gmail.com",
  "scmary97@gmail.com",
  "francisco.flores@grupomontaigne.com",
  "curromena89@gmail.com",
  "recepcion@colegiomontaignesevilla.com",
  "orleyalejandro@gmail.com",
] as const

/** Destinatarios fijos de cada circular. */
export const CIRCULAR_RECIPIENTS = COLEGIO_CONSULTA_EMAILS

export type ColegioScope = "alta" | "consulta"

export function canUseScope(email: string, scope: ColegioScope): boolean {
  const value = email.trim().toLowerCase()
  if (scope === "alta") return (COLEGIO_ALTA_EMAILS as readonly string[]).includes(value)
  return (
    (COLEGIO_CONSULTA_EMAILS as readonly string[]).includes(value) ||
    (COLEGIO_ALTA_EMAILS as readonly string[]).includes(value)
  )
}

export const COLEGIO_FILE_MAX_BYTES = 10 * 1024 * 1024
export const COLEGIO_FILE_ACCEPT =
  "image/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
