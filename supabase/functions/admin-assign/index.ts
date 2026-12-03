import { optionalUuid, rpc, serveAdmin, uuid } from "../_shared/admin.ts"
import { notifyAssigned } from "../_shared/email.ts"

serveAdmin(async (staff, body) => {
  const ticketId = uuid(body.ticketId)
  const staffId = optionalUuid(body.staffId)
  const result = await rpc("admin_assign", { p_actor: staff.id, p_ticket: ticketId, p_staff: staffId })
  const changed = result.assignedChanged === true
  delete result.assignedChanged
  if (staffId && changed) await notifyAssigned(ticketId, staffId, staff.name)
  return result
})
