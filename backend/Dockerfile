FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# JavaScript runtime required by yt-dlp's YouTube challenge solver (yt-dlp-ejs ships with yt-dlp[default])
COPY --from=denoland/deno:bin /deno /usr/local/bin/deno
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .
RUN useradd -m app && mkdir -p /tmp/orbit && chown app /tmp/orbit
USER app
ENV PYTHONUNBUFFERED=1 WORK_DIR=/tmp/orbit
EXPOSE 10000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-10000} --workers 1 --timeout-keep-alive 75"]
