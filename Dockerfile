# One image, two jobs: the web server and the background worker (same code, different command).
FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY app/package.json app/package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY app/ ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# psql applies the database migrations on start; tini reaps child processes and forwards stop signals.
RUN apk add --no-cache postgresql16-client tini curl
# The whole app tree travels, not just .next/standalone: the worker runs from source with tsx.
COPY --from=build /app /app
RUN chmod +x /app/docker/entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--", "/app/docker/entrypoint.sh"]
CMD ["web"]
