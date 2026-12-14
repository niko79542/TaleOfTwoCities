#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${1:-.}"

if [[ ! -d "$TARGET_DIR" ]]; then
  echo "Directory not found: $TARGET_DIR" >&2
  exit 1
fi

headings=(
  "## Key Takeaways"
  "## Overview"
  "## Details & Notes"
  "## Summary"
  "## Context"
  "## Next Steps"
)

count=0

while IFS= read -r -d '' file; do
  heading="${headings[$((RANDOM % ${#headings[@]}))]}"

  {
    echo ""
    echo "$heading"
    echo ""
    echo "Random test section added to $file."
  } >> "$file"

  echo "Updated: $file -> $heading"
sed -i 's/count=$((count + 1))/count=$((count + 1))/' split_tokens.sh
done < <(find "$TARGET_DIR" -type f -name "*.md" -print0)

echo "Done. Added ## sections to $count markdown file(s)."