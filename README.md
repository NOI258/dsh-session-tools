# dsh-session-tools

> 最后更新：2026-12-12 · 版本 v0.1.0（tag 在 `5ad98ef`）；之后有未打 tag 的可靠性、迁移与数据完整性更新（坏行可见、短 id 去重、Node 22.15 下限）

DSH 把每个会话存成 zstd 压缩的 JSONL 事件流，扔在 `~/.dsh/sessions/` 下，没有查看工具。

所以我写了四个脚本。

- `index-sessions.cjs` — 几十个会话里找哪个是哪个
- `export-session.mjs` — 把事件流导出成能读的对话
- `check-md.cjs` — 改完配置文件确认没改坏
- `search-sessions.mjs` — 搜「我上次是不是说过那个」

**一句话**：把 DSH 的会话从「压在磁盘上的 zstd」变成能看、能找、能校验的东西。零依赖（`check-md.cjs` 除外），Node 22.15+。

**一分钟版本**：`git clone` 之后先跑 `node test/run-tests.mjs` 确认基线是绿的，再 `node search-sessions.mjs "关键词"` 就能搜全部会话，不用先导出。装法见下面《装》。

改这个仓库之前先看 [MAINTENANCE.md](./MAINTENANCE.md)：分支怎么推、测试怎么验、哪些坑已经踩过。

---

## index-sessions.cjs

```bash
node index-sessions.cjs
node index-sessions.cjs /path/to/sessions --out=INDEX.md
node index-sessions.cjs /path/to/sessions --out=INDEX.md --classify=dsh
```

扫一遍会话目录，生成一张表：id、时间跨度、轮数、大小、主题。

`--classify=dsh` 是 `~/.dsh/sessions/scan-sessions.cjs` 的迁入实现：只扫 `--` 前缀目录，额外分「项目分片 / 自动化」两组，带 TOPIC、当前会话标记、已导出与脚本段。TOPIC 备注默认内联一条，可用 `--topic-file=<json>` 换成外部表（形如 `{ "<8位短id>": "描述" }`；坏 JSON 直接退出 2）。2026-12-04 起本机那份 `scan-sessions.cjs` 已经是它的薄包装，两边只维护这一份分类逻辑；迁移时用真实会话快照比对过，输出逐字节一致（除生成时间行）。

三个坑：

1. **自动标题不能信。** 有些会话标题是 `idk`，跟内容毫无关系，所以我加了判断——标题无意义就改用首问。
2. **空壳要单独拎出来。** 打开但没说话的会话只有几条初始化事件，混在短会话里很难看。
3. **短会话要合并。** 同一件事反复开的会话按内容前缀并成一行，不然表会长得没法看。

### 数据不完整时会明说

事件流是 append-only 的，崩溃或断电可能留下半截 JSON 行。以前这种行会被 `JSON.parse` 的 catch 静默丢掉——索引照常生成，只是轮数、时间跨度、标题都偏小，而表上看不出来。

现在：

- 坏行计入该会话的计数，有坏行的会话会在 INDEX 末尾多出一节 **「数据完整性（有坏行，统计可能偏小）」**，列出 id、坏行数、已读事件数、大小；
- 同时打一条 stderr 提示；
- `export-session.mjs` 在导出头部标注「另有 N 行损坏，已跳过」；
- `search-sessions.mjs` 在结果末尾列出有坏行的会话名。

坏行不会被修复也不会被猜补，只是让「这份数据不完整」变成看得见的状态。

### 短 id 撞了会自己延长

表里的 id 是目录 uuid 的前 8 位。8 位不是唯一键——两个会话撞前缀时，表里会出现两行同一个 id，按 id 回查会指错。

扫描完会先查重：只有撞了的那组会话一起延长到能区分的最短长度（9 位起），其余保持 8 位。所以正常情况下的索引不会因为这次改动而变化。

## export-session.mjs

