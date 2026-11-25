FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY apps/web/ apps/web/
COPY packages/ packages/
COPY tsconfig.json ./
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production
RUN pnpm install --prod --frozen-lockfile
COPY --chown=node:node apps/server/ apps/server/
COPY --chown=node:node packages/ packages/
COPY --chown=node:node db/ db/
COPY --chown=node:node tools/ tools/
COPY --from=build --chown=node:node /app/apps/web/dist/ apps/web/dist/
USER node
CMD ["node", "apps/server/src/main.ts"]
