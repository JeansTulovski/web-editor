FROM python:3.12-slim

WORKDIR /app

ARG APP_COMMIT=unknown

RUN apt-get update \
    && apt-get install -y --no-install-recommends git openssh-client \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app.py /app/app.py
COPY workspace.py /app/workspace.py
COPY content_tools.py /app/content_tools.py
COPY git_update.py /app/git_update.py
COPY remote_hosts.py /app/remote_hosts.py
COPY office_preview.py /app/office_preview.py
COPY static /app/static
COPY VERSION /app/VERSION
COPY . /tmp/src
RUN if [ "${APP_COMMIT}" != "unknown" ] && [ -n "${APP_COMMIT}" ]; then \
        echo "${APP_COMMIT}" > /app/.app_commit; \
    elif [ -d /tmp/src/.git ]; then \
        git config --global --add safe.directory /tmp/src \
        && (git -C /tmp/src rev-parse HEAD > /app/.app_commit 2>/dev/null || echo "unknown" > /app/.app_commit); \
    else \
        echo "unknown" > /app/.app_commit; \
    fi \
    && rm -rf /tmp/src

ENV HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    APP_COMMIT=${APP_COMMIT}

EXPOSE 8080

CMD ["python3", "/app/app.py"]
