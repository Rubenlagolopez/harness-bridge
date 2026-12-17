---
name: pdf-processing
description: Extract PDF text, fill forms, merge files. Use when handling PDF documents or when the user mentions PDFs, forms, or document extraction.
license: Apache-2.0
compatibility: Requires Python 3.14+ and uv
metadata:
  author: example-org
  version: "1.0"
allowed-tools: Bash(git:*) Bash(jq:*) Read
---

# PDF processing

Use `scripts/extract.py` to extract text from a PDF.

1. Inspect the form fields listed in `references/FORMS.md`.
2. Fill and merge using the template in `assets/template.txt`.
3. Only run scripts after the user approves.