```bash
node export-session.mjs ~/.dsh/sessions/--root-workspace--/session-abc12345
node export-session.mjs ~/.dsh/sessions/.../session.v4.jsonl.zstd out.md
```

只留真人发言和模型正文。工具调用压成一行摘要，系统注入和 reasoning 全丢。

事件流文件名不固定（`session.v4`、`session.v5` 都可能），脚本会自己找。

## check-md.cjs

```bash
node check-md.cjs AGENTS.md
node check-md.cjs AGENTS.md --yaml-end=END_OF_CONFIG
```

这个格式——YAML 主体 + Markdown 附录——结构清楚，代价是主体区必须是合法 YAML。手动改的时候插个表格进去，轻则解析失败，重则被 YAML 当成普通字符串吞掉，等发现的时候已经面目全非了。

所以需要跑一遍。检查项：分段对不对、YAML 能不能解析、主体区有没有混进表格或编号列表、有没有空字段、`layer_order.layers` 自不自洽、代码块单独解析、章节引用是否有对应声明。

---

## search-sessions.mjs

```bash
node search-sessions.mjs "关键词"
node search-sessions.mjs Proton --role=user --limit=5
node search-sessions.mjs --sessions=~/.dsh/sessions "两个词" --json
```

会话是压在磁盘上的 zstd，`grep` 搜不到。这个脚本解压全部会话，只取真人发言和模型正文（和 `export-session` 同一套规则），按消息级匹配。

- 多个关键词是 **AND**：同一消息里都出现才算命中
- 默认按时间倒序，最近的先说
- 选项：`--role=user|assistant|all`、`--limit=<n>`、`--context=<n>`、`--session=<前缀>`、`--json`、`--case`、`--no-cache`
- 退出码跟 grep 一致：有命中 0，无命中 1，用法错误 2

第一次要解压全部会话（这台机器 49 个会话约 8 秒）。之后正文缓存在 `~/.cache/dsh-session-tools`，按源文件大小 + mtime 失效，第二次起约 0.4 秒；缓存约 1.6 MB（zstd 压缩）。不想写缓存用 `--no-cache`。

---

## 一个让我改了两次的坑

第一版分段规则是「遇到非法行就结束 YAML 主体」。

然后我造了个坏样本——在 YAML 区插个表格——跑出来**全部通过**。

因为表格上面那行是顶格裸文本，被当成了分段边界。污染行就这么被划到 Markdown 区，不在检测范围里了。

错误被切到检测范围之外。

改成只认显式结束标记：独立 `---` 行，或者 `END_OF_XXX` 这种全大写裸行。非法行不结束分段，留在里面让解析器抓。

修完：

```
正本      9 项全过  exit=0
坏样本    2 项 FAIL  exit=1
```

结论就一句：**检查器说「全过」的时候，先确认它真的在看。** 拿确定坏掉的东西去测，才叫验证。

---

## 测试

```bash
./test-all.sh                 # run-tests + span + classify + events
node test/run-tests.mjs      # 只跑原有 42 项
```

`span` 覆盖乱序事件流的跨度、`classify` 覆盖 plain/dsh 两种索引模式、`events` 覆盖事件适配层的字段变体。加新用例时同样要反向验证：把修复还原，确认对应断言会 FAIL。

## 装

**不发布 npm。** 四个脚本零构建，clone 下来直接跑：

```bash
git clone https://github.com/NOI258/dsh-session-tools
cd dsh-session-tools
node test/run-tests.mjs          # 先确认基线是绿的
node export-session.mjs <会话目录>
```

想长期放在 DSH 环境里用，把这个目录扔进工作区就行——它们是纯 CLI，
适合让 DSH agent 直接调：导出会话、重建索引、校验配置这类活本来就该排队交给它做。
`package.json` 只为本地 `npm pack` 和 bin 定义存在，`private` 已设为 true，防止误发。

Node 22.15+。前两个零依赖。

