#!/usr/bin/env bash
set -euo pipefail

npm ci
npm run build
pip install -r backend/requirements.txt
python backend/manage.py collectstatic --noinput
python backend/manage.py migrate
