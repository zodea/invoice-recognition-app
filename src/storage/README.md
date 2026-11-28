# 账套持久化

客户端在 `initializeLocalData` 成功后加载业务模块。既有同步调用通过内存快照读写。一次同步操作修改多个键时，写入队列将整套清单作为一个版本提交。写入失败保留待保存的快照，界面展示错误，`flushLocalData()` 可重试。多窗口版本冲突需要先核对本窗口尚未保存的修改再重新打开账套。

| 环境 | 业务清单 | 附件 | 首次迁移 |
| --- | --- | --- | --- |
| 桌面 | Tauri 原生清单，独占锁和原子提交 | 原有数据目录下的独立 blobs | 逐条迁移，原生校验文件并创建完整备份后发布清单 |
| Web 默认 | IndexedDB 的 `songhuodan-local-data/state/current` | 沿用 `invoice-ledger-files/attachments` | 在同一事务中写入新清单和 `initialBackup`，备份包括旧值、原件和补件 |
| Web 同源本地后台 | HTTP 清单资源 | HTTP 附件资源 | 后台暂存并校验，备份成功后原子发布 |
| 自动化测试 | MemoryStorageAdapter | 内存内的 File | 每个用例新建实例 |

桌面、浏览器和本地后台使用同一个清单键 `reimbursementTemplates.v1` 保存模板目录。打开模板目录时校验 Schema、标识、预设和当前选择。桌面模板随整套备份与恢复。首次迁移只读取旧 localStorage，原数据保留以便核对。

## HTTP 后台契约

构建 Web 应用时将 `VITE_STORAGE_API_BASE` 设为同源路径，例如 `/api/v1`。后台可通过同源反向代理部署。下列路径均相对于该配置。仓库提供前端适配器与契约测试，接入的服务负责鉴权、事务、文件锁以及备份策略。

| 资源 | 请求与响应 |
| --- | --- |
| `GET /values` | 成功返回字符串字典和强 ETag。全新账套返回 404 |
| `PUT /values` | JSON 字符串字典。使用读到的 If-Match，全新账套使用 If-None-Match 星号。成功返回新强 ETag，版本冲突返回 412 |
| `GET /original?key=…` | 返回原件字节、Content-Type、URL 编码的 X-File-Name、毫秒 X-Last-Modified。未找到返回 404 |
| `PUT /original?key=…` | 同样的文件头与原始文件字节。If-None-Match 星号时仅写入缺失原件，已存在返回 412 |
| `GET /attachments` | 元数据数组。每项含 key、hasOriginal、supplements。补件元数据含原名称、哈希、类型及业务扩展字段 |
| `GET /attachment?key=…` | 完整资料记录，二进制封装含 name、type、lastModified、dataBase64。未找到返回 404 |
| `PUT /attachment?key=…` | JSON 含 mode、blob、metadata。replace 仅替换原件，ifMissing 条件保存，supplement 按 hash 幂等追加。在一次事务内合并元数据 |
| `POST /attachments/delete` | JSON 含 keys 数组。后台在删除前核对当前清单和回收站的引用 |
| `PUT /migrations/{uuid}` | 初始化临时迁移，正文含 schemaVersion |
| `PUT /migrations/{uuid}/attachment?key=…` | 写入完整旧记录，包括主文件、补件和历史扩展字段 |
| `POST /migrations/{uuid}/commit` | 正文含 values 和预期 records 数量。使用 If-None-Match 星号。校验记录与二进制，建立可靠备份，原子发布空目标的第一版。若其他窗口先完成则返回 412，由客户端回读已发布版本 |
| `DELETE /migrations/{uuid}` | 幂等清理临时迁移。客户端网络中断时由服务回收过期暂存记录 |

HTTP 原件和完整附件记录属于同一份资料。服务应让两个 API 读到相同的原件，写入任一 API 都保留该记录的补件。对于配置了后台的 Web 账套，首次导入优先读取当前 IndexedDB 的清单，再回退到历史 localStorage。
