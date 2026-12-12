#!/usr/bin/env bash
# 全量测试入口：原有回归 + 新增迁移测试。
set -u
FAILED=0
FAILED_FILES=""
for t in run-tests span classify events; do
  echo "=== $t ==="
  if ! node "test/$t.mjs"; then
    FAILED=$((FAILED + 1))
    FAILED_FILES="$FAILED_FILES $t"
  fi
done
if [ "$FAILED" -eq 0 ]; then
  echo "ALL PASS"
else
  echo "FAILED: $FAILED 个测试文件 —$FAILED_FILES"
fi
exit "$FAILED"
