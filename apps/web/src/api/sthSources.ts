import { API_ROUTES } from '@stark-ballot/api-contract/routes';
import { SthQuerySchema } from '@stark-ballot/api-contract/schemas/bulletin';

const SESSION_STH_SOURCE_TEMPLATE = `/api${API_ROUTES.sessionBulletinSth.path}`;

type BrowserPublicEnvReader = (key: 'VITE_STH_SOURCES') => string | undefined;

export function resolveConfiguredSthSources(readEnv: BrowserPublicEnvReader): string[] {
  const configuredSources = readEnv('VITE_STH_SOURCES');
  if (!configuredSources) {
    return [];
  }

  return configuredSources
    .split(',')
    .map((source) => source.trim())
    .filter(Boolean);
}

export function usesOnlySessionSthSources(sources: readonly string[]): boolean {
  return (
    sources.length > 0 &&
    sources.every((source) => {
      if (source === SESSION_STH_SOURCE_TEMPLATE) return true;
      if (!source.startsWith(`${SESSION_STH_SOURCE_TEMPLATE}?`) || source.includes('#')) return false;
      const query = new URLSearchParams(source.slice(SESSION_STH_SOURCE_TEMPLATE.length + 1));
      return query.size === 1 && SthQuerySchema.safeParse(Object.fromEntries(query)).success;
    })
  );
}
