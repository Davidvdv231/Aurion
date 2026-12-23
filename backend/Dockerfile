# -- Builder stage ----------------------------------------------------------
# Pin to a specific digest for reproducible builds in CI, e.g.:
#   FROM python:3.12-slim@sha256:<digest> AS builder
FROM python:3.12-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /build

# Install dependencies first (layer caching optimisation)
COPY backend/requirements.lock /build/requirements.lock
RUN pip install --no-cache-dir --require-hashes --prefix=/install -r /build/requirements.lock

# -- Runtime stage ----------------------------------------------------------
FROM python:3.12-slim AS runtime

LABEL maintainer="Aurion Team" \
      description="Aurion Market Intelligence API"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    # Calculations already run in several threads, on arrays too small to split further.
    OPENBLAS_NUM_THREADS=1 \
    # Otherwise glibc gives every thread its own pool of memory and hands little of it back.
    MALLOC_ARENA_MAX=2 \
    HOME=/home/appuser \
    XDG_CACHE_HOME=/home/appuser/.cache

# Copy installed packages from builder
COPY --from=builder /install /usr/local

# Create non-root user
RUN groupadd --gid 1000 appgroup && \
    useradd --uid 1000 --gid appgroup --create-home appuser

WORKDIR /app

# Only what the app needs, owned by root so that the app cannot change its own code
COPY backend/ backend/
COPY frontend/ frontend/

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')"]

# Keep-alive outlasts the 60 seconds that proxies such as nginx keep idle connections, so that they
# never send a request into a connection that is just being closed.
CMD ["uvicorn", "backend.app:app", "--host", "0.0.0.0", "--port", "8000", \
     "--no-proxy-headers", "--no-server-header", \
     "--timeout-keep-alive", "75", "--timeout-graceful-shutdown", "20"]
