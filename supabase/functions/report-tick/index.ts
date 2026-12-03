import { purgeColegio } from "../_shared/colegio.ts"
import { handle, json } from "../_shared/http.ts"
import { runScheduledReports } from "../_shared/report.ts"

function authorized(req: Request): boolean {
  const expected = Deno.env.get("REPORT_CRON_SECRET") ?? ""
  const got = req.headers.get("x-report-secret") ?? ""
  if (!expected || expected.length !== got.length) return false
  let diff = 0
  for (let index = 0; index < expected.length; index += 1) diff |= expected.charCodeAt(index) ^ got.charCodeAt(index)
  return diff === 0
}

Deno.serve((req) =>
  handle(req, async () => {
    if (!authorized(req)) return json(401, { ok: false, message: "No autorizado." })
    // Autorizaciones y circulares se guardan 12 meses; después se borran registro y archivo.
    let purged: Record<string, number> = {}
    try {
      purged = await purgeColegio()
    } catch (error) {
      console.error("purge", error instanceof Error ? error.name : "error")
    }
    return json(200, { ok: true, ...(await runScheduledReports()), purged })
  }),
)
