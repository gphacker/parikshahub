# One image for every service, worker, simulator and the runner; compose picks the entrypoint.
FROM node:22-bookworm-slim AS build
RUN npm install -g pnpm@9.15.9
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm -r build

# Edge: nginx serving the built web UI and proxying /api/<service>/ (compose builds it with target: edge).
FROM nginx:1.27-alpine AS edge
COPY --from=build /app/web/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

FROM build AS runtime
ENV NODE_ENV=production
CMD ["node", "--version"]
