/**
 * Options for the server's `Bun.serve` that depend on the environment (#890).
 */

import { environmentConfig, type Environment } from './features';

/**
 * Whether `Bun.serve` runs in development mode, which serves Bun's detailed
 * error pages. True only when Hola itself runs in development
 * (`NODE_ENV=development`, see `detectEnvironment`); false in production,
 * which is also the default when NODE_ENV is unset.
 */
export function bunServeDevelopment(environment: Environment = environmentConfig.environment): boolean {
  return environment === 'development';
}
