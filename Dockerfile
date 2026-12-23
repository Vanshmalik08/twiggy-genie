FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN --mount=type=secret,id=proxy_ca if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi && npm ci --no-audit
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --offline

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN mkdir storage && chown node:node storage
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["node","src/server.ts"]
