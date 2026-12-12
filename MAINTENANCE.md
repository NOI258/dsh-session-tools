# 维护备注

README 讲「怎么用」，这份讲**怎么改、怎么验、哪里会踩**。给自己以后回来看的。

最后更新：2026-12-04

---

## 一、分支：默认分支是 `main`，但推送习惯是 `master`

远端有两条分支，而且都在用：

| 分支 | 角色 |
|---|---|
| `main` | GitHub 上的默认分支，clone / 网页首页看到的都是它 |
| `master` | 实际推代码的地方 |

**问题**：只推 `master` 时，GitHub 首页显示的提交不会变，看起来像没推上去。2026-11-27 这次就是这样——`master` 已经有 `ddc2b68`，`main` 还停在 `8a672aa`。

**现在的规矩**：推完 `master` 立刻 fast-forward 一次 `main`。

```bash
cd ~/workspace/dsh-session-tools
TOKEN=$(cat /root/.dsh/.github_token)

# 推 master
git push "https://x-access-token:${TOKEN}@github.com/NOI258/dsh-session-tools.git" HEAD:master

# main 跟上（--force 不需要，-f 只在确认 main 没别人的提交时才用）
git push "https://x-access-token:${TOKEN}@github.com/NOI258/dsh-session-tools.git" HEAD:main

# 确认两条都指同一个提交
git ls-remote "https://x-access-token:${TOKEN}@github.com/NOI258/dsh-session-tools.git"
```

本地仓库没有配 upstream tracking（`git status -sb` 只显示 `## master`，没有 `[ahead N]`），所以看不出跟远端的差距。别依赖 `git status` 判断推没推上去，用 `git ls-remote` 比哈希。

要彻底省事，就在 GitHub 网页上把默认分支改成 `master`，然后固定只推 `master`。

---

## 二、改一次的标准流程

1. **先跑一遍现状**，确认基线是绿的
   ```bash
   node test/run-tests.mjs; echo "[exit: $?]"
   ```
2. 改代码
3. **加回归测试**——每个修复对应一个用例，断言写在「修好之后应该成立」的那一侧
4. **反向验证**：把修复临时还原成旧写法，重跑，确认新测试 **FAIL**
5. 恢复代码，再跑一次，全绿
6. commit → 推 `master` → FF `main`
7. **拿真实数据复核一次**，别只用造出来的样本

第 4 步别省。测试全绿只能说明「没坏」，说明不了「测到了」。这套测试真实踩过：反向验证时 3 项 FAIL，恢复后全绿（当时 18 项，现在已增至 40 项）。

第 7 步也别省。造的数据往往太干净——轮数那次的 bug 在合成样本里不出现，是拿真实会话（`ce81bd26`）跑出来才暴露的。

---

## 三、测试

```bash
./test-all.sh                # run-tests + span + classify + events
node test/run-tests.mjs      # exit 0 = 全过，1 = 有失败；最后一行打印检查总数
node test/span.mjs           # 时间跨度：单调流保持首尾、乱序流退回 min/max
node test/classify.mjs       # 索引模式：plain / dsh、--topic-file、非法参数
node test/events.mjs         # 事件适配层：字段变体、系统注入过滤、未知类型
```

四个脚本都不是库，只能当命令跑，所以测试是「造临时数据 → 起子进程 → 读输出断言」。临时目录在 `/tmp/dst-test-*`，跑完自动删。

| 用例 | 断言数量 | 防的是哪个曾经出过的错 |
|---|---|---|
| 1. 短会话合并键 | 3 | 同标题同轮数但内容不同的两个会话被并成一行 |
| 2. 动态围栏 | 5 | 正文里有未闭合的 ` ``` `，把后面所有轮次吞进同一个代码块 |
| 3. 轮数一致性 | 5 | 空正文用户消息让头部轮数比实际 `^===== USER` 行数多，轮号还跳 |
| 4. check-md 结束标记 | 5 | 显式 `--yaml-end` 找不到时静默回退默认规则，把错误切到检测范围外 |
| 5. check-md 边界写法 | 5 | 顶层键带值认不出起点、`--yaml-end=` 空值静默回退、CRLF 下代码块不检查、层表不从 1 起始误报空档、标记含 `=` 被截断 |
| 6. index 边界写法 | 2 | `--out` 路径含 `=` 被截断写错位置、轮数口径与导出不一致 |

改测试注意一点：`check` 的 detail 参数会被打进日志，别在里面拼敏感内容（token、路径里的用户名）。

---

## 四、版本线（倒序）

| commit | 内容 |
|---|---|
| `c917f3c` | 坏行计数进索引与导出头部（「数据完整性」节）；短 id 前缀冲突自动延长；`engines` 与文档改为 Node 22.15（zstd API 的真实下限）；`test/run-tests.mjs` 42→50 项 |
| `de22091` | `--topic-file` 外部 TOPIC 表；GitHub Actions workflow |
| `ecd43d7` | 事件适配层 `lib/dsh-events.cjs`，export/index 共用；`test/events.mjs` |
| `2ae5322` | `--classify=dsh` 迁入 scan-sessions 分类逻辑；本机副本改薄包装；`test/classify.mjs` |
| `18ec460` | 乱序事件流的跨度退回时间戳 min/max；`test/span.mjs` |
| `5cd3ad9` | 新增 `search-sessions` 全文搜索（消息级 AND、grep 退出码、缓存）；抽出 `lib/session-decode.mjs` 供 export 共用 |
| `ddc2b68` | 空正文用户消息不占轮号；导出头部轮数与 `USER` 边界数一致 |
| `470416a` | 短会话合并键带首问；导出动态围栏；`--yaml-end` 缺失报错；新增 `test/run-tests.mjs` |
| `8a672aa` | README 补运行环境 |
| `2894c2e` | 版本号数值排序（v10 别排 v4 后）、表格竖线转义、伪轮次分隔行转义、`--yaml-end` 整行精确匹配 |

### 搜索为什么要缓存（`5cd3ad9`）

`search-sessions` 每次都要解压全部会话并 `JSON.parse` 每一行。49 个会话实测 8.4 秒，手机上更慢，每搜一次都这样没法用。

做法：第一次解析后，只保留真人发言和模型正文（reasoning、工具块、系统注入都不进缓存），写成 zstd 压缩的 JSONL 放 `~/.cache/dsh-session-tools`。文件名带源文件的大小和 mtime，会话还在追加时自然不命中。

两个取舍：

- **缓存里存的是正文，不是原始事件流**。体积从解压后的几百 MB 降到 1.6 MB 压缩，代价是缓存只能用于搜索，不能拿来导出。
- **只删同名旧缓存，不清整个目录**。写入时把同一个会话的旧版本删掉（尺寸或 mtime 变了），其他会话的缓存留着，否则第一次搜索会把所有缓存重建一遍。

缓存写不进去（只读文件系统、磁盘满）只是变慢，不影响搜索结果——这条有测试守着（`缓存前后结果一致`）。

### 轮数那个 bug 的原理（`ddc2b68`）

`export-session.mjs` 原来这样写：

```js
if (o.data?.source?.kind !== 'user') continue;
turn++;                                   // ← 先自增
const body = /* 取正文 */;
if (!body) continue;                      // ← 空正文再跳过
```

空正文的用户消息（用户只发了附件、或只有工具块）会把 `turn` 推进一格，却不写出对应的 `===== USER #n` 行。两个后果：

