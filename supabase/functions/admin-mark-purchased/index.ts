import { rpc, serveAdmin, uuid } from "../_shared/admin.ts"
import { notifyMaterialDone } from "../_shared/email.ts"
import { HttpError } from "../_shared/http.ts"

serveAdmin(async (staff, body) => {
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    throw new HttpError(400, { ok: false, message: "Selecciona al menos un artículo." })
  }
  const result = await rpc("admin_mark_purchased", {
    p_actor: staff.id,
    p_ids: body.ids.map((id) => uuid(id, "Hay un artículo que no es válido.")),
  })
  // Solicitudes del colegio (LZ) que han quedado completas: aviso al solicitante, una sola vez.
  const completed = Array.isArray(result.completedRequests) ? result.completedRequests : []
  delete result.completedRequests
  for (const requestId of completed) await notifyMaterialDone(String(requestId))
  return { ...result, notified: completed.length }
})
