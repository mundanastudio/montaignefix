import { useEffect, useState, type FormEvent } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Alert } from "../../components/ui/Alert"
import { Button } from "../../components/ui/Button"
import { Card } from "../../components/ui/Card"
import { Input, Textarea } from "../../components/ui/Field"
import { Modal } from "../../components/ui/Modal"
import { Spinner } from "../../components/ui/Spinner"
import { COLEGIO_FILE_ACCEPT, COLEGIO_FILE_MAX_BYTES } from "../../../supabase/functions/_shared/colegioAccess"
import { colegioPost, colegioUpload, openSignedFile, prepareFile } from "../../lib/colegioApi"
import { BackHome, PinGate, type PinSession } from "./Gates"
import styles from "./Colegio.module.css"

interface Circular {
  id: string
  body: string
  place: string
  eventAt: string
  eventLabel: string
  fileName: string
  status: "activa" | "anulada"
  version: number
  createdAt: string
  updatedAt: string
}

const LEAD = "Avisos al equipo de limpieza: lugar, fecha y hora, texto y archivo."

/** /colegio/circulares: 1704 crea y consulta; 0110 (limpieza) solo consulta. */
export function CircularsHome() {
  const navigate = useNavigate()
  return (
    <PinGate need="consulta" title="Circulares" lead={LEAD}>
      {(session) => (
        <div className={styles.page}>
          <BackHome />
          <header className={styles.intro}>
            <h1>Circulares</h1>
            <p className={styles.lead}>{LEAD}</p>
          </header>
          <Card>
            <div className={styles.menu}>
              {session.role === "alta" && (
                <Button size="lg" fullWidth onClick={() => navigate("/colegio/circulares/crear")}>
                  Crear circular
                </Button>
              )}
              <Button size="lg" fullWidth variant="secondary" onClick={() => navigate("/colegio/circulares/consultar")}>
                Consultar circulares
              </Button>
            </div>
            {session.role !== "alta" && (
              <>
                <p className={styles.muted}>Con este PIN puedes consultar. Para crear circulares, entra con el PIN de alta.</p>
                <Button variant="ghost" fullWidth onClick={session.exit}>
                  Entrar con el PIN de alta
                </Button>
              </>
            )}
          </Card>
        </div>
      )}
    </PinGate>
  )
}

function toLocalInput(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function CircularCreatePage() {
  return (
    <PinGate need="alta" title="Crear circular" lead="Solo con el PIN de alta (recepción y gestión).">
      {(session) => <CircularForm session={session} />}
    </PinGate>
  )
}

function CircularForm({ session }: { session: PinSession }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const editId = params.get("id")
  const [loading, setLoading] = useState(Boolean(editId))
  const [current, setCurrent] = useState<Circular | null>(null)
  const [place, setPlace] = useState("")
  const [eventAt, setEventAt] = useState("")
  const [body, setBody] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    if (!editId) return
    let active = true
    void colegioPost<{ circulars: Circular[] }>("circular-list", {}, session.token).then((result) => {
      if (!active) return
      setLoading(false)
      if (!result.ok) {
        if (result.expired) session.exit()
        else setError(result.message)
        return
      }
      const found = result.circulars.find((item) => item.id === editId) ?? null
      if (!found) {
        setError("No encontramos esa circular.")
        return
      }
      setCurrent(found)
      setPlace(found.place)
      setBody(found.body)
      setEventAt(toLocalInput(found.eventAt))
    })
    return () => {
      active = false
    }
  }, [editId, session])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const found: Record<string, string> = {}
    if (!place.trim()) found.place = "Indica el lugar."
    if (!eventAt) found.eventAt = "Indica la fecha y la hora."
    if (!body.trim()) found.body = "Escribe el texto de la circular."
    if (!editId && !file) found.file = "Adjunta la foto o el archivo."
    if (file && file.size > COLEGIO_FILE_MAX_BYTES && !file.type.startsWith("image/")) found.file = "El archivo no puede pasar de 10 MB."
    setErrors(found)
    setError(null)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      const form = new FormData()
      if (editId) form.set("id", editId)
      form.set("place", place.trim())
      form.set("body", body.trim())
      form.set("eventAt", new Date(eventAt).toISOString())
      if (file) {
        const prepared = await prepareFile(file)
        form.set("file", prepared.blob, prepared.name)
      }
      const result = await colegioUpload<{ sent: number; failed: number }>("circular-save", form, session.token)
      if (!result.ok) {
        if (result.expired) {
          session.exit()
          return
        }
        setErrors(result.fields ?? {})
        setError(result.message)
        return
      }
      setDone(
        result.failed > 0
          ? `Guardada. Se ha enviado a ${result.sent} persona(s); ${result.failed} correo(s) no han salido.`
          : `Guardada y enviada a ${result.sent} persona(s).`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se ha podido preparar el archivo.")
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <p className={styles.page}>
        <Spinner label="Cargando" /> Cargando…
      </p>
    )
  }

  return (
    <div className={styles.page}>
      <BackHome to="/colegio/circulares" />
      <header className={styles.intro}>
        <h1>{editId ? "Corregir circular" : "Crear circular"}</h1>
        <p className={styles.lead}>
          {editId
            ? "Al guardar, se envía de nuevo a todo el equipo como CORRECCIÓN."
            : "Al guardar, se envía por correo a todo el equipo de limpieza con el archivo adjunto."}
        </p>
      </header>
      {current?.status === "anulada" && <Alert tone="warning">Esta circular está anulada. Crea una nueva.</Alert>}
      <Card>
        <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
          <Input id="circ-place" label="Lugar" required maxLength={200} value={place} error={errors.place} placeholder="Salón de actos, gimnasio…" onChange={(e) => setPlace(e.target.value)} />
          <Input id="circ-when" label="Fecha y hora" type="datetime-local" required value={eventAt} error={errors.eventAt} onChange={(e) => setEventAt(e.target.value)} />
          <Textarea id="circ-body" label="Texto" required maxLength={4000} rows={6} value={body} error={errors.body} onChange={(e) => setBody(e.target.value)} />
          <div className={styles.stack}>
            <label className={styles.label} htmlFor="circ-file">
              Foto o archivo {editId ? <span className={styles.optional}>(solo si quieres cambiarlo: ahora es «{current?.fileName}»)</span> : null}
            </label>
            <input id="circ-file" className={styles.file} type="file" accept={COLEGIO_FILE_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <p className={styles.muted}>Foto, PDF o Word. Máximo 10 MB.</p>
            {errors.file && <p className={styles.error} role="alert">{errors.file}</p>}
          </div>
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" size="lg" fullWidth loading={busy} disabled={busy || current?.status === "anulada"}>
            {busy ? "Enviando…" : editId ? "Guardar y reenviar corrección" : "Crear y enviar circular"}
          </Button>
        </form>
      </Card>
      <Modal
        open={done !== null}
        onClose={() => navigate("/colegio/circulares/consultar")}
        title={editId ? "Corrección enviada" : "Circular enviada"}
        actions={
          <Button size="lg" fullWidth onClick={() => navigate("/colegio/circulares/consultar")}>
            Ver circulares
          </Button>
        }
      >
        <p>{done}</p>
      </Modal>
    </div>
  )
}

