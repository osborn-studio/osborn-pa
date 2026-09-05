const SUPPORTED_OAUTH_PROVIDERS = new Set(['google', 'github', 'apple']);

export function configuredOAuthProviders(value) {
  if (!value) return [];

  const providers = [];
  for (const item of value.split(',')) {
    const provider = item.trim().toLowerCase();
    if (SUPPORTED_OAUTH_PROVIDERS.has(provider) && !providers.includes(provider)) {
      providers.push(provider);
    }
  }
  return providers;
}

export function isConfiguredOAuthProvider(provider, value) {
  return configuredOAuthProviders(value).includes(provider);
}
