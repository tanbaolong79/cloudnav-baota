# CloudNav 宝塔部署版

CloudNav（云航）个人导航站的 **宝塔面板 / 自托管部署改造版**，在保留原版全部核心功能的基础上，适配了零依赖 Node 后端、访问控制加固、WebDAV 备份增强以及个性化视觉与网络信息面板。

![CloudNav 宝塔部署版预览（示例数据）](./screenshots/preview.png)

> 本项目是**基于原版改造**，并非从零开发。感谢原作者的优秀作品与开源精神。

## 与原版的关系

| 项目 | 地址 |
| --- | --- |
| 最初原版 | [sese972010/CloudNav-](https://github.com/sese972010/CloudNav-) |
| 上游改造版（本项目基线） | [aabacada/CloudNav-abcd](https://github.com/aabacada/CloudNav-abcd) |
| 本项目（宝塔部署版） | [tanbaolong79/cloudnav-baota](https://github.com/tanbaolong79/cloudnav-baota) |

- 原基线版本：**v1.8.2**
- 原版部署形态：Cloudflare Pages + Pages Functions + KV
- 本项目部署形态：**宝塔面板 / 任意 Node 18+ 服务器**，零第三方依赖，用本地 JSON 文件替代 Cloudflare KV，前端为预构建静态产物，无需在服务器上安装依赖或执行构建。

## 原版已有功能（保留）

本项目完整保留了原版的核心能力：

- **链接与分类管理**：卡片式导航、分类/二级分类、置顶专区、拖拽排序、精简/详情卡片样式切换
- **批量编辑**：批量移动分类、批量删除、全选
- **AI 集成**：支持 Google Gemini、OpenAI 兼容接口（DeepSeek、Claude 等），一键补全描述、添加链接时智能推荐分类
- **搜索增强**：站外搜索源切换、搜索框一键清空、分类页搜索可显示其他分类内容
- **数据同步与备份**：Cloudflare KV 同步（原版）、WebDAV 双重备份、JSON/HTML 导入导出、Chrome/Edge 书签导入去重
- **隐私与权限**：全局访问密码、密码过期策略、分类目录独立加锁、退出登录
- **浏览器扩展**：在设置页生成 Chrome 扩展文件（可手动选择分类保存）
- **其他体验**：右键菜单（复制链接/二维码/编辑/删除）、自动获取网站图标、实时图标预览、移动端适配、暗黑模式

## 本项目改造内容

### 1. 宝塔 / 自托管部署适配

- 新增零依赖后端 `server.mjs`（Node 18+），不依赖任何 npm 包
- 托管 `dist/` 前端静态资源，支持 SPA 路由回退与静态资源长期缓存
- 用本地 JSON 文件（`data/kv.json`）实现 `LocalKV`，兼容原 KV 的读写与过期时间语义，原子写入避免文件损坏
- 重新实现原 Cloudflare Functions 的 `/api/storage`、`/api/link`、`/api/webdav` 接口
- 新增 `/api/geo` 地理信息查询接口与 `/api/health` 健康检查接口
- 支持 `.env` 配置：`PASSWORD`、`PORT`、`HOST`、`DATA_FILE`、`DIST_DIR`
- 默认仅监听 `127.0.0.1`，由宝塔 Nginx 反向代理，无需对外暴露 Node 端口
- 提供 `部署说明.md`，覆盖宝塔 Node 项目、PM2 + 反向代理、HTTPS、验收与维护命令

### 2. 访问控制与安全加固

- 未登录用户可以浏览导航页，但退出登录后不能进行任何编辑操作
- 所有写入接口统一校验访问密码：`POST /api/storage`、`POST /api/link`、`POST /api/webdav`
- 搜索源管理、AI 配置等敏感配置受登录状态控制，未登录无法修改或读取敏感项
- 仅开放必要的只读配置读取，保留原版密码过期策略（默认 7 天，可配置为永不过期）
- 静态文件路径做越界防护，WebDAV 文件名做安全白名单校验
- `.env`、`data/` 等敏感运行文件已通过 `.gitignore` 排除，不进入仓库

### 3. WebDAV 备份与恢复增强

- **完整备份内容**：备份文件包含 `links`（链接）、`categories`（分类）、`searchConfig`（搜索源配置）、`aiConfig`（AI 配置）、`siteSettings`（站点设置）与 `theme`（主题）；手动上传、双重备份、导出 JSON 与云端恢复均保持一致
- **自动备份**：新增 / 编辑 / 删除链接、置顶与排序、批量编辑、分类增删改、搜索源与 AI 配置修改、站点设置与主题切换、导入及云端恢复等操作后自动上传备份；3 秒内多次改动只上传一份最新备份，避免短时间内产生大量文件
- **自动备份保留 5 份**：自动备份统一命名为 `cloudnav_backup_auto_时间戳.json`，每次上传成功后仅保留最新 5 份自动备份，超出部分自动删除
- **手动备份与自动备份区分**：手动「上传备份」生成的无时间戳文件 `cloudnav_backup.json`（及原「双重备份」文件）不参与自动清理，不会被 5 份上限删除；备份列表中会标注「自动备份 / 手动备份」
- **恢复 / 导入后再备份**：云端恢复或导入完成后会自动再生成一份新的自动备份
- **云端备份列表**：点击「从 WebDAV 恢复」弹出备份列表，只显示 `cloudnav_backup*.json`，同时扫描根目录与 `cloudnav/` 子目录，按修改时间倒序排列
- **恢复确认**：选中备份后二次确认再执行恢复，避免误操作；恢复时会同步还原链接、分类、搜索源、AI 配置、站点设置与主题
- **云端备份删除**：支持直接删除 WebDAV 上的备份文件，带删除中状态与结果提示
- **坚果云等网盘兼容**：根目录不允许写入时自动 `MKCOL cloudnav/` 并重试上传；下载与删除支持根目录/子目录双路径回退
- **兼容性处理**：自行解析 WebDAV PROPFIND 多命名空间 XML 与实体转义，带请求超时与明确的 HTTP 错误提示
- 修复了备份弹窗未按状态条件渲染、导致弹窗一直显示且无法关闭的问题

### 4. 功能与交互修复

- **添加链接归属当前分类**：在哪个分类下点击「添加」，新链接就归属到哪个分类，修复此前跑到其他分类的问题；AI 自动推荐分类不再覆盖当前分类上下文
- **置顶网站批量编辑**：置顶区同样支持批量编辑，可全选、批量移动分类、批量删除
- **主题同步**：深色/浅色主题保存到服务端 `theme_config`，换设备登录后自动同步
- 保留并完善卡片悬浮音效、键盘与鼠标交互细节

### 5. 视觉与界面定制

- 新增**星空 / 流星 / 粒子动态背景**
- 暗黑玻璃拟态风格，侧边栏 / 顶栏 / 主内容区统一自定义样式钩子
- 站点卡片鼠标悬浮上浮、流光与光影效果
- 隐藏滚动条、统一的 `cn-muted` / `cn-warn` / `cn-success` / `cn-danger` 辅助样式类
- **Tailwind 本地化**：将 Tailwind 3.4.17 自托管到 `dist/assets/tailwind-3.4.17.js`，不再依赖 `cdn.tailwindcss.com`，避免外网 CDN 不可用时样式丢失
- 左侧栏底部展示版权信息「© 2026 云上有道」，点击跳转个人站点

### 6. 网络信息面板

- 左侧分类导航栏底部新增网络出口检测，展示三行信息：
  - **国内**：访问国内网站使用的出口 IP 及归属地
  - **国外**：访问国外网站使用的出口 IP 及归属地
  - **谷歌**：访问 Google 使用的出口 IP 及归属地
- IP 地址单独一列左对齐，国家/地区单独一列右对齐，格式为 `国家简称 · 城市`，例如 `中国 · 广州`、`中国 · 香港`、`美国 · 纽约`
- 后端新增 `/api/geo`：优先请求 `ip-api.com` 中文数据，失败回退 `ipwho.is`；国内 IP 使用 `myip.ipip.net`，国外 IP 多源自动回退（`ipwho.is` / `ip.sb` / Cloudflare / `ipinfo.io`）；谷歌单独检测连通性，出口查询失败时不再错误回退为国内 IP
- 对相同 IP 做去重，共用一次归属地查询结果

## 技术栈

- 前端：React 18 + TypeScript + Vite + Tailwind CSS 3（预构建产物）
- 后端：Node.js 18+ 原生 `http` 模块，零依赖
- 存储：本地 JSON 文件（`data/kv.json`），兼容原版数据结构
- 部署：宝塔面板 Node 项目 / PM2 + Nginx 反向代理 + HTTPS

## 目录结构

```text
cloudnav-baota/
├── server.mjs                 # 零依赖 Node 后端：静态托管 + API + 本地 KV + WebDAV 代理
├── package.json               # 项目元信息与启动脚本（npm start）
├── .env.example               # 环境变量配置模板
├── .gitignore                 # 排除 .env、data/、node_modules/ 等
├── 部署说明.md                # 宝塔面板部署与维护说明
├── LICENSE                    # MIT License
└── dist/                      # 预构建前端静态文件
    ├── index.html             # 页面入口（星空背景、自定义样式、本地 Tailwind 引用）
    ├── favicon.ico
    └── assets/
        ├── index-<hash>.js    # 前端应用构建产物
        └── tailwind-3.4.17.js # 自托管 Tailwind 脚本
```

## 快速部署（宝塔面板）

详细步骤见 [`部署说明.md`](./部署说明.md)，核心流程：

1. 将本仓库文件上传到服务器目录，例如 `/www/wwwroot/cloudnav`
2. 复制 `.env.example` 为 `.env`，设置强密码：

   ```env
   PASSWORD=你的强密码
   PORT=3000
   HOST=127.0.0.1
   DATA_FILE=data/kv.json
   ```

3. 确认 Node.js 版本 ≥ 18
4. 在宝塔「Node 项目」中添加项目，启动命令 `node server.mjs`（或 `npm start`），端口 `3000`
   - 旧版宝塔可用 PM2 管理器启动，再给站点配置反向代理到 `http://127.0.0.1:3000`
5. 绑定域名并配置 HTTPS
6. 访问站点，使用 `.env` 中的密码登录，新增链接并刷新验证数据已写入 `data/kv.json`

常用命令：

```bash
# 健康检查
curl http://127.0.0.1:3000/api/health

# PM2 方式查看日志 / 重启
pm2 logs cloudnav
pm2 restart cloudnav
```

> 修改 `server.mjs` 或 `.env` 后需要重启 Node 服务；仅替换 `dist/` 前端文件无需重启。

## 接口概览

| 接口 | 方法 | 说明 | 鉴权 |
| --- | --- | --- | --- |
| `/api/storage` | GET | 读取书签数据及配置（`getConfig=search/website/theme/favicon` 等） | 读取 `ai` 需密码；`getConfig=true` 校验密码并记录时间 |
| `/api/storage` | POST | 保存书签数据、搜索配置、AI 配置、主题、站点配置、图标等 | 需请求头 `x-auth-password` |
| `/api/link` | POST | 新增链接（按当前分类归属，服务器端补全分类逻辑） | 需请求头 `x-auth-password` |
| `/api/webdav` | POST | WebDAV 代理：`check` / `list` / `upload` / `download` / `delete` | 需请求头 `x-auth-password` |
| `/api/geo` | GET | 根据 IP 查询中文国家、地区、城市 | 无 |
| `/api/health` | GET | 服务健康检查 | 无 |

## 数据与备份

- 服务端数据保存在 `data/kv.json`，**只需备份这一个文件即可完整迁移**
- WebDAV 备份文件命名规则为 `cloudnav_backup*.json`，支持上传、列出、恢复与删除
- 自动备份命名为 `cloudnav_backup_auto_时间戳.json`，保留最新 5 份并自动清理旧的；手动 `cloudnav_backup.json` 不计入该上限
- 从 Cloudflare 原版迁移：在旧站点「备份 → 导出 JSON」，新站登录后「导入 JSON」即可

## 说明与声明

- 本仓库为**部署改造版**，前端为压缩构建产物；如后续需要二次开发前端源码，建议同时参考上游仓库。
- 原版项目及其衍生作品遵循 **MIT License**，本项目同样采用 MIT License，详见 [`LICENSE`](./LICENSE)。
- 本项目与原版作者无直接关联，仅为基于开源项目的个人定制改造；如原版有更新，欢迎对照上游变更按需合并。