export function CircularListPage() {
  return (
    <PinGate need="consulta" title="Consultar circulares" lead="Introduce el PIN para ver las circulares.">
      {(session) => <CircularList session={session} />}
    </PinGate>
  )
}

function CircularList({ session }: { session: PinSession }) {
  const navigate = useNavigate()
  const [items, setItems] = useState<Circular[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cancel, setCancel] = useState<Circular | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const result = await colegioPost<{ circulars: Circular[] }>("circular-list", {}, session.token)
    if (!result.ok) {
      if (result.expired) session.exit()
      else setError(result.message)
      setItems([])
      return
    }
    setItems(result.circulars)
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.token])

  async function confirmCancel() {
    if (!cancel) return
    setBusy(true)
    const result = await colegioPost<{ sent: number; failed: number }>("circular-cancel", { id: cancel.id }, session.token)
    setBusy(false)
    setCancel(null)
    if (!result.ok) {
      if (result.expired) session.exit()
      else setError(result.message)
      return
    }
    setNotice(`Circular anulada. Aviso enviado a ${result.sent} persona(s).`)
    await load()
  }

  return (
    <div className={styles.page}>
      <BackHome to="/colegio/circulares" />
      <header className={styles.intro}>
        <h1>Circulares</h1>
        <p className={styles.lead}>Las más recientes primero. Se guardan 12 meses.</p>
      </header>
      {error && <Alert tone="error">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {items === null && (
        <p className={styles.muted}>
          <Spinner label="Cargando" /> Cargando…
        </p>
      )}
      {items?.length === 0 && <Alert>No hay circulares.</Alert>}
      <div className={styles.cards}>
        {items?.map((item) => (
          <article key={item.id} className={styles.card}>
            <div className={styles.row}>
              {item.status === "anulada" ? <span className={`${styles.chip} ${styles.chipVoid}`}>Anulada</span> : <span className={styles.chip}>Activa</span>}
              {item.version > 1 && item.status !== "anulada" && <span className={styles.chip}>Corregida</span>}
            </div>
            <p className={styles.cardTitle}>{item.place}</p>
            <p className={styles.big}>{item.eventLabel}</p>
            <p className={styles.pre}>{item.body}</p>
            <div className={styles.row}>
              <Button
                variant="secondary"
                onClick={() =>
                  void openSignedFile(() => colegioPost<{ url: string }>("circular-file", { id: item.id }, session.token)).then((message) => {
                    if (message) setError(message)
                  })
                }
              >
                Ver archivo
              </Button>
              {session.role === "alta" && item.status !== "anulada" && (
                <>
                  <Button variant="secondary" onClick={() => navigate(`/colegio/circulares/crear?id=${item.id}`)}>
                    Corregir
                  </Button>
                  <Button variant="danger" onClick={() => setCancel(item)}>
                    Anular
                  </Button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      <Modal
        open={cancel !== null}
        onClose={() => setCancel(null)}
        title="Anular circular"
        actions={
          <>
            <Button variant="danger" size="lg" fullWidth loading={busy} disabled={busy} onClick={() => void confirmCancel()}>
              Anular y avisar
            </Button>
            <Button variant="ghost" fullWidth disabled={busy} onClick={() => setCancel(null)}>
              Cancelar
            </Button>
          </>
        }
      >
        <p>Se enviará un correo a todo el equipo avisando de que la circular de «{cancel?.place}» queda ANULADA.</p>
      </Modal>
    </div>
  )
}
