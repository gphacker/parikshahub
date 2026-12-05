# One image for every service, worker, simulator and the runner; compose picks the entrypoint.
FROM node:22-bookworm-slim AS build
RUN npm install -g pnpm@9.15.9
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm -r build

FROM build AS runtime
ENV NODE_ENV=production
CMD ["node", "--version"]
