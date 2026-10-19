// Shared singleton so both route files use one rate limiter and one last-confirmed overlay per instance.
import { createRegistryHandler } from './registry-endpoint.js';
export const registry = createRegistryHandler();
