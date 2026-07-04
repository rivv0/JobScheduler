FROM node:18-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY shared/package*.json ./shared/
COPY worker/package*.json ./worker/
RUN npm ci --workspace=shared --workspace=worker
COPY shared ./shared
COPY worker ./worker
RUN npm run build -w shared
RUN npm run build -w worker

FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/worker ./worker
RUN npm ci --omit=dev --workspace=shared --workspace=worker
CMD ["npm", "start", "-w", "worker"]
