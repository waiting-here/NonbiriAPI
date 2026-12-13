# 升级选线、同卷暂存与下版基线

本目录是离线操作者的入口。使用 Linux、Python 3.11 及以上、Git、能读目标 ELF 的 Go 工具链，以及受信的 direct-source 保管工具包。日常保管与主机放行沿用当次部署控制器的全站锁、两个站点的关站围栏和独立签收回执。完整恢复集继续按部署约定保留最近两套。

## 为同结构补丁制备工具包

在开窗前取得当次已审核的来源和目标提交、CI 最终成品摘要、正式标签和行为评审。对配置、启动与恢复、账务、在途操作、持久数据分别记录兼容结论及依据，将实际 review JSON 的 SHA-256 经受信部署交接传入。review 的 source 和 target 各含 commit、tag、binary_sha256，另有 kind、scope、change_sha256 和 decisions。示例结构见本目录的 [review 示例](review.example.json)。用下面的精确命令给评审绑定源和目标的文件模式、路径和 Git 对象。评审应覆盖输出所指的实际变更。

~~~bash
set -euo pipefail
git -C "$REPO" diff-tree --raw -r -z --no-renames --no-abbrev "$SOURCE_COMMIT" "$TARGET_COMMIT" | sha256sum
python3 -B "$ROUTE/materialize_route.py" --scope release --repo "$REPO" \
  --base "$REVIEWED_DIRECT_KIT" --source "$SOURCE_ELF" --target "$TARGET_ELF" \
  --review "$REVIEW" --review-sha "$TRUSTED_REVIEW_SHA" --out "$NEW_KIT"
~~~

在仅有 loopback 的私有网络命名空间运行生成命令，例如给本机临时 systemd unit 设置 PrivateNetwork=yes、PrivateTmp=yes、UMask=0077。它逐端核对成品 SHA、Go build-info 中的干净提交、仓库里的 schema 与导出版本、已批准的 Git 差异和服务实际输出的 descriptor。release 还要求两端都匹配正式带注释标签且构建内嵌双站。生成时用目标 ELF 在临时目录启动一次，保存空库 SQLite 对象目录摘要作为停写检查依据。临时主密钥与数据库在退出时清理。已有具名输出目录不会覆盖。rehearsal 供隔离演练，主机变更也要求独立 loopback 环境。

original-database 生成可执行包。explicit-closure 表示必须先在封存来源的独立副本上运行当版明确支持的在途结案入口，再验收、授权和安装。conversion 表示选用当版支持该来源的显式迁移。后二者返回非零并打印选择结果，当前同结构快线到此结束。经审核的 63→64 操作继续使用 [双副本升级器](../dual-upgrade/README.md)。同结构数值改动仍须评审既有在途局是否需要结案。

当前兼容的基础包是本机维护保管目录 custody/kit-current 对应的 direct-source 实现。其重建入口是该目录上一级的 materialize.py，依赖已保管的原版 helper 和 pigz 2.8。生成器固定复用的 helper 内容摘要，迁移到新维护实现时需要审查并更新这些绑定。恢复包继续使用原有 tar、清单和回执格式。新增的 patch_review 清单字段绑定本次 scope、review 和两端成品。源端 seal 通过只读 SQLite 检查最终 WAL 视图下的应用标识、版本、数据库 release 和实际 DDL，再登记静止成员。

## 从停写至重开

将生成目录作为当次私有部署控制器根下的 kit 安装。该控制器的 common.sh 须已通过正式预备阶段，载入当前实例的 service、旧/新 release、原库、复核过的目标成品、部署锁与恢复参数，状态为 prepared。脚本直接调用已有的 close_public_admission、stop_and_seal_source、activate_release、save_state、健康检查与开放方法。使用当前版本的控制器材料，在正式预备时选择目标标签、成品及本窗口容量，并把同结构路线的迁移临时空间按实际需求设置。历史特定版本的 common.sh 含当次路径、标签和成品限制。旧生产脚本只作为受审依赖的来源。