`check-md.cjs` 要 `yaml`：

```bash
npm i -g yaml
YAML_MODULE=/path/to/node_modules/yaml node check-md.cjs AGENTS.md
```

脚本会依次试 `require('yaml')`、`$YAML_MODULE`、几个全局路径。

## 运行环境

宿主是一台 **vivo Y300i**（型号 V2444A，平台 PD2444），Android 15、骁龙 4 Gen 2（4nm）、6500mAh 电池、12 GB 内存 / 256 GB 存储，没有电脑。终端用 Termux，Linux 环境跑在 proot 里。

容器内能查到的（`/proc`、`df` 实测，不是估计）：

- Ubuntu 24.04.5 LTS，aarch64，内核 5.10-gki
- 8 个核；`/proc/self/status` 的 `TracerPid` 非 0，proot 在跟踪
- 可见内存 11.1 GiB，根分区 224 GiB（已用 90%）
- Node v24.22.1、npm 11.19.1

容器里没有 `getprop`，所以上面这些是机主说明 + 手机端实测补的（2026-11-27）：`ro.product.model=V2444A`、`ro.product.device=PD2444`、`ro.build.version.release=15`、`ro.board.platform=parrot`。

四个脚本只用 Node 标准库，`check-md.cjs` 额外需要 `yaml`。**Node 22.15+ 是硬性要求**：zstd 解压用的是 `zlib.zstdDecompressSync`，它在 v22.15.0 / v23.8.0 才加入；低于这个版本时脚本会直接报版本不足，而不是给出一个看起来正常但缺事件的索引。

## 不足

按影响排序。详细维护说明见 [MAINTENANCE.md](./MAINTENANCE.md)。

**1. 索引脚本的两份分叉已合并，原文件留在本机备份**
`index-sessions.cjs` 现在带 `--classify=dsh` 模式；本机 `~/.dsh/sessions/scan-sessions.cjs` 已改成它的薄包装（原文件备份为 `scan-sessions.cjs.bak`）。迁移时用真实会话快照比对过，输出逐字节一致（除生成时间行）。`test/classify.mjs` 覆盖分组、非法参数与 `--topic-file`。

**2. `check-md.cjs` 的分段规则是特化的**
它认「第一个顶层 `key:` 行开始，到独立 `---` 或全大写裸行结束」。文件结构不一样就得改规则。它判得了「格式坏没坏」，判不了「内容对不对」。

**3. 事件字段集中在一个适配层；多帧 zstd 解码仍照当前格式**
`lib/dsh-events.cjs` 把 `user/message`、`assistant/message`、`session`、`session/title`、`data.source.kind`、`data.message.content` 的解析收在一处，DSH 改格式时只改它并补 `test/events.mjs`。多帧 zstd 的解码（`lib/session-decode.mjs`）仍按当前压缩格式实现。

**4. 索引只在本地扫目录**
不认远端会话，不增量更新，每次全量扫。会话多了会变慢（实测几十个目录在手机上是几秒级）。

**5. 导出大会话很吃 context**
导 200+ 轮的会话是几万 token。所以顺序应该是：先看 INDEX（零成本）→ 要摘要读 `resume-*.md` → 要具体某段才导出全文再 grep，别整份读。

**6. 时间跨度取文件顺序的首尾事件，乱序时退回时间戳 min/max**（已加固）
`f0`/`l0` 按事件顺序取第一个/最后一个时间；若首尾倒序（文件顺序被打乱、多帧拼接、损坏数据），退回时间戳的 `minT`/`maxT`，不会输出反的跨度。正常单调流行为不变。`test/span.mjs` 用乱序事件流覆盖这条。

**7. 测试是手搓的，不是框架**
`test/run-tests.mjs` 造临时数据、起子进程、读输出断言。够用，但加用例要重复样板代码，也没有 coverage 统计。

---

MIT © 2026 NOI258
