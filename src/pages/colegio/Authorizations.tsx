import { useEffect, useState, type FormEvent } from "react"
import { useNavigate } from "react-router-dom"
import { Alert } from "../../components/ui/Alert"
import { Button } from "../../components/ui/Button"
import { Card } from "../../components/ui/Card"
import { Input } from "../../components/ui/Field"
import { Modal } from "../../components/ui/Modal"
import { Spinner } from "../../components/ui/Spinner"
import { COLEGIO_FILE_ACCEPT, COLEGIO_FILE_MAX_BYTES } from "../../../supabase/functions/_shared/colegioAccess"
import { colegioPost, colegioUpload, formatDate, openSignedFile, prepareFile, todayMadrid, type AuthSession } from "../../lib/colegioApi"
import { formatWhen } from "../../domain/labels"
import { BackHome, CodeGate } from "./Gates"
import styles from "./Colegio.module.css"

export interface Authorization {
  id: string
  studentName: string
  exitDate: string | null
  exitTime: string | null
  course: string | null
  group: string | null
  fileName: string
  fileType: string
  createdAt: string
  createdBy: string
  updatedAt: string | null
  updatedBy: string | null
}

type Session = AuthSession & { exit: () => void }

/** /colegio/nueva: solo recepción y Fran. Código por correo cada vez que se entra. */
export function AuthorizationNewPage() {
  const navigate = useNavigate()
  return (
    <CodeGate scope="alta" title="Añadir autorización" lead="Para dar de alta una autorización te enviaremos un código a tu correo. Se pide cada vez.">
      {(session) => (
        <div className={styles.page}>
          <BackHome />
          <header className={styles.intro}>
            <h1>Añadir autorización</h1>
            <p className={styles.lead}>Nombre del alumno, fecha de salida y la foto o el archivo de la autorización son obligatorios.</p>
          </header>
          <AuthorizationForm session={session} onSaved={() => navigate("/colegio")} />
        </div>
      )}
    </CodeGate>
  )
}

