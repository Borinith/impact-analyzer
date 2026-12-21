FROM node:26-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY tools/ ./tools/
RUN npm ci
COPY . .
RUN npm run grammar-smoke
RUN npm run build
RUN npm test
RUN npm prune --omit=dev && npm cache clean --force

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/tools ./tools
RUN node tools/grammar-smoke.mjs
CMD ["sh", "-c", "npm run db:migrate && node dist/main.js"]
