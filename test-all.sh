#!/usr/bin/env bash
# 全量测试入口：原有回归 + 新增迁移测试。
set -u
FAILED=0
for t in run-tests span classify events; do
  echo "=== $t ==="
  node "test/$t.mjs" || FAILED=$((FAILED + 1))
done
if [ "$FAILED" -eq 0 ]; then
  echo "ALL PASS"
else
  echo "FAILED: $FAILED 个测试文件"
fi
exit "$FAILED"
