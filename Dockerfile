FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY tools/ ./tools/
RUN npm ci
COPY . .
RUN npm run build
RUN npm test
CMD ["sh", "-c", "npm run db:migrate && node dist/main.js"]