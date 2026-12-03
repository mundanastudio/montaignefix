import { loadStaff, requireToken, signToken, technicians } from "../_shared/auth.ts"
import { handle, json, readJson, text } from "../_shared/http.ts"

Deno.serve((req) =>
  handle(req, async () => {
    const payload = await requireToken(req, ["gate", "team"])
    // Solo con el PIN compartido se puede elegir o cambiar de persona.
    if (payload.cred !== "pin") return json(403, { ok: false, message: "Con tu PIN no se puede cambiar de persona." })
    const slug = text((await readJson(req)).slug)
    const staff = await loadStaff(slug)
    if (!staff?.is_technician || staff.is_combo || staff.own_only) {
      return json(400, { ok: false, message: "Esa persona no está en el equipo." })
    }
    return json(200, {
      ok: true,
      token: await signToken("team", staff.slug),
      person: { slug: staff.slug, name: staff.name },
      people: await technicians(),
    })
  }),
)
