# Production image (spec §10).
#
# Three stages: dependency install, build, then a minimal runtime that carries
# the standalone Next.js server, the Prisma CLI (so a deployment can run
# migrations) and nothing else. The runtime user is non-root and owns exactly the
# two directories it writes: the standalone app and the Prisma cache.

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ── dependencies ─────────────────────────────────────────────────────────────
FROM base AS deps
COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile=false --prod=false

# ── build ────────────────────────────────────────────────────────────────────
FROM deps AS build
COPY prisma ./prisma
# The generated client is required for `next build` to typecheck the repository.
RUN pnpm exec prisma generate
COPY tsconfig.json next.config.mjs ./
COPY src ./src
COPY public ./public
RUN pnpm build

# ── runtime ──────────────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=3090
ENV HOSTNAME=0.0.0.0

# Only the standalone server, its static assets and the migration tooling.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/node_modules/.pnpm ./node_modules/.pnpm
COPY --from=build /app/node_modules/prisma ./node_modules/prisma
COPY --from=build /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=build /app/node_modules/.bin/prisma ./node_modules/.bin/prisma
COPY --from=build /app/node_modules/.bin/next ./node_modules/.bin/next 2>/dev/null || true
COPY package.json ./

# A fixed uid keeps file ownership predictable when a volume is mounted.
RUN addgroup -g 1001 -S nodejs && adduser -u 1001 -S nextjs -G nodejs \
  && mkdir -p /app/.cache && chown -R nextjs:nodejs /app
USER nextjs

EXPOSE 3090
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3090/api/health > /dev/null || exit 1

# `db:migrate` is a separate one-shot step in docker-compose; the server itself
# never mutates the schema at boot.
CMD ["node", "server.js"]
