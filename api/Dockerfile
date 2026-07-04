FROM node:18-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY shared/package*.json ./shared/
COPY api/package*.json ./api/
RUN npm ci --workspace=shared --workspace=api
COPY shared ./shared
COPY api ./api
RUN npm run build -w shared
RUN npm run build -w api

FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/api ./api
RUN npm ci --omit=dev --workspace=shared --workspace=api
EXPOSE 5001
CMD ["npm", "start", "-w", "api"]
