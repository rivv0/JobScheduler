FROM node:18-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY shared/package*.json ./shared/
COPY scheduler/package*.json ./scheduler/
RUN npm ci --workspace=shared --workspace=scheduler
COPY shared ./shared
COPY scheduler ./scheduler
RUN npm run build -w shared
RUN npm run build -w scheduler

FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/scheduler ./scheduler
RUN npm ci --omit=dev --workspace=shared --workspace=scheduler
CMD ["npm", "start", "-w", "scheduler"]
