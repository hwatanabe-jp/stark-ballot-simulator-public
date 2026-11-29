import { currentFinalizationRoute } from '@stark-ballot/api-contract/routes';
import type { ApiHandlerArguments, RouteBoundResponse, SessionAdmittedContext } from '../context';
import { respondWithRoute } from '../utils/responseSchema';
import { projectStoredFinalizationResource } from '../utils/finalizationStateProjection';

/**
 * Return the current finalization resource for a session.
 */
export async function getCurrentFinalizationHandler({
  context,
}: ApiHandlerArguments<typeof currentFinalizationRoute, SessionAdmittedContext>): Promise<
  RouteBoundResponse<typeof currentFinalizationRoute>
> {
  const { sessionId, session, store } = context;
  const resource = session.finalization
    ? await projectStoredFinalizationResource(store, sessionId, session.finalization)
    : null;

  return respondWithRoute(
    currentFinalizationRoute,
    { status: 200, content: 'json', body: { data: resource } },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
