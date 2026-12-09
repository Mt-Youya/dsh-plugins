/**
 * `GET /api/dsh-sessions-insight/retrospective` route handler.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective-route
 */

import { parseRetrospectiveQuery } from "../../protocol/retrospective.ts"
import { buildRetrospective } from "../views/retrospective.ts"
import { route } from "./route-utils.ts"
import type { RouteDeps } from "./routes.ts"
import type { RouteHandler } from "./server.ts"
import { guardRequest, writeFail, writeOk } from "./server.ts"

/**
 * Handle `GET /retrospective?days=&source=&workdir=&tzOffset=`.
 */
export function handleRetrospective(deps: RouteDeps): RouteHandler {
  return route(async (req, res, url) => {
    if (!guardRequest(req, res, ["GET", "HEAD"])) return
    const query = parseRetrospectiveQuery(url.searchParams)
    if (query === undefined) {
      writeFail(res, "bad-request", "invalid-retrospective-query")
      return
    }
    const value = await buildRetrospective(
      {
        sources: deps.sources,
        ...(deps.metadata === undefined ? {} : { metadata: deps.metadata }),
        ...(deps.retrospectiveDeadlineMs === undefined ? {} : { deadlineMs: deps.retrospectiveDeadlineMs }),
      },
      query,
    )
    writeOk(res, value)
  })
}
