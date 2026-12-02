# --- build stage -------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# --- runtime stage (SSR server only; static bits come from dist) -------------
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN adduser -u 10001 --disabled-password --gecos "" appuser && \
    mkdir -p /app/dist/frontend/server && chown -R appuser /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build --chown=appuser /app/dist/frontend ./dist/frontend
EXPOSE 4000
USER appuser
# `node dist/frontend/server/server.mjs` self-starts the express+SSR server
# (isMainModule) and reads PORT from the environment.
CMD ["node", "dist/frontend/server/server.mjs"]