function AuthorizationForm({
  session,
  initial,
  onSaved,
  onCancel,
}: {
  session: Session
  initial?: Authorization
  onSaved: () => void
  onCancel?: () => void
}) {
  const [studentName, setStudentName] = useState(initial?.studentName ?? "")
  const [noDate, setNoDate] = useState(initial ? initial.exitDate === null : false)
  const [exitDate, setExitDate] = useState(initial ? (initial.exitDate ?? "") : todayMadrid())
  const [exitTime, setExitTime] = useState(initial?.exitTime ?? "")
  const [course, setCourse] = useState(initial?.course ?? "")
  const [group, setGroup] = useState(initial?.group ?? "")
  const [file, setFile] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [duplicate, setDuplicate] = useState<string | null>(null)

  async function submit(event?: FormEvent, replace = false) {
    event?.preventDefault()
    setDuplicate(null)
    const found: Record<string, string> = {}
    if (studentName.trim().length < 3) found.studentName = "Escribe el nombre completo del alumno."
    if (!noDate && !exitDate) found.exitDate = "Indica la fecha de salida o marca «Sin fecha definida»."
    if (!initial && !file) found.file = "Adjunta la foto o el archivo."
    if (file && file.size > COLEGIO_FILE_MAX_BYTES && !file.type.startsWith("image/")) found.file = "El archivo no puede pasar de 10 MB."
    setErrors(found)
    setError(null)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      const form = new FormData()
      if (initial) form.set("id", initial.id)
      form.set("studentName", studentName.trim())
      form.set("exitDate", noDate ? "" : exitDate)
      if (noDate) form.set("noDate", "1")
      form.set("exitTime", exitTime)
      form.set("course", course.trim())
      form.set("group", group.trim())
      if (replace) form.set("replace", "1")
      if (file) {
        const prepared = await prepareFile(file)
        form.set("file", prepared.blob, prepared.name)
      }
      const result = await colegioUpload<{ id: string }>("auth-save", form, session.token)
      if (!result.ok) {
        if (result.expired) {
          session.exit()
          return
        }
        if (result.data?.duplicate === true) {
          setDuplicate(result.message)
          return
        }
        setErrors(result.fields ?? {})
        setError(result.message)
        return
      }
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se ha podido preparar el archivo.")
    } finally {
      setBusy(false)
    }
  }

  function again() {
    setDone(false)
    setStudentName("")
    setNoDate(false)
    setExitTime("")
    setCourse("")
    setGroup("")
    setFile(null)
  }

  return (
    <Card>
      <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
        <Input id="aut-name" label="Nombre completo del alumno" required maxLength={160} value={studentName} error={errors.studentName} onChange={(e) => setStudentName(e.target.value)} />
        <div className={styles.row}>
          <Input
            id="aut-date"
            label="Fecha de salida"
            type="date"
            required={!noDate}
            disabled={noDate}
            value={noDate ? "" : exitDate}
            error={errors.exitDate}
            onChange={(e) => setExitDate(e.target.value)}
          />
          <Input id="aut-time" label="Hora de salida (opcional)" type="time" value={exitTime} error={errors.exitTime} onChange={(e) => setExitTime(e.target.value)} />
        </div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={noDate}
            onChange={(e) => {
              setNoDate(e.target.checked)
              setErrors((prev) => {
                if (!prev.exitDate) return prev
                const next = { ...prev }
                delete next.exitDate
                return next
              })
            }}
          />
          <span>SIN FECHA DEFINIDA</span>
          <span className={styles.muted}>(sale todos los días o durante un periodo)</span>
        </label>
        <div className={styles.row}>
          <Input id="aut-course" label="Curso (opcional)" maxLength={60} value={course} error={errors.course} placeholder="3º Primaria" onChange={(e) => setCourse(e.target.value)} />
          <Input id="aut-group" label="Clase (opcional)" maxLength={60} value={group} error={errors.group} placeholder="B" onChange={(e) => setGroup(e.target.value)} />
        </div>
        <div className={styles.stack}>
          <label className={styles.label} htmlFor="aut-file">
            Foto o archivo de la autorización{" "}
            {initial ? <span className={styles.optional}>(solo si quieres cambiarlo: ahora es «{initial.fileName}»)</span> : null}
          </label>
          <input id="aut-file" className={styles.file} type="file" accept={COLEGIO_FILE_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <p className={styles.muted}>Foto, PDF o Word. Máximo 10 MB. En la foto deben leerse el nombre y el DNI de quien recoge.</p>
          {errors.file && <p className={styles.error} role="alert">{errors.file}</p>}
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        <Button type="submit" size="lg" fullWidth loading={busy} disabled={busy}>
          {busy ? "Guardando…" : initial ? "Guardar cambios" : "Guardar autorización"}
        </Button>
        {onCancel && (
          <Button variant="ghost" fullWidth disabled={busy} onClick={onCancel}>
            Cancelar
          </Button>
        )}
      </form>
      <Modal
        open={duplicate !== null}
        onClose={() => setDuplicate(null)}
        title="Ya hay una autorización de este alumno"
        actions={
          <>
            <Button variant="danger" size="lg" fullWidth loading={busy} disabled={busy} onClick={() => void submit(undefined, true)}>
              Borrar la anterior y guardar esta
            </Button>
            <Button variant="ghost" fullWidth disabled={busy} onClick={() => setDuplicate(null)}>
              Cancelar
            </Button>
          </>
        }
      >
        <p>{duplicate}</p>
        <p>Úsalo cuando cambie la persona que recoge al alumno o se renueve la autorización.</p>
      </Modal>
      <Modal
        open={done}
        onClose={onSaved}
        title={initial ? "Autorización actualizada" : "Autorización guardada"}
        actions={
          initial ? (
            <Button size="lg" fullWidth onClick={onSaved}>
              Volver al listado
            </Button>
          ) : (
            <>
              <Button size="lg" fullWidth onClick={again}>
                Añadir otra
              </Button>
              <Button variant="ghost" fullWidth onClick={onSaved}>
                Terminar
              </Button>
            </>
          )
        }
      >
        <p>Se guarda 12 meses. Las personas autorizadas ya pueden verla.</p>
      </Modal>
    </Card>
  )
}

