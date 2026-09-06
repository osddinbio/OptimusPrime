FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10 \
    TOOLUNIVERSE_LOG_LEVEL=WARNING

# BuildKit cache mount instead of --no-cache-dir: tooluniverse pulls ~1GB of
# wheels, so a dropped connection should resume, not start over.
RUN --mount=type=cache,id=pip,target=/root/.cache/pip \
    pip install tooluniverse

EXPOSE 8000

CMD ["tooluniverse-smcp-server", "--host", "0.0.0.0", "--port", "8000"]
