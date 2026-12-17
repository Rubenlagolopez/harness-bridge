#!/usr/bin/env python3
"""Extract text from a PDF."""
import sys

if __name__ == "__main__":
    print(f"extracting {sys.argv[1] if len(sys.argv) > 1 else 'input.pdf'}")
