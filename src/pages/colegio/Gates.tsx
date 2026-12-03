import { useState, type FormEvent, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { PinPad } from "../../components/auth/PinPad"
import { Alert } from "../../components/ui/Alert"
import { Button } from "../../components/ui/Button"
import { Card } from "../../components/ui/Card"
import { Input } from "../../components/ui/Field"
import {
  authSession,
  clearAuthSession,
  clearPinSession,
  colegioPost,
  pinSession,
  saveAuthSession,
  savePinSession,
  type AuthSession,
  type ColegioRole,
} from "../../lib/colegioApi"
import styles from "./Colegio.module.css"

export interface PinSession {
  token: string
  role: ColegioRole
  exit: () => void
}

/** PIN de /colegio. 1704 (alta) vale también para lo que pide 0110 (consulta). Se recuerda 12 h. */
export function PinGate({
  need,
  title,
  lead,
  children,
}: {
  need: ColegioRole
  title: string
  lead: string
  children: (session: PinSession) => ReactNode
}) {
  const [session, setSession] = useState(pinSession)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function exit() {
    clearPinSession()
    setSession(null)
  }

  async function submit(pin: string) {
    setBusy(true)
    setError(null)
    const result = await colegioPost<{ token: string; role: ColegioRole }>("pin-login", { pin })
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    if (need === "alta" && result.role !== "alta") {
      setError("Ese PIN solo sirve para consultar. Aquí hace falta el PIN de alta.")
      return
    }
    savePinSession(result.token, result.role)
    setSession({ token: result.token, role: result.role })
  }

  const allowed = session && (need === "consulta" || session.role === "alta")
  if (allowed) {
    return (
      <>
        {children({ ...session, exit })}
        <div className={styles.switchPin}>
          <span className={styles.muted}>Has entrado con el PIN {session.role === "alta" ? "de alta" : "de consulta"}.</span>
          <Button variant="ghost" onClick={exit}>
            Cambiar de PIN
          </Button>
        </div>
      </>
    )
  }

  return (
    <div className={styles.page}>
      <BackHome />
      <header className={styles.intro}>
        <h1>{title}</h1>
        <p className={styles.lead}>{lead}</p>
      </header>
      <Card title={need === "alta" ? "PIN de alta" : "PIN"}>
        {session && need === "alta" && <Alert tone="warning">Has entrado con el PIN de consulta. Para esto hace falta el PIN de alta.</Alert>}
        <PinPad length={4} busy={busy} onSubmit={(pin) => void submit(pin)} />
        {error && <Alert tone="error">{error}</Alert>}
      </Card>
    </div>
  )
}

/**
 * Código por correo para autorizaciones.
 * consulta: se recuerda 12 h en el dispositivo. alta: se pide siempre y vive solo en memoria.
 */
export function CodeGate({
  scope,
  title,
  lead,
  onCancel,
  children,
}: {
  scope: ColegioRole
  title: string
  lead: string
  onCancel?: () => void
  children: (session: AuthSession & { exit: () => void }) => ReactNode
}) {
  const [session, setSession] = useState<AuthSession | null>(() => (scope === "consulta" ? authSession() : null))
  const [email, setEmail] = useState(() => authSession()?.email ?? "")
  const [code, setCode] = useState("")
  const [step, setStep] = useState<"email" | "code">("email")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  function exit() {
    if (scope === "consulta") clearAuthSession()
    setSession(null)
    setStep("email")
    setCode("")
  }

  async function requestCode(event?: FormEvent) {
    event?.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    const result = await colegioPost<{ minutes: number }>("code-request", { email, scope })
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setStep("code")
    setCode("")
    setNotice(`Te hemos enviado un código de 6 cifras a ${email.trim().toLowerCase()}. Caduca en ${result.minutes} minutos.`)
  }

  async function verify(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await colegioPost<{ token: string; email: string; canEdit: boolean }>("code-verify", { email, scope, code })
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    const next = { token: result.token, email: result.email, canEdit: result.canEdit }
    if (scope === "consulta") saveAuthSession(next)
    setSession(next)
  }

  if (session) return <>{children({ ...session, exit })}</>

  return (
    <div className={styles.page}>
      {!onCancel && <BackHome />}
      <header className={styles.intro}>
        <h1>{title}</h1>
        <p className={styles.lead}>{lead}</p>
      </header>
      <Card title={step === "email" ? "Tu correo" : "Código"}>
        {step === "email" ? (
          <form className={styles.form} noValidate onSubmit={(event) => void requestCode(event)}>
            <Input
              id="colegio-email"
              label="Correo"
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              hint="Te enviaremos un código de un solo uso."
            />
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit" size="lg" fullWidth loading={busy} disabled={busy || email.trim() === ""}>
              Enviarme el código
            </Button>
          </form>
        ) : (
          <form className={styles.form} noValidate onSubmit={(event) => void verify(event)}>
            {notice && <Alert tone="success">{notice}</Alert>}
            <Input
              id="colegio-code"
              label="Código de 6 cifras"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
            />
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit" size="lg" fullWidth loading={busy} disabled={busy || code.length !== 6}>
              Entrar
            </Button>
            <div className={styles.row}>
              <Button variant="ghost" disabled={busy} onClick={() => void requestCode()}>
                Reenviar código
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => setStep("email")}>
                Cambiar de correo
              </Button>
            </div>
          </form>
        )}
        {onCancel && (
          <Button variant="ghost" fullWidth onClick={onCancel}>
            Cancelar
          </Button>
        )}
      </Card>
    </div>
  )
}

export function BackHome({ to = "/colegio", label = "Volver" }: { to?: string; label?: string }) {
  return (
    <Link to={to} className={styles.muted}>
      ◀ {label}
    </Link>
  )
}