- 头部 `- 对话轮数：145` 比文件里 `^===== USER` 的 142 行多 3
- 轮号出现断号（比如 1、2、4）

修法就是 `turn++` 挪到 `if (!body) continue` 后面。真实会话复核：`ce81bd26` 现在输出 `142 轮`，`grep -c '^===== USER #'` 也是 142。

---

## 五、已知没修的

1. **索引分叉已合并，但「本机包装器」不在版本控制里**
   `index-sessions.cjs` 的 `--classify=dsh` 接管了项目分片 / 自动化分类、TOPIC、当前会话标记、已导出与脚本段；本机 `~/.dsh/sessions/scan-sessions.cjs` 已改成 spawn 它的薄包装。包装器本身在 `~/.dsh` 下，不属于这个仓库，换机器要重新建（原文件备份是同目录的 `scan-sessions.cjs.bak`）。

2. **同轮号可能出现两条 `----- YUNO #n`**
   空正文用户消息之后紧跟的 assistant 消息，会挂在前一轮的编号上。所以一个轮次里可能有两条 YUNO 行。这是保真导出（真有两条 assistant 消息就该出两行），不是错，但读起来容易误会。

3. **事件字段集中在一个适配层，但仍以当前字段名实现**
   依赖 `user/message`、`assistant/message`、`session`、`session/title`、`data.source.kind`、`data.message.content` 的解析收在 `lib/dsh-events.cjs`；DSH 改格式时只改它并补 `test/events.mjs`。多帧 zstd 的解码仍按当前压缩格式实现。

4. **`check-md.cjs` 的分段规则是照特定文件格式写的**
   结构不一样就得改规则。它判「坏没坏」，判不了「内容对不对」。

5. **没有测试框架**
   手搓样本 + 子进程断言。够用，但加用例时要自己重复样板代码。

6. **时间跨度取文件顺序的首尾事件，乱序时退回时间戳的 min/max**（已加固）
   `f0`/`l0` 是「按事件顺序遇到的第一个/最后一个时间」；若首尾倒序（文件顺序被打乱），退回 `minT`/`maxT`，不会输出反的跨度。正常单调流行为不变。`test/span.mjs` 覆盖单调与乱序两条路径。

---

## 六、日常运维命令

```bash
# 索引过期了重扫（索引本身就是这仓库的工具生成的时，别递归）
node ~/.dsh/sessions/scan-sessions.cjs

# 导出一个会话（输出路径不给就落在当前目录的 dialog-<短id>.md）
node ~/workspace/dsh-session-tools/export-session.mjs \
  "/root/.dsh/sessions/--root-workspace--/session-<完整id>"

# 检查一个 markdown 文件的格式
YAML_MODULE=/path/to/node_modules/yaml node check-md.cjs AGENTS.md
```

**注意这里有两份 `export-session.mjs`**：

- `~/workspace/dsh-session-tools/export-session.mjs` ← **正本**，跟着这个仓库走
- `~/workspace/exports/export-session.mjs` ← 副本，2026-11-27 已从正本覆盖同步

两份不自动同步。动了正本记得手动覆盖副本：

```bash
cp ~/workspace/dsh-session-tools/export-session.mjs ~/workspace/exports/export-session.mjs
```

前面踩过一次：副本停在旧版本，跑副本会得到旧行为（轮数多报、伪轮次边界不被转义），而且看不出来是在跑旧代码。

---

## 七、成本

导大会话很贵：长会话每问一轮都要重新计费全部历史。导出 200+ 轮的会话，光把内容读进上下文就是几万 token。

省的做法：先看 `~/.dsh/sessions/INDEX.md`（零成本），需要摘要读 `resume-*.md`，只有要具体某段时才导出全文再 `grep`，别整份读。
