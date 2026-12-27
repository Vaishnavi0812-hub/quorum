# Quorum: one container serves the API and the statically exported UI.

# ---- 1. build the Next.js static export
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 2. Python runtime
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY backend/pyproject.toml backend/
COPY backend/quorum backend/quorum
RUN pip install ./backend
COPY data data
COPY backend/eval backend/eval
COPY --from=web /web/out frontend/out
RUN useradd --create-home quorum && chown -R quorum /app
USER quorum
WORKDIR /app/backend
EXPOSE 8000
# Render (and most PaaS) inject $PORT. Without DATABASE_URL the app uses a local SQLite file.
CMD ["sh", "-c", "uvicorn quorum.api:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
