// Gestión abre un parte desde /gestion/nuevo. Solicitante = el gestor. Sin tope,
// sin correo de "recibido" ni aviso de parte nuevo. Si lo asigna, avisa al técnico con aviso.
import { requirePerson } from "../_shared/auth.ts"
import { optionalUuid, rpc } from "../_shared/admin.ts"
import { notifyAssigned } from "../_shared/email.ts"
import { HttpError, db, handle, json } from "../_shared/http.ts"
import { filesFromForm, MAX_FORM_PHOTOS, removeStorage, uploadTicketPhotos } from "../_shared/photos.ts"

const LIMITS = { description: 2000, location: 200, notes: 2000 }

function chars(value: string): number {
  return [...value].length
}

Deno.serve((req) =>
  handle(req, async () => {
    const staff = await requirePerson(req, "admin", "is_manager")

    let form: FormData
    try {
      form = await req.formData()
    } catch {
      throw new HttpError(400, { ok: false, message: "No se ha podido leer el formulario. Inténtalo de nuevo." })
    }
    const field = (key: string) => {
      const value = form.get(key)
      return typeof value === "string" ? value.trim() : ""
    }

    const description = field("description")
    const location = field("location")
    const notes = field("notes")
    const assignee = optionalUuid(field("staffId"))

    const fields: Record<string, string> = {}
    if (!description) fields.description = "Cuéntanos qué hay que reparar."
    else if (chars(description) > LIMITS.description) fields.description = `El texto no puede pasar de ${LIMITS.description} caracteres.`
    if (!location) fields.location = "Indica dónde está: aula, planta, patio, auditorio, baños…"
    else if (chars(location) > LIMITS.location) fields.location = `El lugar no puede pasar de ${LIMITS.location} caracteres.`
    if (chars(notes) > LIMITS.notes) fields.notes = `Las observaciones no pueden pasar de ${LIMITS.notes} caracteres.`
    if (Object.keys(fields).length > 0) {
      return json(400, { ok: false, message: Object.values(fields)[0], fields })
    }

    const { data: me, error: meError } = await db()
      .from("staff")
      .select("name, full_name, email")
      .eq("id", staff.id)
      .maybeSingle()
    const email = typeof me?.email === "string" ? me.email.trim().toLowerCase() : ""
    if (meError || !email) {
      throw new HttpError(400, { ok: false, message: "Tu usuario de gestión no tiene email. Pide que lo configuren." })
    }
    const name = (typeof me?.full_name === "string" && me.full_name.trim()) || staff.name

    const images = await filesFromForm(form, MAX_FORM_PHOTOS)
    const id = crypto.randomUUID()
    const photoPaths = images.length > 0 ? await uploadTicketPhotos(id, images) : []

    const { error: insertError } = await db().from("tickets").insert({
      id,
      requester_name: name,
      requester_email: email,
      description,
      location,
      requester_notes: notes || null,
    })
    if (insertError) {
      console.error("insert", insertError.code)
      await removeStorage(photoPaths)
      throw new HttpError(500, { ok: false, message: "No se ha podido crear el parte. Inténtalo de nuevo." })
    }

    if (photoPaths.length > 0) {
      const { error: photosError } = await db().rpc("insert_requester_photos", { p_ticket: id, p_paths: photoPaths })
      if (photosError) {
        console.error("fotos", photosError.code)
        await db().from("tickets").delete().eq("id", id)
        await removeStorage(photoPaths)
        throw new HttpError(500, { ok: false, message: "No se ha podido crear el parte. Inténtalo de nuevo." })
      }
    }

    let assignError: string | null = null
    if (assignee) {
      try {
        await rpc("admin_assign", { p_actor: staff.id, p_ticket: id, p_staff: assignee })
        await notifyAssigned(id, assignee, staff.name)
      } catch (error) {
        assignError = error instanceof HttpError && typeof error.body.message === "string"
          ? error.body.message
          : "No se ha podido asignar."
      }
    }

    const { data: created } = await db().from("tickets").select("code").eq("id", id).maybeSingle()
    return json(200, {
      ok: true,
      code: typeof created?.code === "string" ? created.code : "",
      assignError,
    })
  }),
)
