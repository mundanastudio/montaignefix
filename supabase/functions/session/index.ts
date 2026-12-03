import { loadStaff, requireToken, technicians } from "../_shared/auth.ts"
import { handle, json, text } from "../_shared/http.ts"

Deno.serve((req) =>
  handle(req, async () => {
    const payload = await requireToken(req, ["team", "admin"])
    const staff = await loadStaff(text(payload.sub))
    const allowed = payload.typ === "team" ? staff?.is_technician : staff?.is_manager
    if (!staff || !allowed) {
      const message = payload.typ === "admin"
        ? "Tu sesión ha caducado, vuelve a introducir la contraseña."
        : "Tu sesión ha caducado, vuelve a introducir el PIN."
      return json(401, { ok: false, message })
    }
    return json(200, {
      ok: true,
      session: { kind: payload.typ, slug: staff.slug, name: staff.name, ownOnly: Boolean(staff.own_only) },
      people: payload.typ === "team" ? (staff.own_only ? [] : await technicians()) : undefined,
    })
  }),
)