/** /colegio/autorizaciones: código por correo, se recuerda 12 h. */
export function AuthorizationListPage() {
  return (
    <CodeGate scope="consulta" title="Autorizaciones de salida" lead="Te enviaremos un código a tu correo. Vale 12 horas en este dispositivo.">
      {(session) => <AuthorizationList session={session} />}
    </CodeGate>
  )
}

function AuthorizationList({ session }: { session: Session }) {
  const [query, setQuery] = useState("")
  const [items, setItems] = useState<Authorization[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Authorization | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      setItems(null)
      void colegioPost<{ authorizations: Authorization[] }>("auth-list", { q: query }, session.token).then((result) => {
        if (!active) return
        if (!result.ok) {
          if (result.expired) session.exit()
          else setError(result.message)
          setItems([])
          return
        }
        setError(null)
        setItems(result.authorizations)
      })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [query, session, reload])

  if (editing) {
    return (
      <CodeGate
        scope="alta"
        title="Editar autorización"
        lead="Para editar te enviaremos un código nuevo a tu correo."
        onCancel={() => setEditing(null)}
      >
        {(alta) => (
          <div className={styles.page}>
            <header className={styles.intro}>
              <h1>Editar autorización</h1>
              <p className={styles.lead}>{editing.studentName}</p>
            </header>
            <AuthorizationForm
              session={alta}
              initial={editing}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null)
                setReload((n) => n + 1)
              }}
            />
          </div>
        )}
      </CodeGate>
    )
  }

  return (
    <div className={styles.page}>
      <BackHome />
      <header className={styles.between}>
        <div className={styles.intro}>
          <h1>Autorizaciones de salida</h1>
          <p className={styles.muted}>Entraste como {session.email}</p>
        </div>
        <Button variant="ghost" onClick={session.exit}>
          Salir
        </Button>
      </header>
      <input
        className={styles.control}
        type="search"
        placeholder="Buscar por nombre, curso o clase"
        aria-label="Buscar por nombre, curso o clase"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && <Alert tone="error">{error}</Alert>}
      {items === null && (
        <p className={styles.muted}>
          <Spinner label="Cargando" /> Cargando…
        </p>
      )}
      {items?.length === 0 && <Alert>{query.trim() ? "No hay autorizaciones con esos datos." : "Todavía no hay autorizaciones."}</Alert>}
      <div className={styles.cards}>
        {items?.map((item) => (
          <article key={item.id} className={styles.card}>
            <div className={styles.row}>
              {[item.course, item.group].filter(Boolean).length > 0 && <span className={styles.chip}>{[item.course, item.group].filter(Boolean).join(" · ")}</span>}
            </div>
            <p className={styles.cardTitle}>{item.studentName}</p>
            <p className={styles.big}>
              Salida: {item.exitDate ? formatDate(item.exitDate) : "sin fecha definida"}
              {item.exitTime ? ` a las ${item.exitTime}` : ""}
            </p>
            <p className={styles.muted}>
              Subida {formatWhen(item.createdAt)}
              {item.updatedAt ? ` · editada ${formatWhen(item.updatedAt)}` : ""}
            </p>
            <div className={styles.row}>
              <Button
                variant="secondary"
                onClick={() =>
                  void openSignedFile(() => colegioPost<{ url: string }>("auth-file", { id: item.id }, session.token)).then((message) => {
                    if (message) setError(message)
                  })
                }
              >
                Ver autorización
              </Button>
              {session.canEdit && (
                <Button variant="ghost" onClick={() => setEditing(item)}>
                  Editar
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
