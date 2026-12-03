import { useEffect, useState } from "react"
import { useNavigate, useOutletContext } from "react-router-dom"
import { Alert } from "../../components/ui/Alert"
import { Spinner } from "../../components/ui/Spinner"
import { RequestForm, type AssignOption, type GestionSubmitResult } from "../RequestForm"
import type { AdminContextValue } from "./AdminShell"

/** /gestion/nuevo: el gestor abre un parte y puede asignarlo ya. */
export function NewTicket() {
  const { person, call, upload } = useOutletContext<AdminContextValue>()
  const navigate = useNavigate()
  const [technicians, setTechnicians] = useState<AssignOption[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void call<{ technicians: AssignOption[] }>("admin-tickets", { tab: "abiertas" }).then((result) => {
      if (!active) return
      if (!result.ok) {
        if (!result.expired) setError(result.message)
        setTechnicians([])
        return
      }
      setTechnicians(result.technicians ?? [])
    })
    return () => {
      active = false
    }
  }, [call])

  async function submit(
    fields: { description: string; location: string; notes: string },
    photos: Blob[],
    staffId: string,
  ): Promise<GestionSubmitResult> {
    const body = new FormData()
    body.set("description", fields.description.trim())
    body.set("location", fields.location.trim())
    body.set("notes", fields.notes.trim())
    if (staffId) body.set("staffId", staffId)
    photos.forEach((photo, index) => body.append("photo", photo, `foto-${index + 1}.jpg`))
    const result = await upload<{ code: string; assignError?: string | null }>("admin-create-ticket", body)
    if (!result.ok) return { ok: false, message: result.message }
    return { ok: true, code: result.code, assignError: result.assignError }
  }

  if (technicians === null) {
    return (
      <p>
        <Spinner label="Cargando" /> Cargando…
      </p>
    )
  }

  return (
    <>
      {error && <Alert tone="error">{error}</Alert>}
      <RequestForm
        gestion={{
          requester: person.name,
          technicians,
          submit,
          onDone: (code, assignError) => {
            const params = new URLSearchParams()
            if (assignError) params.set("aviso", assignError)
            navigate(code ? { pathname: `/gestion/${code}`, search: params.toString() } : "/gestion")
          },
        }}
      />
    </>
  )
}
