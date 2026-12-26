FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY apps/web/ apps/web/
COPY apps/server/src/ apps/server/src/
COPY packages/ packages/
COPY tsconfig.json ./
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production
RUN pnpm install --prod --frozen-lockfile
COPY --chown=node:node apps/server/ apps/server/
COPY --chown=node:node packages/ packages/
COPY --chown=node:node db/ db/
COPY --from=build --chown=node:node /app/apps/web/dist/ apps/web/dist/
USER node
CMD ["node", "apps/server/src/main.ts"]
