import {
  assertConfigured,
  assertNotLocked,
  loadStaff,
  ownPinHash,
  ownPinSlugs,
  pinLength,
  recordAttempt,
  signToken,
  technicians,
  verifySecret,
} from "../_shared/auth.ts"
import { clientIp, handle, json, readJson, text } from "../_shared/http.ts"

/** PIN propio (p. ej. Alejandro): entra directo, sin elegir nombre. */
async function ownPinOwner(pin: string): Promise<string | null> {
  for (const slug of ownPinSlugs()) {
    const hash = ownPinHash(slug)
    if (hash && (await verifySecret(pin, hash))) return slug
  }
  return null
}

Deno.serve((req) =>
  handle(req, async () => {
    const pin = text((await readJson(req)).pin).trim()
    const length = pinLength()
    if (!new RegExp(`^\\d{${length}}$`).test(pin)) {
      return json(400, { ok: false, message: length === 6 ? "El PIN tiene 6 dígitos." : "El PIN tiene 4 dígitos." })
    }

    const hash = await assertConfigured(Deno.env.get("MF_TEAM_PIN_HASH"))
    const ip = clientIp(req)
    await assertNotLocked("pin", ip)

    if (await verifySecret(pin, hash)) {
      await recordAttempt("pin", ip, true)
      return json(200, { ok: true, gate: await signToken("gate"), people: await technicians() })
    }

    const owner = await ownPinOwner(pin)
    const staff = owner ? await loadStaff(owner) : null
    const valid = Boolean(staff?.is_technician && staff.own_only)
    await recordAttempt("pin", ip, valid)
    if (!valid || !staff) return json(401, { ok: false, message: "El PIN no es correcto." })

    return json(200, {
      ok: true,
      token: await signToken("team", staff.slug),
      person: { slug: staff.slug, name: staff.name, ownOnly: true },
      people: [],
    })
  }),
)