~~~bash
set -euo pipefail
P="$CONTROLLER/kit/patch_phase.sh"
gate=(--scope release --review-sha "$TRUSTED_REVIEW_SHA")
bash "$P" snapshot "${gate[@]}"
# 在独立保管端按封存控制器返回的 context SHA 验完整停写集。
python3 -B "$LOCAL_KIT/receive_full.py" --snapshot "$STOPPED_SNAPSHOT" --directory "$LOCAL_SNAPSHOT" \
  --context-sha256 "$CONTEXT_SHA" --reserve-bytes "$RESERVE_BYTES" -- "${SOURCE_DRIVER[@]}"
# 经受信传输把 source.local-custody.json 及其独立摘要交回当前主机。
gate+=(--context-sha "$CONTEXT_SHA")
bash "$P" accept "${gate[@]}" --receipt "$UPLOADED_ACK" --receipt-sha "$TRUSTED_ACK_SHA"
bash "$P" select "${gate[@]}"
bash "$P" activate "${gate[@]}"
~~~

SOURCE_DRIVER 是经同一部署授权、能调用当前 kit/direct_cli.py 的源端命令数组。源的远程路径按源端解释。保管端也可调用 [预置备份接收器](../seed-backup/README.md)，把它生成的同格式 ACK 交回。accept 会核对两站实际 HTTPS 503 和 token、停服 cgroup、源程序/config/master.key/unit、最后停写身份与独立保管签收，成功后耐久记录 backup_ready。select 再核对授权范围、目标 ELF 和原库身份，用同卷原子改名切换程序链接。意图先于改名，重复 select 可完成中断后的状态记录。

开始目标启动前可运行 bash "$P" revert 并给出原 gate 参数，确认原库未变后用部署控制器的 resume-unchanged-source 重开。activate 在旧库可能收到目标写入之前持久化 patch_starting 和 DB_STATE_CHANGED。此后如启动失败，沿控制器的 hold-failure、失败数据保管、完整源恢复步骤处理。已本地提交或出现开放意图时，现有写入继续由当前库承接。实际控制器负责公网探测和观察。隔离回归的 HTTPS 围栏与开放控制采用本机适配器，真实双站 ready 及有、无调用密钥的 /v1/models 回执从被选择的服务取得。

## 已转换候选的同卷预展开

已有双副本作业需要保留原库，且同一数据库卷能容纳目标原始长度、运行余量和保管材料时，可显式选用此模式。先生成带预展开接线的当版安装器，再由原作业照常签收。将增强包部署为控制器的 kit。它复用经审核的原安装与恢复状态机。

~~~bash
python3 -B "$ROUTE/extend_host.py" --base "$REVIEWED_DUAL_HOST_KIT" --out "$NEW_HOST_KIT"
# Add --expanded-only below to retain the gzip on the upgrade host alone.
python3 -B "$DUAL/dual_upgrade.py" receive "$STORE" --candidate "$DECL" --candidate-sha "$DECL_SHA" \
  --expand-in "$PRIVATE_TARGET_VOLUME" --reserve-bytes "$RESERVE_BYTES" < "$SEALED_GZIP"
~~~

