#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p node_modules/.cache/ocr node_modules/.bin
python3 -B -c 'import cv2, numpy, PIL'
swiftc -module-cache-path node_modules/.cache/ocr scripts/render-ocr.swift -o node_modules/.bin/tabula-render.next
python3 -B scripts/policy_ml.py train
mv node_modules/.bin/tabula-render.next node_modules/.bin/tabula-render
swift -module-cache-path node_modules/.cache/ocr scripts/fictional-pdf.swift node_modules/.cache/ocr
node scripts/check-pdf.js
node scripts/check-unified.js
