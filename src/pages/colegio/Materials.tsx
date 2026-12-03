import { useState, type FormEvent } from "react"
import { useNavigate } from "react-router-dom"
import { Alert } from "../../components/ui/Alert"
import { Button } from "../../components/ui/Button"
import { Card } from "../../components/ui/Card"
import { Input, Textarea } from "../../components/ui/Field"
import { Modal } from "../../components/ui/Modal"
import { colegioPost } from "../../lib/colegioApi"
import { BackHome, PinGate, type PinSession } from "./Gates"
import styles from "./Colegio.module.css"

interface Line {
  key: number
  description: string
  quantity: number
}

let nextKey = 1
const newLine = (): Line => ({ key: nextKey++, description: "", quantity: 1 })

/** /colegio/materiales: PIN 0110 (o 1704). Llega a Fran y aparece en la cesta como LZ-xxxx. */
export function MaterialsPage() {
  return (
    <PinGate need="consulta" title="Añadir material" lead="Introduce el PIN para pedir material.">
      {(session) => <MaterialForm session={session} />}
    </PinGate>
  )
}

function MaterialForm({ session }: { session: PinSession }) {
  const navigate = useNavigate()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [place, setPlace] = useState("")
  const [reason, setReason] = useState("")
  const [lines, setLines] = useState<Line[]>(() => [newLine()])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)

  function update(key: number, change: Partial<Line>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...change } : line)))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const items = lines
      .map((line) => ({ description: line.description.trim(), quantity: line.quantity }))
      .filter((line) => line.description !== "")
    const found: Record<string, string> = {}
    if (!name.trim()) found.name = "Escribe tu nombre."
    if (!email.trim()) found.email = "Escribe tu correo: te avisaremos cuando esté comprado."
    if (items.length === 0) found.items = "Añade al menos un material."
    setErrors(found)
    setError(null)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    const result = await colegioPost<{ code: string }>(
      "material-create",
      { name, email, place, reason, items },
      session.token,
    )
    setBusy(false)
    if (!result.ok) {
      if (result.expired) {
        session.exit()
        return
      }
      setErrors(result.fields ?? {})
      setError(result.message)
      return
    }
    setName("")
    setEmail("")
    setPlace("")
    setReason("")
    setLines([newLine()])
    setDone(result.code)
  }

  return (
    <div className={styles.page}>
      <BackHome />
      <header className={styles.intro}>
        <h1>Añadir material</h1>
        <p className={styles.lead}>Pide lo que haga falta. Gestión lo recibe por correo y te avisamos cuando esté comprado.</p>
      </header>
      <Card>
        <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
          <Input id="mat-name" label="Nombre del solicitante" required maxLength={120} value={name} error={errors.name} onChange={(e) => setName(e.target.value)} />
          <Input
            id="mat-email"
            label="Tu correo"
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            error={errors.email}
            hint="Te avisaremos aquí cuando esté todo comprado."
            onChange={(e) => setEmail(e.target.value)}
          />

          <div className={styles.items}>
            <p className={styles.label}>Material</p>
            {lines.map((line, index) => (
              <div key={line.key} className={styles.item}>
                <input
                  className={styles.control}
                  aria-label={`Material ${index + 1}`}
                  placeholder="Qué hace falta"
                  maxLength={200}
                  value={line.description}
                  onChange={(e) => update(line.key, { description: e.target.value })}
                />
                <div className={styles.qty}>
                  <button type="button" aria-label="Quitar uno" disabled={line.quantity <= 1} onClick={() => update(line.key, { quantity: line.quantity - 1 })}>
                    −
                  </button>
                  <output aria-label="Cantidad">{line.quantity}</output>
                  <button type="button" aria-label="Añadir uno" disabled={line.quantity >= 999} onClick={() => update(line.key, { quantity: line.quantity + 1 })}>
                    +
                  </button>
                </div>
                <Button
                  variant="ghost"
                  aria-label="Quitar este material"
                  disabled={lines.length === 1}
                  onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
                >
                  ✕
                </Button>
              </div>
            ))}
            {errors.items && <p className={styles.error} role="alert">{errors.items}</p>}
            <Button variant="secondary" disabled={lines.length >= 40} onClick={() => setLines((current) => [...current, newLine()])}>
              (+) Añadir otro material
            </Button>
          </div>

          <Input id="mat-place" label="Lugar (opcional)" maxLength={200} value={place} error={errors.place} onChange={(e) => setPlace(e.target.value)} />
          <Textarea id="mat-reason" label="Motivo (opcional)" maxLength={500} rows={3} value={reason} error={errors.reason} onChange={(e) => setReason(e.target.value)} />

          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" size="lg" fullWidth loading={busy} disabled={busy}>
            {busy ? "Enviando…" : "SOLICITAR"}
          </Button>
        </form>
      </Card>
      <Modal
        open={done !== null}
        onClose={() => navigate("/colegio")}
        title="Solicitud enviada"
        actions={
          <Button size="lg" fullWidth onClick={() => navigate("/colegio")}>
            Entendido
          </Button>
        }
      >
        <p>Tu solicitud {done} ha llegado a Gestión. Te escribiremos cuando esté todo comprado.</p>
      </Modal>
    </div>
  )
}