[容量与接收方式](../dual-upgrade/README.md#keep-the-original-on-a-small-database-volume)列出了三种选择。上面的命令默认在接收端保留两份文件。如果只放得下展开件，可在命令末尾重定向前加 `--expanded-only`。原机只留校验过的新库和交接记录，升级机保留封存包。只允许 `keep`，不能在本次作业里切成 `release`。中途断流要从升级机重新传，不能拿半份文件安装。

默认预展开方式在接收时同步校验压缩、展开两种长度与 SHA，落盘后分别复读，将目标原始文件 inode 一并写入实际 received.json。先按两个卷各自余量估算峰值，同卷需同时容纳压缩件和展开件。之后按双副本说明运行 authorize，将该次授权及原始 apply stdout 交到接收端。按主机正常 register --strategy keep、release、install 及原注册摘要操作。install 采用同卷改名，并恢复属主和权限，原库留在原安装器登记的 original。接收中断可用相同声明和卷重传。已写完压缩件时可由该件续展。空间不足且需要采用释放路线时，另走已经验收的普通压缩接收与显式释放。跨卷展开材料不参与原子改名。

## 已开放目标的下版基线

1. 在本次双副本部署完成、目标双站已重新开放以后，保留原作业的 candidate.json、candidate.db.gz、authorization.json。用增强包的主机命令导出 opened-selection.json，路径在当前快照的 v152-host 子目录。命令 stdout 是该记录摘要。它从部署锁内的终态、原注册、实际安装回执、当前 release 与禁止恢复边界生成。通过已认证的主机交接取得记录和摘要。
2. 在受保护的本机 Linux 卷建立专用、空的 root:root 0700 目录 BASELINES。该目录只存一个当前预置基线。普通历史备份放在原有独立目录。
3. 运行下方命令。SCOPE 使用本次控制器已认定的 release 身份，本机候选演练传 local-candidate。首个基线 EXPECTED 为 none，后续传当前已签收的 selection SHA。下次 receive 前可用 use 子命令在传输期间锁住选中的基线。

~~~bash
bash "$CONTROLLER/kit/after_open.sh" --registration-sha "$ACTIVE_REGISTRATION_SHA"
python3 -B "$ROUTE/baseline.py" prepare "$BASELINES" \
  --selection "$OPENED_SELECTION" --selection-sha "$TRUSTED_SELECTION_SHA" \
  --candidate "$JOB/candidate.json" --packed "$JOB/candidate.db.gz" \
  --authorization "$JOB/authorization.json" --scope "$SCOPE" \
  --target "$OPENED_COMMIT" --expected "$EXPECTED" --reserve-bytes "$RESERVE_BYTES"
python3 -B "$ROUTE/baseline.py" status "$BASELINES"
python3 -B "$ROUTE/baseline.py" use --expected "$TRUSTED_SELECTION_SHA" "$BASELINES" -- \
  python3 -B "$SEED/seed.py" receive --seed-dir '{seed}' --directory "$NEXT_BACKUP" \
  --custody-tools "$NEXT_KIT" --context-sha256 "$NEXT_STOPPED_CONTEXT" -- "${NEXT_SENDER[@]}"
~~~

读取封存 gzip 的同时验原始与压缩长度、摘要，写成 seed.py 直接使用的 database、256 KiB blocks 和 seed.json，fsync 并复读磁盘后发布。新目录所需空间为原始长度加块摘要目录、文件系统开销和保留余量。替换期间还要容纳旧的已签收基线。候选 gzip 在原作业中，保管卷不用另存一份。新件签收且当前选择原子切换后，回收登记的旧基线。失败保留当前基线，原命令可续作。已经放弃某个未签收候选时用 cancel BASELINES --expected PENDING_SELECTION_SHA 清除该次临时件。退役机制用 retire BASELINES --expected CURRENT_SELECTION_SHA。两个操作只处理本登记簿的文件。

## 本地回归

用无外网、受限 CPU 和内存的临时 Linux unit。公开测试依赖本机已受审的 custody 小样适配器（提供 loopback HTTPS、停服 unit 与真实保管/恢复夹具），兼容 SQLite 由该包的 local.sh 指定。三个入口都接收显式路径，参数见 --help。

- tests/test_route.py 用两个真实 ELF 检查原库、显式结案、转换的选择，以及过期变更范围和未打标签的最终成品。
- tests/test_patch.py 用 materialize_route.py 生成的 rehearsal 包验证两种 schema 拒绝、独立保管 ACK、错作业、切换中断及回退、目标启动和开放后新数据。真实服务在私有网络对两个 Host 执行 ready 请求，同时以有效合成 CallerKey 和无凭据分别访问 /v1/models。
- tests/test_baseline.py 从两份合成停写库依次运行 63→64 的真实 check、apply、独立试启、预展开签收、保留原库的安装和基线替换。测试回收后，两个恢复包分别保留。内置临时目录在用例结束时清理。
