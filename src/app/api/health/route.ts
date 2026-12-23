/**
 * `GET /api/health` — liveness/readiness alias kept for the proxy and the
 * container (PRD §8.9).
 */
export { dynamic, GET } from '@/app/api/v1/health/route'
