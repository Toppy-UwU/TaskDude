# SPDX-License-Identifier: MIT
FROM python:3.13-slim

LABEL org.opencontainers.image.title="TaskDude" \
      org.opencontainers.image.description="Self-hosted task manager for security & infra work" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.licenses="MIT"

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    TASKDUDE_DB=/data/taskdude.db

WORKDIR /srv
COPY requirements.lock .
RUN pip install --no-cache-dir -r requirements.lock \
 && useradd --system --uid 10001 --home /srv taskdude \
 && mkdir -p /data && chown taskdude /data

COPY app ./app

USER taskdude
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz')" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--no-server-header"]
